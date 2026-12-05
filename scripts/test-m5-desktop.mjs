// Exercise M5 through the Windows release using an isolated Git fixture and a disposable theme copy.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { click, clickMenu, close, cleanup, connect, edit, launch, native, runtime, until, waitText } from './desktop-harness.mjs'

const exec = promisify(execFile)
const FIRST = '外部修改 A.txt'
const SECOND = '外部修改 B.txt'
const EXISTING = '已有编辑.txt'
const MARKDOWN = '示例.md'
const IMAGE = '本地.png'
const THEME = 'M5 可删除验证主题 ' + process.pid
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
let nextRequest = 0
let themeId

/** Runs Windows Git only inside the disposable repo, returning its UTF-8 standard output. */
async function git(cwd, ...args) {
  const result = await exec('git.exe', args, { cwd, encoding: 'utf8', timeout: 15000, windowsHide: true })
  return result.stdout.trimEnd()
}

/** Creates the repository, two baselines, an independent previously modified file and local previews. */
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'code-workspace-m5-'))
  const sibling = await mkdtemp(join(tmpdir(), 'code-workspace-m5-sibling-'))
  await git(root, 'init', '-q', '--template=', '-b', 'main')
  for (const [key, value] of Object.entries({
    'core.autocrlf': 'false', 'commit.gpgsign': 'false', 'user.name': 'M5 Fixture', 'user.email': 'm5@example.invalid',
  })) await git(root, 'config', key, value)
  for (const path of [FIRST, SECOND, EXISTING]) await writeFile(join(root, path), 'baseline ' + path + '\n')
  await writeFile(join(root, MARKDOWN), '# 本地预览\n\n<script>window.m5PreviewExecuted=true</script>\n\n[测试](https://example.invalid/)\n')
  await writeFile(join(root, IMAGE), png)
  await writeFile(join(root, 'staged-delete.txt'), 'baseline deletion\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'initial fixture')
  const left = await git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, FIRST), 'second revision fixture\n')
  await git(root, 'add', '--', FIRST)
  await git(root, 'commit', '-qm', 'second fixture')
  const right = await git(root, 'rev-parse', 'HEAD')
  await writeFile(join(root, EXISTING), 'pre-existing user edit\n')
  return { root, sibling, left, right }
}

/** Starts a normal Tauri command and polls its reply with short, independent CDP calls. */
async function request(page, command, payload = {}) {
  const id = ++nextRequest
  await page.evaluate('(() => { const q = window.m5Results ??= new Map(); window.__TAURI_INTERNALS__.invoke('
    + JSON.stringify(command) + ',' + JSON.stringify(payload)
    + ').then(value => q.set(' + id + ',{ok:true,value}), value => q.set(' + id + ',{ok:false,value})); return true })()')
  return until(command, () => page.evaluate('(() => { const value = window.m5Results.get(' + id
    + '); if (value) window.m5Results.delete(' + id + '); return value ?? null })()'), 25000)
}

/** Returns the authoritative native reply and retries only a busy read slot. */
async function invoke(page, command, payload = {}) {
  const reply = await until(command, async () => {
    const observed = await request(page, command, payload)
    return !observed.ok && observed.value === 'local_io_busy' ? null : observed
  })
  if (!reply.ok) throw Error(command + ': ' + String(reply.value))
  return reply.value
}

/** Builds a document query expression for a fixture-relative review path. */
function row(path) { return '[data-review-path=' + JSON.stringify(path) + ']' }

/** Waits for the status label exposed by the actual review row. */
async function status(page, path, value) {
  await until(path + ' ' + value, () => page.evaluate('document.querySelector(' + JSON.stringify(row(path))
    + ')?.dataset.reviewState === ' + JSON.stringify(value)))
}

/** Selects a review row, then checks the exact source bytes rendered by the comparison. */
async function compare(page, path, changedText) {
  await click(page, path, row(path) + ' .file-name')
  await until(changedText, () => page.evaluate('document.querySelector(".git-diff .cm-content") && '
    + 'document.querySelector(".git-diff").innerText.includes(' + JSON.stringify(changedText) + ')'))
}

/** Clicks an accessible control identified by its label, including Naive UI checkboxes. */
async function clickLabel(page, label) {
  const selector = '[aria-label=' + JSON.stringify(label) + ']'
  await until(label, () => page.evaluate('(() => {const control = document.querySelector(' + JSON.stringify(selector)
    + '); if (!control || !control.getClientRects().length) return false; (control.querySelector(".n-base-selection") ?? control).click(); return true})()'))
}

