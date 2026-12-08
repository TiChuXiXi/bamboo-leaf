// Verify M3 against real Windows Git authors, merges, renames and a 20,050-commit history.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { launch, native, until, waitText, click, clickMenu, edit, close, cleanup } from './desktop-harness.mjs'

const exec = promisify(execFile)
const COUNT = 20_050
// Every run owns distinct WebView2 profiles, even after a previous timeout.
const profile = 'm3-' + process.pid
const OLD = '归因 旧名.txt'
const FILE = '归因 新名.txt'
const stable = 'anchor one\nanchor two\nanchor three\nanchor four\nanchor five\nanchor six\n'

/** Runs local Git in one temporary fixture and returns its machine-readable output. */
async function git(cwd, ...args) {
  const result = await exec('git.exe', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 45000, maxBuffer: 3 * 1024 * 1024 })
  return result.stdout.trimEnd()
}

/** Initializes an isolated repository with deterministic encoding and no signing or hooks. */
async function init(base, name) {
  const folder = join(base, name)
  await mkdir(folder)
  await git(folder, 'init', '--quiet', '--template=', '-b', 'main')
  await git(folder, 'config', 'core.autocrlf', 'false')
  await git(folder, 'config', 'user.name', 'M3 Fixture')
  await git(folder, 'config', 'user.email', 'm3-fixture@example.invalid')
  await git(folder, 'config', 'commit.gpgsign', 'false')
  return folder
}

/** Creates an actual commit with a fixed author and the caller's already selected disk files. */
async function commit(folder, writer, title) {
  await git(folder, 'add', '--all')
  await git(folder, 'commit', '--quiet', '--author', writer + ' <m3-author@example.invalid>', '-m', title)
  return git(folder, 'rev-parse', 'HEAD')
}

/** Produces the merge, distinct authors and rename used in the release workflow. */
async function authorFixture(base) {
  const project = await init(base, 'M3 作者 样本')
  await writeFile(join(project, OLD), 'Alice root\nOriginal second\nOriginal third\n' + stable)
  const root = await commit(project, 'Alice Fixture', 'Root message')
  await git(project, 'branch', 'side-one')
  await git(project, 'branch', 'side-two')
  await writeFile(join(project, OLD), 'Alice root\nBob second\nOriginal third\n' + stable)
  const bob = await commit(project, 'Bob Fixture', 'Bob second line')
  await writeFile(join(project, OLD), 'Alice root\nBob second\nCara third\n' + stable)
  const cara = await commit(project, 'Cara Fixture', 'Cara third line')
  await git(project, 'mv', '--', OLD, FILE)
  const rename = await commit(project, 'Cara Fixture', 'Rename to final path')
  await git(project, 'switch', 'side-one')
  await writeFile(join(project, 'side one.txt'), 'One branch\n')
  const one = await commit(project, 'Dev One', 'Side one')
  await git(project, 'switch', 'side-two')
  await writeFile(join(project, 'side two.txt'), 'Two branch\n')
  const two = await commit(project, 'Dev Two', 'Side two')
  await git(project, 'switch', 'main')
  await git(project, 'merge', '--no-ff', '-m', 'Three parent merge', 'side-one', 'side-two')
  const merge = await git(project, 'rev-parse', 'HEAD')
  assert.deepEqual((await git(project, 'show', '-s', '--format=%P', merge)).split(' '), [rename, one, two])
  for (const [line, author] of ['Alice Fixture', 'Bob Fixture', 'Cara Fixture'].entries()) {
    const output = await git(project, 'blame', '--line-porcelain', '-L', (line + 1) + ',' + (line + 1), '--', FILE)
    assert.ok(output.includes('author ' + author + '\n'))
  }
  return { project, root, bob, cara, rename, merge, one }
}

/** Streams genuine commit objects into a separate repository with one native Git invocation. */
async function stressFixture(base) {
  const project = await init(base, 'M3 大历史')
  const files = Array.from({ length: 5000 }, (_, i) => 'M 100644 :1 file-' + i + '.txt\n').join('')
  const records = ['blob\nmark :1\ndata 12\nstress text\n']
  for (let i = 1; i <= COUNT; i++) {
    const message = 'Stress commit ' + i
    // A clock-skewed root must sort first even though Git traverses it last.
    const timestamp = 1_700_000_000 + (i === 1 ? COUNT + 1 : i)
    records.push('commit refs/heads/main\nmark :' + (i + 1) + '\ncommitter M3 Stress <m3-stress@example.invalid> '
      + timestamp + ' +0000\ndata ' + message.length + '\n' + message + '\n'
      + (i === 1 ? files : '') + '\n')
  }
  await new Promise((resolve, reject) => {
    let stderr = ''
    const child = spawn('git.exe', ['fast-import', '--quiet'], { cwd: project, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    child.stderr.on('data', chunk => { stderr += String(chunk).slice(0, 5000) })
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(Error('fast-import ' + code + ': ' + stderr)))
    child.stdin.end(records.join('') + 'done\n')
  })
  assert.equal(Number(await git(project, 'rev-list', '--count', 'HEAD')), COUNT)
  await git(project, 'checkout', '--force', 'main')
  return project
}

/** Clicks an enabled element selected by a fixture-verified browser selector. */
async function clickSelector(page, selector) {
  await until(selector, () => page.evaluate(
    '(() => { const node = document.querySelector(' + JSON.stringify(selector)
    + '); if (!node || node.disabled) return false; node.click(); return true })()',
  ))
}

/** Opens a historical file through the redesigned list's explicit double-click action. */
async function openChange(page, text) {
  await until(text, () => page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('.history-change')).find(item => item.textContent.trim() === ${JSON.stringify(text)})
    if (!button || !button.getClientRects().length) return false
    button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
}

/** Enters a value through the visible native input and dispatches Vue's browser event path. */
async function input(page, selector, value) {
  await until(selector, () => page.evaluate(
    '(() => { const input = document.querySelector(' + JSON.stringify(selector) + '); if (!input) return false; '
    + 'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ' + JSON.stringify(value)
    + '); input.dispatchEvent(new Event("input", { bubbles: true })); return true })()',
  ))
}

/** Waits for the selected commit identity in the actual merged-history detail view. */
async function selected(page, oid) {
  await until('detail ' + oid.slice(0, 9), () => page.evaluate(
    'document.querySelector(".history-details .history-meta code")?.innerText === ' + JSON.stringify(oid),
  ))
}

/** Moves the actual CodeMirror caret through CDP keyboard input. */
async function key(page, name, vk, modifiers = 0) {
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: name, code: name, windowsVirtualKeyCode: vk, modifiers })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: vk, modifiers })
}