/** Reviews actual editor-independent Git changes and verifies a separately confirmed staging action. */
async function reviewWorkflow(page, sample) {
  const { root, left, right } = sample
  await waitText(page, '已有编辑.txt')
  await clickLabel(page, 'Git 变更')
  await clickMenu(page, 'button[aria-label="更多变更操作"]', '变更审阅')
  await status(page, EXISTING, 'unreviewed')
  const started = performance.now()
  await Promise.all([
    writeFile(join(root, FIRST), 'external A version one\n'),
    writeFile(join(root, SECOND), 'external B version one\n'),
  ])
  await status(page, FIRST, 'unreviewed')
  await status(page, SECOND, 'unreviewed')
  const watchMs = Math.round(performance.now() - started)
  const compareAt = performance.now()
  await compare(page, FIRST, 'external A version one')
  const compareMs = Math.round(performance.now() - compareAt)
  await click(page, '标记已审阅')
  await status(page, FIRST, 'reviewed')
  await compare(page, SECOND, 'external B version one')
  await click(page, '标记已审阅')
  await status(page, SECOND, 'reviewed')
  await writeFile(join(root, FIRST), 'external A version two\n')
  await status(page, FIRST, 'changed')
  await status(page, SECOND, 'reviewed')
  await status(page, EXISTING, 'unreviewed')
  await clickLabel(page, '筛选审阅状态')
  await click(page, '需复审', '.n-base-select-option')
  assert.equal(await page.evaluate('document.querySelectorAll("[data-review-path]").length'), 1)
  await clickLabel(page, '选中 ' + FIRST)
  await click(page, '暂存所选文件')
  await waitText(page, '暂存？')
  // Another write can preserve porcelain status while changing the bytes awaiting confirmation.
  await writeFile(join(root, FIRST), 'external A version new\n')
  await click(page, '确认')
  await waitText(page, '所选文件无法核对')
  assert.equal(await git(root, 'show', ':' + FIRST), 'second revision fixture')
  await click(page, '刷新')
  await until('refreshed review scope', () => page.evaluate('!document.querySelector(".review-panel .n-spin")'
    + ' && !document.querySelector(".review-panel .n-alert")'))
  await compare(page, FIRST, 'external A version new')
  await click(page, '暂存所选文件')
  await click(page, '确认')
  await until('selective index write', async () => {
    if ((await git(root, 'show', ':' + FIRST)) === 'external A version new') return true
    const error = await page.evaluate('document.querySelector(".review-panel .n-alert")?.textContent.trim()')
    if (error) throw Error(error)
    return false
  })
  assert.equal(await git(root, 'rev-parse', 'HEAD'), right)
  assert.equal(await git(root, 'show', ':' + SECOND), 'baseline ' + SECOND)
  assert.equal(await git(root, 'show', ':' + EXISTING), 'baseline ' + EXISTING)
  assert.match(await git(root, 'status', '--porcelain', '--', EXISTING), /M/)
  await git(root, 'rm', '-q', '--', 'staged-delete.txt')
  const review = request => invoke(page, 'git_review', { repo: '', request })
  const selected = { kind: 'working', paths: ['staged-delete.txt'] }
  const picked = await review({ kind: 'list', range: selected })
  assert.equal(picked.rows.length, 1)
  assert.match(picked.rows[0].fingerprint, /^[0-9a-f]{64}$/)
  const revisions = { kind: 'revisions', left, right }
  const history = await review({ kind: 'list', range: revisions })
  assert.deepEqual(history.rows.map(entry => entry.path), [FIRST])
  assert.equal(history.rows[0].stageable, false)
  assert.equal(history.rows[0].added, 1)
  const diff = await review({ kind: 'compare', range: revisions, path: FIRST })
  assert.match(diff.diff.right.text, /second revision fixture/)
  const working = { kind: 'working', paths: [] }
  const all = await review({ kind: 'list', range: working })
  for (const path of [FIRST, SECOND]) {
    const entry = all.rows.find(item => item.path === path)
    await review({ kind: 'mark', range: working, path, fingerprint: entry.fingerprint, reviewed: false })
  }
  await clickLabel(page, '关闭变更审阅')
  console.log('PASS real external edits, version invalidation, filter, selected scope, stale confirmation rejection, exact stage and immutable history')
  return { watchMs, compareMs }
}

/** Clicks a project file in the actual virtual tree. */
async function openFile(page, name) { await click(page, name, '.n-tree-node-content__text') }

/** Returns private resident bytes for the native app and its complete WebView2 process tree. */
async function memory(round) {
  const processes = [].concat(JSON.parse(await native('sample', ['-AppId', String(round.app.pid)])))
  assert.ok(processes.some(item => /webview/i.test(item.Name)))
  return processes.reduce((total, item) => total + Number(item.WorkingSetPrivate), 0)
}

/** Writes only the uniquely named test theme using the current library revision. */
async function saveTheme(page, theme) {
  const view = await invoke(page, 'appearance_state')
  const themes = view.book.themes.filter(item => item.id !== themeId)
  if (theme) themes.push(theme)
  return invoke(page, 'appearance_update', { revision: view.revision, book: { ...view.book, themes } })
}

/** Sets the actual settings scope through its displayed option and waits for the selection to change. */
async function chooseThemeScope(page, label) {
  await clickLabel(page, '应用范围')
  await click(page, label, '.n-base-select-option')
  await until('theme scope ' + label, async () => (await themeScope(page)) === label)
}

/** Reads the selected application scope displayed in the open settings dialog. */
function themeScope(page) {
  return page.evaluate('document.querySelector(\'.appearance-dialog [aria-label="应用范围"]\')?.innerText.trim()')
}

/** Captures the current settings dialog without modifying its draft or touching another window. */
async function captureScope(page, name) {
  const folder = join(runtime, 'artifacts', 'UI', 'theme-scope')
  await mkdir(folder, { recursive: true })
  const image = await page.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(folder, name + '.png'), Buffer.from(image.data, 'base64'))
}

/** Saves the settings currently shown and waits until the dialog closes after its native writes. */
async function saveThemeDialog(page) {
  await click(page, '保存设置', '.appearance-footer button')
  await until('saved settings closed', () => page.evaluate('!document.querySelector(".appearance-dialog")'))
}

/** Checks scope after save and restart against actual global and per-project preferences. */
async function verifyThemeScopes(sample, profile) {
  const start = async (root, readyText) => {
    const round = await launch(root, 'm5-theme-scope', { profile })
    await waitText(round.page, readyText)
    return round
  }
  const open = async page => {
    await clickLabel(page, '工作台设置')
    await until('settings scope visible', async () => !!(await themeScope(page)))
  }
  const exitSettings = async page => {
    await click(page, '取消', '.appearance-footer button')
    await until('settings closed', () => page.evaluate('!document.querySelector(".appearance-dialog")'))
  }

  let round = await start(sample.root, EXISTING)
  let { page } = round
  await open(page)
  await click(page, '深色', '.theme-card')
  await click(page, '主题管理', '.settings-advanced summary')
  await click(page, '复制为自定义主题')
  await chooseThemeScope(page, '全局默认')
  await saveThemeDialog(page)
  const globalTheme = (await invoke(page, 'appearance_state')).book.behavior.defaultTheme
  assert.ok(globalTheme?.startsWith('theme-'), 'a custom theme was written as the global default')
  assert.equal((await invoke(page, 'workspace_layout')).themeId, null)
  await open(page)
  const reopened = await themeScope(page)
  await captureScope(page, reopened === '全局默认' ? 'global-reopened' : 'scope-baseline')
  assert.equal(reopened, '全局默认', 'reopening the dialog keeps the saved global scope')
  await exitSettings(page)
  await close(round)

  // A restarted workspace still inherits the shared theme until it explicitly saves a project override.
  round = await start(sample.root, EXISTING)
  page = round.page
  await open(page)
  assert.equal(await themeScope(page), '全局默认')
  await chooseThemeScope(page, '当前项目')
  await saveThemeDialog(page)
  assert.equal((await invoke(page, 'workspace_layout')).themeId, globalTheme)
  await open(page)
  assert.equal(await themeScope(page), '当前项目', 'an override may use the same theme as the global default')
  await click(page, '暖色', '.theme-card')
  await saveThemeDialog(page)
  assert.equal((await invoke(page, 'workspace_layout')).themeId, 'warm')
  assert.equal((await invoke(page, 'appearance_state')).book.behavior.defaultTheme, globalTheme)
  await close(round)

  round = await start(sample.sibling, '普通目录')
  page = round.page
  assert.equal((await invoke(page, 'workspace_layout')).themeId, null)
  assert.equal(await page.evaluate('document.querySelector(".workbench").style.getPropertyValue("--background")'), '#15202b')
  await open(page)
  assert.equal(await themeScope(page), '全局默认')
  await captureScope(page, 'sibling-global')
  await exitSettings(page)
  await close(round)

  round = await start(sample.root, EXISTING)
  page = round.page
  await open(page)
  assert.equal(await themeScope(page), '当前项目')
  assert.equal((await invoke(page, 'workspace_layout')).themeId, 'warm')
  await captureScope(page, 'project-reopened')
  await exitSettings(page)
  await close(round)
  console.log('PASS saved global scope after reopening and restart, same-ID project override, and independent sibling')
}