/** Validates the live editor, authors, exact commit jump, merge Diff and rename history. */
async function workbench(fixture) {
  const { project, root, bob, cara, merge, rename, one } = fixture
  const round = await launch(project, profile, { profile: await mkdtemp(join(tmpdir(), 'bambooleaf-m3-settings-')) })
  // Exercise all three history columns in the release WebView without changing system display settings.
  await round.page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
  const { page } = round
  await click(page, FILE, '.n-tree-node-content__text')
  await until('Alice line annotation', () => page.evaluate('document.querySelector("[data-blame]")?.dataset.blame.includes("Alice Fixture")'))
  await page.evaluate('document.querySelector(".cm-content[contenteditable=true]").focus()')
  const started = performance.now()
  await key(page, 'Home', 36, 2)
  await key(page, 'ArrowDown', 40)
  await until('Bob line from cached range', () => page.evaluate('document.querySelector("[data-blame]")?.dataset.blame.includes("Bob Fixture")'))
  const blameMs = performance.now() - started
  await key(page, 'ArrowDown', 40)
  await until('Cara line from cached range', () => page.evaluate('document.querySelector("[data-blame]")?.dataset.blame.includes("Cara Fixture")'))
  // Ctrl+S still requests an immediate save, with automatic saves used for ordinary edits.
  await key(page, 's', 83, 2)
  await until('editor save finished', () => page.evaluate('!document.querySelector(".editor-tab.active")?.innerText.includes("未保存")'))
  assert.equal(await readFile(join(project, FILE), 'utf8'), 'Alice root\nBob second\nCara third\n' + stable,
    'inline attribution never becomes editable or saved text')
  await clickSelector(page, 'button[aria-label="定位提交 ' + cara + '"]')
  await selected(page, cara)
  await openChange(page, 'M · ' + OLD)
  await until('concrete historical content', () => page.evaluate('document.querySelector(".git-diff-host")?.innerText.includes("Cara third")'))
  assert.equal(await page.evaluate('document.querySelector(".git-diff-host [contenteditable=true]") === null'), true)
  await click(page, '返回当前文件')
  await clickMenu(page, 'button[aria-label="更多编辑器操作"]', '文件历史')
  await until('rename followed through previous path', () => page.evaluate(
    '[...document.querySelectorAll(".history-row")].some(row => row.dataset.commit === ' + JSON.stringify(root) + ')',
  ))
  await clickSelector(page, '[data-commit="' + rename + '"]')
  await selected(page, rename)
  await openChange(page, 'R · ' + OLD + ' → ' + FILE)
  await until('historical rename left and right', () => page.evaluate(
    'document.querySelector(".git-diff-identities")?.innerText.includes("旧名") && document.querySelector(".git-diff-identities")?.innerText.includes("新名")',
  ))
  await click(page, '返回当前文件')
  await clickSelector(page, '[data-commit="' + root + '"]')
  await selected(page, root)
  await waitText(page, '根提交 · 空树')
  await clickMenu(page, 'button[aria-label="提交操作"]', '查看文件快照')
  await until('historical file is readonly', () => page.evaluate(
    'document.querySelector(".git-diff-host")?.innerText.includes("Original second") && !document.querySelector(".git-diff-host [contenteditable=true]")',
  ))
  await click(page, '返回当前文件')
  await clickSelector(page, 'button[aria-label="关闭历史"]')
  await clickSelector(page, 'button[aria-label="Git 历史"]')
  await click(page, '返回完整历史')
  await clickSelector(page, '[data-commit="' + merge + '"]')
  await selected(page, merge)
  await clickSelector(page, '.history-details .n-select .n-base-selection')
  await click(page, '父提交 2 · ' + one, '.n-base-select-option')
  await waitText(page, 'A · side two.txt')
  await clickMenu(page, 'button[aria-label="提交操作"]', '设为左侧')
  await clickSelector(page, '[data-commit="' + bob + '"]')
  await selected(page, bob)
  await clickMenu(page, 'button[aria-label="提交操作"]', '设为右侧')
  await click(page, '比较', '.history-toolbar button')
  await waitText(page, '两版本比较')
  const graphPixels = await page.evaluate('(() => { const c=document.querySelector(".history-canvas"); return c.getContext("2d").getImageData(0,0,c.width,c.height).data.some((value,i)=>i%4===3&&value) })()')
  assert.equal(graphPixels, true)
  await git(project, 'tag', 'm3-watch-tag', merge)
  await waitText(page, 'm3-watch-tag')
  await clickSelector(page, '.history-toolbar button[aria-label="筛选"]')
  await input(page, '.history-filters input[placeholder="作者"]', 'Bob Fixture')
  await until('actual author filter', () => page.evaluate(
    '[...document.querySelectorAll(".history-row")].map(node => node.dataset.commit).join() === ' + JSON.stringify(bob),
  ))
  await input(page, '.history-query input[placeholder="搜索提交"]', 'third line')
  await waitText(page, '没有符合条件的提交')
  await clickSelector(page, 'button[aria-label="关闭历史"]')
  await clickMenu(page, 'button[aria-label="更多编辑器操作"]', '查看各行提交记录')
  await until('all three actual authors in file attribution', () => page.evaluate(
    '["Alice Fixture","Bob Fixture","Cara Fixture"].every(name => document.querySelector(".blame-table")?.innerText.includes(name))',
  ))
  await clickSelector(page, '.blame-dialog .n-base-close')
  await edit(page, '未保存的源文件内容')
  await until('dirty line has no stale commit label', () => page.evaluate(
    '!document.querySelector(".line-commit:not([hidden])")',
  ))
  // Explicitly discard only the fixture's dirty buffer, leaving a clean tab for external reload.
  await clickSelector(page, '.editor-tab button[aria-label="关闭 ' + FILE + '"]')
  await click(page, '确认')
  await until('fixture tab closed', () => page.evaluate('!document.querySelector(".cm-content[contenteditable=true]")'))
  await click(page, 'side one.txt', '.n-tree-node-content__text')
  await until('alternate clean tab', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("One branch")'))
  await click(page, FILE, '.n-tree-node-content__text')
  await until('clean fixture reopened', () => page.evaluate(
    'document.querySelector(".cm-content")?.innerText.includes("Alice root") && !document.querySelector(".editor-tab.active")?.innerText.includes("未保存")',
  ))
  console.log('PASS release attribution for three CLI-verified authors, exact jump, rename history, root snapshot and merge parent')
  await writeFile(join(project, FILE), 'Staged inserted line\nAlice root\nBob second\nCara third\n' + stable)
  await git(project, 'add', '--', FILE)
  try {
    await until('external staged edit reloaded', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("Staged inserted line")'))
  } catch (error) {
    console.log('Staged reload UI', await page.evaluate('document.body.innerText.slice(0, 900)'))
    throw error
  }
  await page.evaluate('document.querySelector(".cm-content[contenteditable=true]").focus()')
  await key(page, 'Home', 36, 2)
  await until('staged insertion has no historical author', () => page.evaluate('!document.querySelector(".line-commit:not([hidden])")'))
  await key(page, 'ArrowDown', 40)
  await until('following unchanged line maps back to Alice', () => page.evaluate('document.querySelector("[data-blame]")?.dataset.blame.includes("Alice Fixture")'))
  console.log('PASS filters, revision comparison, graph pixels, tag refresh, all-file attribution and correct staged/dirty lines')
  return { round, blameMs }
}

/**
 * Activates a visible graph arrow using the requested input device and waits for the real target.
 * Resolves once the destination row has selection, focus and matching commit details.
 */
async function activateGraphArrow(page, oid, keyboard = false) {
  const selector = '.history-arrow-hit[data-target-commit="' + oid + '"]'
  const point = await until('visible graph arrow to ' + oid.slice(0, 9), () => page.evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)})
    if (!button || button.disabled || !button.getClientRects().length) return false
    const bounds = button.getBoundingClientRect()
    const x = Math.round(bounds.left + bounds.width / 2)
    const y = Math.round(bounds.top + bounds.height / 2)
    if (!button.contains(document.elementFromPoint(x, y))) return false
    if (${keyboard}) button.focus({ preventScroll: true })
    return { x, y }
  })()`))
  if (keyboard) {
    await key(page, 'Enter', 13)
  } else {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
  }
  await until('graph arrow selected and focused ' + oid.slice(0, 9), () => page.evaluate(`(() => {
    const row = document.activeElement
    return row?.dataset.commit === ${JSON.stringify(oid)} && row.getAttribute('aria-pressed') === 'true'
  })()`))
  await selected(page, oid)
}

/** Verifies initial, adjacent and deep virtual history rows and collects complete desktop resources. */
async function stress(project, active, extra) {
  const big = await launch(project, profile + '-large', { profile: await mkdtemp(join(tmpdir(), 'bambooleaf-m3-large-settings-')) })
  const extraWindow = await launch(extra, profile + '-third', { profile: await mkdtemp(join(tmpdir(), 'bambooleaf-m3-third-settings-')) })
  // Wait for each navigation to settle before opening the next file in the same window.
  // The stress checks below need five intentionally opened tabs in each independent session.
  for (const [page, files] of [
    [big.page, ['file-0.txt', 'file-1.txt', 'file-10.txt', 'file-100.txt', 'file-1000.txt']],
    [extraWindow.page, Array.from({ length: 5 }, (_, index) => 'source-' + index + '.txt')],
  ]) {
    for (const name of files) {
      await click(page, name, '.n-tree-node-content__text')
      await until('opened ' + name, () => page.evaluate(
        '[...document.querySelectorAll(".editor-tab.active button")].some(button => button.title === ' + JSON.stringify(name) + ')',
      ))
    }
  }
  await until('five large fixture tabs', () => big.page.evaluate('document.querySelectorAll(".editor-tab").length >= 5'))
  await until('five third fixture tabs', () => extraWindow.page.evaluate('document.querySelectorAll(".editor-tab").length >= 5'))
  const order = (await git(project, 'log', '--topo-order', '--format=%ct %H', 'HEAD')).split(/\r?\n/)
    .map(line => line.split(' ')).sort((a, b) => Number(b[0]) - Number(a[0])).map(([, oid]) => oid)
  const started = performance.now()
  await clickSelector(big.page, 'button[aria-label="Git 历史"]')
  await until('clock-skewed root first', () => big.page.evaluate(
    'document.querySelector(".history-row")?.dataset.commit === ' + JSON.stringify(order[0]),
  ))
  const initialHistoryMs = performance.now() - started
  // The clock-skewed root and its direct child are separated by virtually the entire time-ordered history.
  const oldestChild = order.at(-1)
  assert.equal(await git(project, 'show', '-s', '--format=%P', oldestChild), order[0])
  await activateGraphArrow(big.page, oldestChild)
  const landing = await big.page.evaluate(`(() => {
    const scroll = document.querySelector('.history-scroll')
    const frame = scroll.getBoundingClientRect()
    return {
      first: Number(document.querySelector('.history-footer > span').textContent.split('–')[0]),
      scrollTop: scroll.scrollTop, x: Math.round(frame.left + 60), y: Math.round(frame.top + 30),
    }
  })()`)
  assert.ok(landing.first > 128 && landing.scrollTop > 27, 'a distant jump must show newer context immediately')
  await big.page.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: landing.x, y: landing.y, deltaX: 0, deltaY: -5000,
  })
  // The first visible commit at the seam should stay put while the freshly loaded rows above it join.
  await until('scroll upward loads newer commits at the current viewport anchor', () => big.page.evaluate(`(() => {
    const footer = document.querySelector('.history-footer > span').textContent
    const start = Number(footer.split('–')[0])
    const top = document.querySelector('.history-scroll').getBoundingClientRect().top
    const visible = [...document.querySelectorAll('.history-row')]
    const anchor = visible.findIndex(row => row.dataset.commit === ${JSON.stringify(order[landing.first - 1])})
    return start === ${landing.first - 128} && anchor > 0
      && visible[anchor - 1].dataset.commit === ${JSON.stringify(order[landing.first - 2])}
      && Math.abs(visible[anchor].getBoundingClientRect().top - top) < 2
  })()`))
  await selected(big.page, oldestChild)
  await big.page.evaluate('(() => { const el = document.querySelector(".history-scroll"); el.scrollTop = el.scrollHeight; })()')
  await activateGraphArrow(big.page, order[0], true)
  assert.equal(await big.page.evaluate('document.querySelector(".history-query input")?.value'), '')
  console.log('PASS graph arrows jump across 20,049 rows and scrolling up preserves selection, continuity and viewport position')
  await big.page.evaluate('(() => { const el = document.querySelector(".history-scroll"); el.scrollTop = el.scrollHeight; })()')
  await waitText(big.page, '1–256')
  // Keep the page boundary in view to verify both pages share the same global date order.
  await big.page.evaluate('document.querySelector(".history-scroll").scrollTop = 125 * 27')
  await until('adjacent chronological pages', () => big.page.evaluate(`(() => {
    const ids = [...document.querySelectorAll('.history-row')].map(row => row.dataset.commit)
    const at = ids.indexOf(${JSON.stringify(order[127])})
    return at >= 0 && ids[at + 1] === ${JSON.stringify(order[128])}
  })()`))
  const expected = order[19999]
  const deep = performance.now()
  await input(big.page, '.history-footer input', '20000')
  await click(big.page, '跳转', '.history-footer button')
  await until('deep history row', () => big.page.evaluate('!!document.querySelector("[data-commit=\\"' + expected + '\\"]")'))
  const deepMs = performance.now() - deep
  const maxDomRows = await big.page.evaluate('document.querySelectorAll(".history-row").length')
  assert.ok(maxDomRows > 0 && maxDomRows < 50)
  const readTree = async round => JSON.parse(await native('sample', ['-AppId', String(round.app.pid)]))
  const trees = await Promise.all([readTree(active), readTree(big), readTree(extraWindow)])
  assert.ok(trees.every(tree => tree.some(item => /webview/i.test(item.Name))))
  const unique = new Map(trees.flat().map(item => [item.IDProcess, item]))
  assert.ok(unique.size >= 6, 'must include the apps and their WebView2 processes')
  const threePrivateBytes = [...unique.values()].reduce((sum, item) => sum + item.WorkingSetPrivate, 0)
  const largePrivateBytes = trees[1].reduce((sum, item) => sum + item.WorkingSetPrivate, 0)
  await close(big)
  await close(extraWindow)
  console.log('PASS real 20,050-commit history paged, scrolled and jumped to record 20,000 with a bounded DOM')
  return { initialHistoryMs, deepMs, maxDomRows, largePrivateBytes, threePrivateBytes }
}

try {
  const base = await mkdtemp(join(tmpdir(), 'code-workspace-m3-'))
  const fixture = await authorFixture(base)
  const pressure = await stressFixture(base)
  const extra = await init(base, 'M3 第三项目')
  for (let i = 0; i < 10; i++) await writeFile(join(extra, 'source-' + i + '.txt'), 'const fixture = true\n')
  await commit(extra, 'M3 Fixture', 'Third worktree fixture')
  const { round, blameMs } = await workbench(fixture)
  const resources = await stress(pressure, round, extra)
  await close(round)
  console.log(JSON.stringify({ commits: COUNT, trackedFiles: 5000, blameMs, ...resources }))
} finally {
  await cleanup()
}