/** Verifies inert previews and live setting application, then retains that project theme for restart. */
async function appearanceWorkflow(round) {
  const { page } = round
  await openFile(page, MARKDOWN)
  await clickMenu(page, 'button[aria-label="更多编辑器操作"]', '添加书签')
  await clickMenu(page, 'button[aria-label="更多编辑器操作"]', '预览 Markdown')
  await until('inert Markdown structure', () => page.evaluate('(() => {const area = document.querySelector(".preview-markdown");'
    + ' return area?.querySelector("h1")?.textContent === "本地预览" && !area.querySelector("script, a, img")'
    + ' && !window.m5PreviewExecuted && area.textContent.includes("<script>")})()'))
  await click(page, '关闭预览')
  await openFile(page, IMAGE)
  await until('native PNG raster', () => page.evaluate('document.querySelector(".preview-image img")?.naturalWidth === 1'))
  await click(page, '关闭预览')
  await edit(page, 'buffer retained across theme change')
  const entry = await invoke(page, 'appearance_state')
  await clickLabel(page, '工作台设置')
  await click(page, '主题管理', '.settings-advanced summary')
  await click(page, '复制为自定义主题')
  await until('copied theme name', () => page.evaluate('!!document.querySelector(".appearance-dialog input[placeholder=主题名称]")'))
  await page.evaluate('(() => {const field = document.querySelector(".appearance-dialog input[placeholder=主题名称]"); field.value = '
    + JSON.stringify(THEME) + '; field.dispatchEvent(new Event("input", {bubbles:true}))})()')
  await click(page, '使用当前项目图片')
  await until('live wallpaper', () => page.evaluate('!!document.querySelector(".wallpaper-layer")'))
  await chooseThemeScope(page, '当前项目')
  await click(page, '保存设置')
  await until('applied theme', async () => {
    const state = await invoke(page, 'appearance_state')
    themeId = state.book.themes.find(item => item.name === THEME)?.id
    return themeId
  })
  const stale = await request(page, 'appearance_update', { revision: entry.revision, book: entry.book })
  assert.equal(stale.ok, false)
  assert.equal(stale.value, 'theme_settings_changed')
  await until('original editor intact', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("buffer retained across theme change")'))
  await page.evaluate('document.querySelector(".cm-content").focus()')
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 })
  await until('editor undo after theme change', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("# 本地预览")'))
  const state = await invoke(page, 'appearance_state')
  const theme = state.book.themes.find(item => item.id === themeId)
  assert.ok(theme?.wallpaper?.enabled)
  theme.regions.files = { background: '#123456', opacity: 0.42 }
  theme.editor.fontSize = 17
  theme.uiScale = 1.05
  theme.wallpaper.size = 'contain'
  theme.wallpaper.position = 'right'
  theme.wallpaper.opacity = 0.55
  await saveTheme(page, theme)
  await until('independent regional opacity, font and background', () => page.evaluate(
    '(() => {const files = document.querySelector(".files"); const layer = document.querySelector(".wallpaper-layer > div");'
    + 'return getComputedStyle(files).opacity === "1" && getComputedStyle(files).getPropertyValue("--region-surface").includes("42%")'
    + ' && getComputedStyle(document.querySelector(".cm-scroller")).fontSize === "17px" && layer?.style.backgroundSize === "contain"'
    + ' && layer.style.backgroundPosition.startsWith("right") && layer.style.opacity === "0.55"})()'))
  await clickLabel(page, '工作台设置')
  await click(page, '诊断', '.settings-navigation button')
  await waitText(page, '本窗口 Git 操作')
  await waitText(page, '应用核心私有内存')
  await click(page, '取消')
  console.log('PASS Markdown without navigation or script, raster image, live wallpaper and regions, native settings revision, editor undo and diagnostics')
  return theme
}

/** Verifies project restoration and cross-window scope with both windows in the same app process. */
async function restore(round, sample, theme) {
  const { page } = round
  await until('restored project wallpaper', () => page.evaluate('!!document.querySelector(".wallpaper-layer")'))
  assert.equal((await invoke(page, 'workspace_layout')).themeId, themeId)
  assert.ok((await invoke(page, 'workspace_layout')).bookmarks.includes(MARKDOWN))
  const withWallpaper = await memory(round)
  const listed = await (await fetch('http://127.0.0.1:' + round.port + '/json/list')).json()
  const existingTargets = new Set(listed.map(item => item.id))
  const recent = await invoke(page, 'recent_workspaces')
  const sibling = recent.find(path => path.toLowerCase() === sample.sibling.toLowerCase())
  assert.ok(sibling, 'ordinary directory in recent workspaces')
  // This command returns false when it opens a second window and leaves the source binding intact.
  assert.equal(await invoke(page, 'use_recent', { root: sibling, remove: false }), false)
  const another = await connect(round.port, target => !existingTargets.has(target.id))
  try {
    await waitText(another, '普通目录')
    await until('ordinary directory panel mounted', () => another.evaluate('!!document.querySelector(".files")'))
    const both = await invoke(page, 'workbench_diagnostics')
    assert.equal(both.projects, 2)
    // A personal global theme may have its own background. Only the fixture's project override must be isolated.
    assert.notEqual((await invoke(another, 'workspace_layout')).themeId, themeId)
    assert.equal(await another.evaluate('getComputedStyle(document.querySelector(".files")).getPropertyValue("--region-surface").includes("42%")'), false)
    assert.equal(await another.evaluate('document.querySelector(\'button[aria-label="选择分支"]\') === null'), true)
    const multipleWindows = await memory(round)
    theme.wallpaper.enabled = false
    await saveTheme(page, theme)
    await until('disabled wallpaper unmounted', () => page.evaluate('!document.querySelector(".wallpaper-layer")'))
    // Closing the renderer can destroy its IPC response channel before the promise resolves.
    await another.evaluate('void window.__TAURI_INTERNALS__.invoke("close_workspace")')
    await until('one remaining window', async () => (await invoke(page, 'workbench_diagnostics')).projects === 1)
    return { withWallpaper, multipleWindows, withoutWallpaper: await memory(round) }
  } finally { another.close() }
}

let current
/** Runs the requested settings checks in an isolated desktop profile and Git fixture. */
async function main() {
  const sample = await fixture()
  const profile = await mkdtemp(join(tmpdir(), 'bambooleaf-m5-settings-'))
  if (process.argv.includes('--theme-scope')) {
    await verifyThemeScopes(sample, profile)
    return
  }
  // Seed the ordinary workspace through its normal startup and then use the recent-project entry.
  const ordinary = await launch(sample.sibling, 'm5', { profile })
  await waitText(ordinary.page, '普通目录')
  await close(ordinary)
  current = await launch(sample.root, 'm5', { profile })
  await waitText(current.page, EXISTING)
  const cold = await memory(current)
  const timings = await reviewWorkflow(current.page, sample)
  const theme = await appearanceWorkflow(current)
  await close(current)
  current = await launch(sample.root, 'm5', { profile })
  const metrics = await restore(current, sample, theme)
  console.log(JSON.stringify({ ...timings, cold, ...metrics }))
  console.log('PASS settings and project navigation restored, wallpaper layer released and window isolation')
  await saveTheme(current.page, undefined)
  themeId = undefined
  await close(current)
  await until('native and WebView2 process tree exited', async () => {
    const output = await native('sample', ['-AppId', String(current.app.pid)])
    return !output || output === '[]'
  }, 25000)
  console.log('PASS the closed release left no native or WebView2 descendants')
}

try { await main() } finally {
  if (themeId && current?.app.exitCode === null) {
    try { await saveTheme(current.page, undefined) } catch { /* Preserve the diagnostic from the original assertion. */ }
  }
  await cleanup()
}
