// Capture the BambooLeaf Git workflow against an isolated real Git worktree, bare remote and second clone.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { click, clickMenu, close, cleanup, edit, launch, runtime, until, waitText } from './desktop-harness.mjs'

const exec = promisify(execFile)
const phase = process.argv[2] ?? 'g0'
const output = join(runtime, 'artifacts', 'git-ux', phase)
const fullDiffFixture = phase === 'diff-unfold' || phase === 'diff-navigation'

/** Executes Git in the specified isolated folder and returns its textual output. */
async function git(cwd, ...args) {
  const { stdout } = await exec('git.exe', args, { cwd, windowsHide: true, timeout: 30000 })
  return stdout.trim()
}

/** Runs a fixture commit with an explicit author and committer clock. */
async function gitAt(cwd, date, ...args) {
  await exec('git.exe', args, {
    cwd, windowsHide: true, timeout: 30000,
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  })
}

/** Creates the scenario's private repositories and returns their paths and known commit IDs. */
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'bambooleaf-gux-'))
  const local = join(home, 'worktree')
  const remote = join(home, 'remote.git')
  const peer = join(home, 'second-clone')
  await mkdir(local)
  await git(local, 'init', '-q', '-b', 'main', '--template=')
  await git(local, 'config', 'user.name', 'Git UX Tester')
  await git(local, 'config', 'user.email', 'git-ux@example.invalid')
  await git(local, 'config', 'commit.gpgsign', 'false')
  await git(local, 'config', 'core.autocrlf', 'false')
  await mkdir(join(local, 'src'))
  // The full-context regression puts a long unchanged range after one changed line.
  const editorContext = fullDiffFixture
    ? Array.from({ length: 160 }, (_, index) => 'Unchanged context ' + String(index + 1).padStart(3, '0') + '\n').join('')
    : ''
  await writeFile(join(local, 'src', 'editor.txt'), 'baseline\nline two\nline three\n' + editorContext)
  await writeFile(join(local, 'notes.txt'), 'initial notes\n')
  if (phase === 'file-status') {
    // Give the modified SQL row the two-line layout in which low glyphs can be clipped.
    await mkdir(join(local, 'sql', 'migrations'), { recursive: true })
    await writeFile(join(local, 'sql', 'cert_base_init.sql'), '-- Initial schema fixture\n')
  }
  if (phase === 'code-map') {
    // Use a real committed TypeScript file tall enough to exercise the thumbnail and viewport handle.
    const source = Array.from({ length: 92 }, (_, index) =>
      '// Sample ' + index + '\nexport function sample' + index + '(value: number) {\n  return value + 1\n}\n\n').join('')
    await writeFile(join(local, 'map.ts'), source)
  }
  // Give the commit a long real subject so this phase must reveal its unabridged end by scrolling.
  const subject = phase === 'line-commit' ? 'Initial workspace ' + 'Complete commit message '.repeat(48) + 'RECORD-END' : 'Initial workspace'
  if (phase === 'line-commit') {
    await writeFile(join(local, 'commit-line.ts'), 'const alphaToken = 10;\nconst betaToken = 20;\n\n')
  }
  await git(local, 'add', '.')
  await gitAt(local, '2026-10-25T09:00:00+08:00', 'commit', '-qm', subject)
  const root = await git(local, 'rev-parse', 'HEAD')
  await git(local, 'branch', 'feature/editor')
  await git(local, 'branch', 'release/next')
  await writeFile(join(local, 'src', 'editor.txt'), 'main branch\nline two\nline three\n' + editorContext)
  await gitAt(local, '2026-12-03T09:00:00+08:00', 'commit', '-qam', 'Improve the editor')
  await git(local, 'switch', 'feature/editor')
  await writeFile(join(local, 'feature.txt'), 'feature\n')
  await git(local, 'add', 'feature.txt')
  await gitAt(local, '2026-10-30T09:00:00+08:00', 'commit', '-qm', 'Add feature documentation')
  await git(local, 'switch', 'release/next')
  await writeFile(join(local, 'release.txt'), 'release notes\n')
  await git(local, 'add', 'release.txt')
  await gitAt(local, '2026-12-01T09:00:00+08:00', 'commit', '-qm', 'Prepare the next release')
  await git(local, 'switch', 'main')
  await gitAt(local, '2026-12-02T09:00:00+08:00', 'merge', '-q', '--no-ff', '-m', 'Integrate feature and release branches', 'feature/editor', 'release/next')
  const merge = await git(local, 'rev-parse', 'HEAD')
  await git(local, 'tag', '-a', 'v1.0', '-m', 'Release baseline', root)
  await git(local, 'init', '-q', '--bare', '-b', 'main', remote)
  await git(local, 'remote', 'add', 'origin', remote)
  await git(local, 'push', '-qu', 'origin', 'main', 'feature/editor', 'release/next', '--tags')
  await git(local, 'remote', 'set-head', 'origin', 'main')
  await git(local, '-c', 'core.autocrlf=false', 'clone', '-q', remote, peer)
  await writeFile(join(local, 'notes.txt'), 'edited notes\n')
  await writeFile(join(local, 'scratch.txt'), 'keep this local\n')
  return { local, remote, peer, root, merge, profile: home }
}

/** Clicks the fixture's visible control selected by its accessibility label or stable selector. */
async function select(page, selector) {
  await until(selector, () => page.evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(selector)})
    if (!item || item.disabled || !item.getClientRects().length) return false
    item.click()
    return true
  })()`))
}

/** Captures the current desktop WebView in the phase evidence directory. */
async function capture(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'))
}

/** Reads the currently rendered commit IDs from the virtualized row controls. */
function visibleCommits(page) {
  return page.evaluate('[...document.querySelectorAll(".history-row")].map(row => row.dataset.commit)')
}

/** Opens Git history and verifies its displayed commits against Git in the same repository. */
async function historyBaseline(page, data) {
  const args = ['--branches', '--remotes', '--tags', 'HEAD']
  const ordered = (await git(data.local, 'log', '--topo-order', '--format=%ct %H', ...args))
    .split(/\r?\n/).map(line => line.split(' '))
  const topology = ordered.map(([, oid]) => oid)
  const chronological = [...ordered].sort((a, b) => Number(b[0]) - Number(a[0])).map(([, oid]) => oid)
  assert.notDeepEqual(topology, chronological, 'fixture actually differs from date order')
  const expected = phase === 'g0' ? topology : chronological
  const parents = await git(data.local, 'log', '--topo-order', '--format=%H %P', ...args)
  const refs = await git(data.local, 'symbolic-ref', 'HEAD')
  const graph = await git(data.local, 'log', '--all', '--graph', '--decorate', '--oneline', '--topo-order')
  assert.equal((await git(data.local, 'show', '-s', '--format=%P', data.merge)).split(' ').length, 3)
  await select(page, 'button[aria-label="Git 历史"]')
  // The wide graph fixture inspects all rows together, so give its viewport the full dock height.
  if (phase === 'compact-history') await click(page, '最大化')
  await until('same worktree history', async () => (await visibleCommits(page)).length === expected.length)
  assert.deepEqual(await visibleCommits(page), expected)
  if (phase !== 'g0') {
    const dates = await page.evaluate('[...document.querySelectorAll(".history-row time")].map(time => Date.parse(time.dateTime))')
    assert.deepEqual(dates, [...dates].sort((a, b) => b - a))
    await verifyQuietHover(page, '.history-subject > .file-name')
  }
  const pixels = await page.evaluate(`(() => {
    const canvas = document.querySelector('.history-canvas')
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const columns = new Set()
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]) columns.add(Math.floor((i - 3) / 4) % canvas.width)
    }
    return [...columns]
  })()`)
  assert.ok(pixels.length > 12, 'real branches occupy more than a single graph lane')
  await writeFile(join(output, 'git-cli.txt'), [
    await git(data.local, 'rev-parse', '--show-toplevel'), refs, await git(data.local, 'show-ref', '--head'),
    parents, graph, 'Chronological CLI OIDs: ' + chronological.join(', '),
    'UI commit IDs: ' + JSON.stringify(await visibleCommits(page)),
    'Painted graph columns: ' + JSON.stringify(pixels),
    'Path src/editor.txt: ' + await git(data.local, 'log', '--full-history', '--format=%H', ...args, '--', 'src/editor.txt'),
  ].join('\n\n') + '\n')
  await capture(page, 'history')
}

/** Moves the real WebView pointer onto a visible Git control and verifies no hover popup renders. */
async function verifyQuietHover(page, selector) {
  const point = await until(selector + ' visible under pointer', () => page.evaluate(`(() => {
    const target = document.querySelector(${JSON.stringify(selector)})
    if (!target) return false
    const rect = target.getBoundingClientRect()
    const x = Math.round(rect.left + Math.min(rect.width / 2, 50))
    const y = Math.round(rect.top + rect.height / 2)
    return target.contains(document.elementFromPoint(x, y)) && { x, y }
  })()`))
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  // Wait past the old 600 ms delay so the assertion catches the original ref tooltip.
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 800))')
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.matches(':hover')`),
    true, selector + ' real pointer hover')
  assert.deepEqual(await page.evaluate(`[...document.querySelectorAll('.n-tooltip, [role=tooltip]')]
    .filter(node => node.getClientRects().length).map(node => node.textContent.trim())`), [], selector + ' shows no tooltip')
}

/** Exercises the history tree, branch selector and remote table using the real fixture data. */
async function verifyGitHoverSurfaces(page) {
  await verifyQuietHover(page, '.history-refs .n-tree-node-content__text > .file-name')
  assert.equal(await page.evaluate(`!!document.querySelector('.history-refs [aria-current="true"]')`), true)
  await capture(page, 'history-head-hover')
  await verifyQuietHover(page, '.history-ref-header .history-side-title')
  await select(page, 'button[aria-label="筛选"]')
  await verifyQuietHover(page, '.history-filters .n-checkbox')
  await waitText(page, '选择引用并填写文件路径后可用')
  await select(page, 'button[aria-label="筛选"]')

  await select(page, 'button[aria-label="选择分支"]')
  await verifyQuietHover(page, '.branch-picker-tree .n-tree-node-content__text > .file-name')
  await verifyQuietHover(page, '.branch-picker > strong')
  await input(page, '.branch-picker input', 'feature/editor')
  await click(page, 'feature/editor', '.branch-picker-tree .n-tree-node-content__text')
  await until('selected full branch name', () => page.evaluate(
    'document.querySelector(".branch-picker-actions .file-name")?.textContent === "feature/editor"',
  ))
  await capture(page, 'branch-picker-hover')
  await select(page, 'button[aria-label="选择分支"]')

  await clickMenu(page, 'button[aria-label="Git 菜单"]', '远程仓库设置')
  await verifyQuietHover(page, '.git-remotes-dialog [data-remote="origin"] td:nth-child(2)')
  await select(page, '.git-remotes-dialog [data-remote="origin"]')
  await click(page, '完整地址', '.remote-addresses summary')
  await until('full remote address is available by choice', () => page.evaluate(
    '!!document.querySelector(".remote-addresses[open] .remote-address-row code")',
  ))
  await capture(page, 'remote-addresses')
  await click(page, '关闭', '.git-remotes-dialog button')
}

/** Enters a value in an actual rendered input and sends its native input event. */
async function input(page, selector, value) {
  await until(selector, () => page.evaluate(`(() => {
    const field = document.querySelector(${JSON.stringify(selector)})
    if (!field) return false
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, ${JSON.stringify(value)})
    field.dispatchEvent(new Event('input', { bubbles: true }))
    return true
  })()`))
}

/** Verifies the complete document remains scrollable in the requested layout of the open Diff. */
async function verifyUnfoldedLayout(page, label, panes) {
  await click(page, label, '.diff-view-toggle button')
  const editors = '.git-diff-host .cm-editor'
  const viewport = panes === 2 ? '.git-diff-host .cm-mergeView' : '.git-diff-host .cm-scroller'
  await until(label + ' rendered comparison', () => page.evaluate(`document.querySelectorAll(${JSON.stringify(editors)}).length === ${panes}
    && document.querySelector('.git-diff-host .cm-content')?.innerText.length > 0`))
  assert.equal(await page.evaluate('document.querySelectorAll(".git-diff-host .cm-collapsedLines").length'), 0,
    label + ' has no folded unchanged lines')
  await until(label + ' can scroll through its unchanged middle', () => page.evaluate(`(() => {
    const scroller = document.querySelector(${JSON.stringify(viewport)})
    if (!scroller || scroller.scrollHeight <= scroller.clientHeight) return false
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2
    const contents = [...document.querySelectorAll('.git-diff-host .cm-content')]
    return contents.length === ${panes} && contents.every(content => content.textContent.includes('Unchanged context 080'))
  })()`))
  assert.equal(await page.evaluate('!!document.querySelector(".git-diff-host [contenteditable=true]")'), false)
}

/** Scrolls away from the changed lines and checks that either arrow can still reveal an endpoint. */
async function verifyRepeatDiffJump(page, panes, first, last = first) {
  const viewport = panes === 2 ? '.git-diff-host .cm-mergeView' : '.git-diff-host .cm-scroller'
  const total = first === last ? 1 : 2
  // Exercise the next endpoint twice and then the previous endpoint twice.
  for (const [button, marker, current] of [
    ['下一差异', first, 1], ['下一差异', last, total], ['下一差异', last, total],
    ['上一差异', first, 1], ['上一差异', first, 1],
  ]) {
    await until('scroll away from the Diff chunk', () => page.evaluate(`(() => {
      const scroller = document.querySelector(${JSON.stringify(viewport)})
      const middle = (scroller.scrollHeight - scroller.clientHeight) / 2
      scroller.scrollTop = middle
      return middle > 400 && Math.abs(scroller.scrollTop - middle) < 2
    })()`))
    const selector = '.git-diff button[aria-label="' + button + '"]'
    assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(selector)})?.disabled`), false,
      button + ' remains available after scrolling away')
    await select(page, selector)
    await until(button + ' reveals ' + marker, () => page.evaluate(`(() => {
      const bounds = document.querySelector(${JSON.stringify(viewport)})?.getBoundingClientRect()
      const line = [...document.querySelectorAll('.git-diff-host .cm-line')].find(
        item => item.textContent.trim() === ${JSON.stringify(marker)},
      )
      const count = document.querySelector('.diff-block-count')?.textContent.trim()
      const place = line?.getBoundingClientRect()
      return !!bounds && !!place && place.top >= bounds.top && place.bottom <= bounds.bottom
        && count === ${JSON.stringify(current + ' / ' + total)}
    })()`))
  }
}

/** Opens a real file from history and the working tree, then checks both full-context Diff layouts. */
async function verifyUnfoldedDiff(page, data) {
  const changedCommit = await git(data.local, 'log', '-1', '--format=%H', '--grep=^Improve the editor$')
  await select(page, '.history-row[data-commit="' + changedCommit + '"]')
  await until('actual history file comparison', () => page.evaluate(`(() => {
    const file = document.querySelector('.history-detail-files .history-change')
    if (!file?.textContent.includes('src/editor.txt')) return false
    file.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  await waitText(page, '历史比较 · 只读')
  await verifyUnfoldedLayout(page, '双栏', 2)
  if (phase === 'diff-navigation') await verifyRepeatDiffJump(page, 2, 'main branch')
  await capture(page, 'history-side-context')
  await verifyUnfoldedLayout(page, '统一', 1)
  if (phase === 'diff-navigation') await verifyRepeatDiffJump(page, 1, 'main branch')
  await capture(page, 'history-unified-context')
  await select(page, 'button[aria-label="关闭 Diff"]')
  await select(page, 'button[aria-label="关闭历史"]')

  const editor = join(data.local, 'src/editor.txt')
  const version = await git(data.local, 'show', 'HEAD:src/editor.txt')
  const working = version.replace(/^main branch/, 'working edit')
  // Keep two widely separated changes for endpoint navigation in the working-tree case.
  await writeFile(editor, (phase === 'diff-navigation'
    ? working.replace('Unchanged context 150', 'working edit near end')
    : working) + '\n')
  await select(page, 'button[aria-label="Git 变更"]')
  await until('actual working-tree comparison', () => page.evaluate(`(() => {
    const file = document.querySelector('.git-file[title="src/editor.txt"]')
    if (!file?.getClientRects().length) return false
    file.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  await verifyUnfoldedLayout(page, '双栏', 2)
  if (phase === 'diff-navigation') await verifyRepeatDiffJump(page, 2, 'working edit', 'working edit near end')
  await verifyUnfoldedLayout(page, '统一', 1)
  if (phase === 'diff-navigation') {
    await verifyRepeatDiffJump(page, 1, 'working edit', 'working edit near end')
    console.log('PASS both Diff layouts revisit single and multiple change endpoints after scrolling away')
  }
  console.log('PASS unchanged source is visible in both layouts of history and working-tree Diff')
  await select(page, 'button[aria-label="关闭 Diff"]')
}

/** Reads the real editor scroll position and its visible minimap marks for a fixture viewport. */
function codeMapState(page, scope) {
  return page.evaluate(`(() => {
    const rail = document.querySelector(${JSON.stringify(scope + ' .code-overview-rail')})
    if (!rail?.getClientRects().length) return null
    const scroll = document.getElementById(rail.getAttribute('aria-controls'))
    if (!scroll) return null
    const map = rail.getBoundingClientRect()
    const mask = rail.querySelector('.code-overview-viewport').getBoundingClientRect()
    const cursor = rail.querySelector('.code-overview-cursor').getBoundingClientRect()
    const ink = rail.querySelector('canvas').getContext('2d').getImageData(0, 0, rail.querySelector('canvas').width, rail.querySelector('canvas').height).data
    return {
      x: Math.round(map.left + map.width / 2), grip: Math.round(mask.top + mask.height / 2), height: map.height,
      maskTop: mask.top - map.top, maskHeight: mask.height, cursor: cursor.top - map.top,
      scroll: scroll.scrollTop, viewport: scroll.clientHeight, total: scroll.scrollHeight,
      current: Number(rail.getAttribute('aria-valuenow')),
      // Read maximum coverage so tiny antialiased glyphs can be distinguished from an empty bitmap.
      ink: ink.reduce((maximum, opacity, index) => index % 4 === 3 ? Math.max(maximum, opacity) : maximum, 0),
    }
  })()`)
}

/** Drags the actual minimap grip and asserts real scroll, mask motion and unchanged caret while held. */
async function dragCodeMap(page, scope) {
  const before = await until('minimap with scrollable viewport', async () => {
    const state = await codeMapState(page, scope)
    assert.ok(state?.ink >= 100 && state.maskHeight > 2 && state.total > state.viewport * 3, JSON.stringify(state))
    return state
  })
  const distance = Math.round(Math.min(100, before.height / 4))
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: before.x, y: before.grip })
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: before.x, y: before.grip, button: 'left', buttons: 1, clickCount: 1 })
  assert.equal((await codeMapState(page, scope)).scroll, before.scroll, 'grabbing the mask does not jump')
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: before.x, y: before.grip + distance, buttons: 1 })
  const after = await until('real viewport and mask moved during drag', async () => {
    const state = await codeMapState(page, scope)
    return state?.scroll > before.scroll + before.viewport && state.maskTop > before.maskTop + distance / 2 && state
  })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: before.x, y: before.grip + distance, button: 'left', clickCount: 1 })
  return { before, after }
}

/** Verifies the file thumbnail, viewport drag, caret and theme with real editor and Diff views. */
async function verifyCodeMap(page, data) {
  await select(page, 'button[aria-label="关闭历史"]')
  // Record only actual text drawing calls and forward them to the native canvas unchanged.
  await page.evaluate(`(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    window.codeMapGlyphs = []
    CanvasRenderingContext2D.prototype.fillText = function (...args) {
      if (this.canvas.classList.contains('code-overview')) window.codeMapGlyphs.push(String(args[0]))
      return Reflect.apply(fillText, this, args)
    }
  })()`)
  await click(page, 'map.ts', '.n-tree-node-content__text')
  const editor = '.editors .editor-pane'
  await until('the source overview has mounted', () => page.evaluate(
    'document.querySelector(".editor-tab.active .file-name")?.textContent === "map.ts"'
    + ' && document.querySelector(".editors .code-overview")?.getBoundingClientRect().width > 0',
  ))
  assert.equal(await page.evaluate('!!document.querySelector(".editors .code-overview-rail[role=scrollbar]")'), true,
    'the overview has an interactive viewport control')
  await until('the thumbnail paints real source glyphs', () => page.evaluate(
    'window.codeMapGlyphs.some(text => text.includes("sample"))',
  ))
  await capture(page, 'editor-light')
  const { before, after } = await dragCodeMap(page, editor)
  assert.ok(Math.abs(after.cursor - before.cursor) < 1, 'moving viewport does not move the caret marker')
  const expectedHeight = (before.height - 8) * before.viewport / before.total
  assert.ok(Math.abs(before.maskHeight - expectedHeight) < 6, 'mask matches actual visible viewport extent')
  await page.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', x: after.x, y: after.grip, deltaX: 0, deltaY: 120,
  })
  await until('wheel over minimap scrolls its editor', async () => (await codeMapState(page, editor)).scroll > after.scroll + 40)

  // Move the real caret through native keyboard events and check its mark independently of viewport scroll.
  await page.evaluate('document.querySelector(".editors .cm-content").focus()')
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36, modifiers: 2 })
  for (let index = 0; index < 16; index++) {
    await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowDown', code: 'ArrowDown', windowsVirtualKeyCode: 40 })
  }
  await until('the marker follows the editor caret', async () => (await codeMapState(page, editor)).cursor > before.cursor + 12)
  await page.send('Emulation.setDeviceMetricsOverride', { width: 660, height: 840, deviceScaleFactor: 1, mobile: false })
  await until('the narrow editor reclaims map space', async () => !(await codeMapState(page, editor)))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
  await until('the wider editor restores its code map', () => codeMapState(page, editor))

  const light = await page.evaluate('getComputedStyle(document.querySelector(".workbench")).getPropertyValue("--editor")')
  await select(page, 'button[aria-label="工作台设置"]')
  await click(page, '深色', '.theme-card')
  await click(page, '保存设置', '.appearance-footer button')
  await until('dark theme applied', () => page.evaluate(
    'getComputedStyle(document.querySelector(".workbench")).getPropertyValue("--editor") !== ' + JSON.stringify(light)
    + ' && !document.querySelector(".appearance-dialog")',
  ))
  assert.ok((await codeMapState(page, editor)).ink >= 100, 'dark theme retains visible source glyphs')
  await capture(page, 'editor-dark')

  const file = join(data.local, 'map.ts')
  const committed = await git(data.local, 'show', 'HEAD:map.ts')
  await writeFile(file, committed.replace('return value + 1', 'return value + 2') + '\n')
  await select(page, 'button[aria-label="Git 变更"]')
  await until('real Diff with a code map', () => page.evaluate(`(() => {
    const row = document.querySelector('.git-file[title="map.ts"]')
    if (!row?.getClientRects().length) return false
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  await click(page, '双栏', '.diff-view-toggle button')
  await dragCodeMap(page, '.git-diff-host .cm-mergeView')
  await capture(page, 'diff-dark')
  await select(page, 'button[aria-label="关闭 Diff"]')
  console.log('PASS source glyphs, viewport sizing, captured drag, wheel, caret, dark theme and shared Diff viewport')
}

/** Uses real WebView2 pointer and keyboard events to verify full commit labels and source selection. */
async function verifyLineCommit(page, data) {
  await select(page, 'button[aria-label="关闭历史"]')
  const historyVisible = () => page.evaluate('!!document.querySelector(".git-history")?.getClientRects().length')
  await until('history dock was closed', async () => !(await historyVisible()))
  await click(page, 'commit-line.ts', '.n-tree-node-content__text')
  await until('confirmed Git subject', () => page.evaluate(
    'document.querySelector("[data-blame]")?.dataset.blame.endsWith("RECORD-END")',
  ))
  const geometry = await page.evaluate(`(() => {
    const label = document.querySelector('.line-commit:not([hidden])')
    if (!label) return null
    const scroller = label.closest('.cm-scroller')
    const box = label.getBoundingClientRect()
    const row = scroller.querySelector('.cm-activeLine').getBoundingClientRect()
    return {
      text: label.textContent, pointer: getComputedStyle(label).pointerEvents, nowrap: getComputedStyle(label).whiteSpace,
      gap: Math.abs((box.top + box.bottom - row.top - row.bottom) / 2),
      height: row.height, visibleRight: scroller.getBoundingClientRect().right,
      right: box.right, extra: scroller.scrollWidth - scroller.clientWidth,
      x: Math.round(box.left + 18), y: Math.round(box.top + box.height / 2),
    }
  })()`)
  assert.ok(geometry?.text.endsWith('RECORD-END'), 'a separate overlay holds the entire real commit subject')
  assert.equal(geometry.pointer, 'none')
  assert.equal(geometry.nowrap, 'nowrap')
  assert.ok(geometry.gap < 2, JSON.stringify(geometry))
  assert.ok(geometry.right > geometry.visibleRight && geometry.extra > 100, 'horizontal scroll can expose the rest of the label')
  await clickMenu(page, 'button[aria-label="更多编辑器操作"]', '换行显示')
  await until('soft wrap preserves the single source row and scrollable commit', () => page.evaluate(`(() => {
    const label = document.querySelector('.line-commit:not([hidden])')
    const scroller = label?.closest('.cm-scroller')
    const row = scroller?.querySelector('.cm-lineWrapping .cm-activeLine')
    return row && Math.abs(row.getBoundingClientRect().height - ${geometry.height}) < 1 &&
      scroller.scrollWidth - scroller.clientWidth > 100
  })()`))
  await page.evaluate('document.querySelector(".editor-host .cm-scroller").scrollLeft = 100000')
  await until('full commit end reachable', () => page.evaluate(`(() => {
    const label = document.querySelector('.line-commit:not([hidden])')
    return label && label.getBoundingClientRect().right <= label.closest('.cm-scroller').getBoundingClientRect().right + 2
  })()`))
  await capture(page, 'full-record-end')
  await page.evaluate('document.querySelector(".editor-host .cm-scroller").scrollLeft = 0')

  // A normal click over the visible annotation reaches the source row. Alt is required to open history.
  /** Sends a real pointer press or release with the matching button state. */
  const press = (type, x, y, modifiers = 0, clickCount = 1) =>
    page.send('Input.dispatchMouseEvent', { type, x, y, modifiers, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount })
  await press('mousePressed', geometry.x, geometry.y)
  await press('mouseReleased', geometry.x, geometry.y)
  assert.equal(await historyVisible(), false, 'ordinary click does not filter history')

  // Use the dark preset to exercise the active-line blend and actual drawn selection rectangles.
  await select(page, 'button[aria-label="工作台设置"]')
  await click(page, '深色', '.theme-card')
  await click(page, '保存设置', '.appearance-footer button')
  await until('dark editor applied', () => page.evaluate('!document.querySelector(".appearance-dialog") && getComputedStyle(document.querySelector(".workbench")).getPropertyValue("--editor").trim() === "#111c25"'))
  await page.evaluate(`(() => {
    const editor = document.querySelector('.editor-host .cm-content')
    editor.focus({ preventScroll: true })
    editor.closest('.cm-scroller').scrollLeft = 0
  })()`)
  const word = await until('the source word is within the editor viewport', () => page.evaluate(`(() => {
    const line = document.querySelector('.editor-host .cm-line')
    const text = [...line.childNodes].find(node => node.textContent.includes('alphaToken'))
    const node = text.firstChild ?? text
    const range = new Range()
    const offset = node.textContent.indexOf('alphaToken')
    range.setStart(node, offset)
    range.setEnd(node, offset + 10)
    const box = range.getBoundingClientRect()
    const x = Math.round((box.left + box.right) / 2)
    const y = Math.round((box.top + box.bottom) / 2)
    if (!document.elementFromPoint(x, y)?.closest('.cm-content')) {
      throw Error(JSON.stringify({ x, y, scrollLeft: line.closest('.cm-scroller').scrollLeft }))
    }
    return { x, y }
  })()`))
  await press('mousePressed', word.x, word.y)
  await press('mouseReleased', word.x, word.y)
  await press('mousePressed', word.x, word.y, 0, 2)
  await press('mouseReleased', word.x, word.y, 0, 2)
  await until('double-clicked word has a themed selection rectangle', async () => {
    const selection = await page.evaluate(`(() => {
      const editor = document.querySelector('.editor-host .cm-editor')
      const mark = editor.querySelector('.cm-selectionBackground')
      return {
        text: getSelection().toString(), width: mark?.getBoundingClientRect().width,
        background: mark && getComputedStyle(mark).backgroundColor,
        active: getComputedStyle(editor.querySelector('.cm-activeLine')).backgroundColor,
        target: document.elementFromPoint(${word.x}, ${word.y})?.className,
      }
    })()`)
    assert.ok(selection.text === 'alphaToken' && selection.width > 0 && selection.background !== 'rgb(215, 212, 240)' &&
      selection.active !== selection.background, JSON.stringify(selection))
    return true
  })
  await capture(page, 'dark-word-selection')

  // The selection endpoint on the second active row must have a visible rectangle too.
  const key = (type, key, windowsVirtualKeyCode, modifiers = 0) =>
    page.send('Input.dispatchKeyEvent', { type, key, windowsVirtualKeyCode, modifiers })
  await key('rawKeyDown', 'ArrowDown', 40, 8)
  await key('keyUp', 'ArrowDown', 40, 8)
  await until('selection reaches the active final row', () => page.evaluate(`(() => {
    const active = document.querySelector('.editor-host .cm-activeLine').getBoundingClientRect()
    return getSelection().toString().includes('beta') &&
      [...document.querySelectorAll('.editor-host .cm-selectionBackground')].some(mark => {
        const box = mark.getBoundingClientRect()
        return box.width > 0 && box.bottom > active.top && box.top < active.bottom
      })
  })()`))
  await capture(page, 'dark-multiline-selection')
  await key('rawKeyDown', 'End', 35, 2)
  await key('keyUp', 'End', 35, 2)
  await until('blank last row has no annotation', () => page.evaluate(
    'document.querySelector(".editor-host .cm-activeLine")?.textContent === "" && !document.querySelector(".line-commit:not([hidden])") && !document.querySelector(\'button[aria-label^="定位提交 "]\')',
  ))
  await key('rawKeyDown', 'Home', 36, 2)
  await key('keyUp', 'Home', 36, 2)
  await until('original line restored for Alt-click', () => page.evaluate('!!document.querySelector(".line-commit:not([hidden])")'))
  await key('rawKeyDown', 'Alt', 18, 1)
  await until('Alt is required to engage the label', () => page.evaluate('getComputedStyle(document.querySelector(".line-commit")).pointerEvents === "auto"'))
  await press('mousePressed', geometry.x, geometry.y, 1)
  await press('mouseReleased', geometry.x, geometry.y, 1)
  await key('keyUp', 'Alt', 18)
  const root = await git(data.local, 'rev-list', '--max-parents=0', 'HEAD')
  await until('Alt-click selects the actual commit', () => page.evaluate(
    'document.querySelector(".history-details .history-meta code")?.innerText === ' + JSON.stringify(root)
    + ' && document.querySelector(".history-details")?.innerText.includes("已定位到该行提交")',
  ))
  await capture(page, 'alt-commit-history')
  console.log('PASS complete inline commit, horizontal scroll, centered label, blank line, dark selection and Alt-click')
}

/**
 * Moves the WebView pointer onto the given reference selector and optionally clicks it one or two times.
 * Resolves after dispatching native pointer input, leaving the pointer on the reference.
 */
async function pointAtReference(page, selector, clicks = 0) {
  const point = await until(selector + ' under pointer', () => page.evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)})
    if (!node) return false
    node.scrollIntoView({ block: 'nearest' })
    const box = node.querySelector('.file-name').getBoundingClientRect()
    const x = Math.round(box.left + Math.min(box.width / 2, 24))
    const y = Math.round(box.top + box.height / 2)
    return node.contains(document.elementFromPoint(x, y)) && { x, y }
  })()`))
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  for (let clickCount = 1; clickCount <= clicks; clickCount++) {
    const press = { ...point, button: 'left', clickCount }
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...press })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...press })
  }
}

/** Verifies the dock, real branch and tag filters, and responsive commit geometry for the fixture. */
async function verifyHistory(page, data) {
  assert.equal(await page.evaluate("document.querySelector('.editor-tab.active')?.innerText.includes('notes.txt')"), true)
  assert.equal(await page.evaluate(`(() => {
    const dock = document.querySelector('.history-dock').getBoundingClientRect()
    const split = document.querySelector('.workbench-split').getBoundingClientRect()
    return Math.abs(dock.left - split.left) < 2
  })()`), true)
  await waitText(page, 'editor')
  if (phase === 'g5') {
    const height = await page.evaluate('document.querySelector(".history-dock").getBoundingClientRect().height')
    await page.evaluate('document.querySelector(".history-resizer").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }))')
    await until('history dock resized', () => page.evaluate('document.querySelector(".history-dock").getBoundingClientRect().height > ' + height))
    await click(page, '最大化')
    await until('history dock maximized', () => page.evaluate('!!document.querySelector(".history-maximized")'))
    await click(page, '还原')
  }
  await select(page, 'button[aria-label="筛选"]')
  await input(page, 'input[placeholder="作者"]', 'Git UX Tester')
  await input(page, 'input[placeholder="起始日期 (YYYY-MM-DD)"]', '2000-01-01')
  await input(page, 'input[placeholder="截止日期 (YYYY-MM-DD)"]', '2099-12-31')
  await input(page, 'input[placeholder="仓库相对路径"]', 'src/editor.txt')
  await input(page, 'input[placeholder="搜索提交"]', 'Improve the editor')
  const expected = await git(data.local, 'log', '--topo-order', '--full-history', '--branches', '--remotes', '--tags',
    '--author=Git UX Tester', '--since-as-filter=2000-01-01T00:00:00', '--until=2099-12-31T23:59:59',
    '--fixed-strings', '--grep=Improve the editor', '--format=%H', '--', 'src/editor.txt')
  await until('combined Git filters', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify([expected]))
  await capture(page, 'history-filters')
  await click(page, '清除筛选')
  await until('cleared filters', async () => (await visibleCommits(page)).length === 5)
  const branch = '.history-refs [data-history-ref="refs/heads/feature/editor"]'
  const tag = '.history-refs [data-history-ref="refs/tags/v1.0"]'
  const search = 'input[placeholder="搜索提交"]'
  const chip = '.history-active-ref'
  const closeChip = chip + ' button'
  const all = await visibleCommits(page)
  assert.equal(await page.evaluate('!!document.querySelector(".history-query .n-select, .history-active-ref")'), false)
  assert.ok(await page.evaluate(`(() => {
    const search = document.querySelector('.history-query .n-input').getBoundingClientRect()
    const time = document.querySelector('.history-labels .history-fixed-column')
    return Math.abs(search.left - time.getBoundingClientRect().left - parseFloat(getComputedStyle(time).paddingLeft)) < 1
  })()`), 'search aligns with the text of the time header')
  await input(page, 'input[placeholder="搜索分支或标签"]', 'feature/editor')
  const hover = await until('branch appears in the tree', () => page.evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(branch)})
    return row && { rest: getComputedStyle(row).backgroundColor, fill: getComputedStyle(row).getPropertyValue('--n-node-color-hover').trim() }
  })()`))
  await pointAtReference(page, branch)
  const hoverColor = await page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(branch)})).backgroundColor`)
  assert.notEqual(hoverColor, hover.rest)
  assert.match(hover.fill, /21%/)
  await pointAtReference(page, branch, 1)
  await until('branch selected in tree', () => page.evaluate(`document.querySelector(${JSON.stringify(branch)}).classList.contains('n-tree-node--selected')`))
  await page.evaluate('new Promise(resolve => setTimeout(resolve, 320))')
  assert.deepEqual(await visibleCommits(page), all, 'single click keeps the same Git query')
  assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(chip)})`), false)
  await pointAtReference(page, branch, 2)
  const branchIds = (await git(data.local, 'log', '--format=%H', 'refs/heads/feature/editor')).split(/\r?\n/)
  await until('branch scoped log', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify(branchIds))
  await until('branch filter tag', () => page.evaluate(`document.querySelector(${JSON.stringify(chip)})?.innerText.includes('feature/editor')`))
  const refBadge = await page.evaluate(`(() => {
    const badge = document.querySelector('.history-row[data-commit="${branchIds[0]}"] .history-ref')
    return { label: badge?.getAttribute('aria-label'), count: badge?.querySelector('.history-ref-count')?.textContent,
      multi: !!badge?.querySelector('svg.lucide-tags') }
  })()`)
  assert.deepEqual(refBadge, { label: '2 个分支：refs/heads/feature/editor · refs/remotes/origin/feature/editor', count: '2', multi: true })
  await capture(page, 'history-branch-filter')
  // Clearing scope preserves the independent commit search.
  await input(page, search, 'Add feature documentation')
  await until('branch and text intersect', async () => (await visibleCommits(page)).length === 1)
  await select(page, closeChip)
  assert.equal(await page.evaluate(`document.querySelector(${JSON.stringify(search)}).value`), 'Add feature documentation')
  await input(page, search, '')
  await until('reference filter cleared', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify(all))
  await input(page, 'input[placeholder="搜索分支或标签"]', 'v1.0')
  await pointAtReference(page, tag, 2)
  await until('tag scoped log', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify([data.root]))
  await until('tag badge and filter tag', () => page.evaluate(`document.querySelector(${JSON.stringify(chip)})?.innerText.includes('v1.0') && !!document.querySelector('.history-ref svg.lucide-tag')`))
  await select(page, closeChip)
  await until('all refs restored after clearing tag', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify(all))
  assert.equal(await git(data.local, 'branch', '--show-current'), 'main')
  await page.send('Emulation.setDeviceMetricsOverride', { width: 720, height: 680, deviceScaleFactor: 1, mobile: false })
  await until('narrow history navigation', () => page.evaluate('!!document.querySelector(".history-compact-nav")?.getClientRects().length'))
  await capture(page, 'history-narrow')
  await until('no document horizontal overflow', () => page.evaluate('document.documentElement.scrollWidth <= innerWidth'))
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
}

/** Sets one visible file checkbox to the intended state without invoking Git staging. */
async function checkFile(page, label, checked = true) {
  const selector = '.git-panel [aria-label=' + JSON.stringify(label) + ']'
  await until(label + ' selection', () => page.evaluate(`(() => {
    const checkbox = document.querySelector(${JSON.stringify(selector)})
    if (!checkbox || !checkbox.getClientRects().length) return false
    const active = checkbox.getAttribute('aria-checked') === 'true' || checkbox.classList.contains('n-checkbox--checked')
    if (active === ${checked}) return true
    if (checkbox.getAttribute('aria-disabled') === 'true' || checkbox.classList.contains('n-checkbox--disabled')) return false
    checkbox.click()
    return false
  })()`))
}

/** Verifies both commit modes, exact candidate verification and an unchanged editor buffer. */
async function verifyCommit(page, data) {
  const { local, merge } = data
  await select(page, 'button[aria-label="Git 变更"]')
  await waitText(page, '未纳入版本管理')
  await checkFile(page, '变更文件 notes.txt')
  assert.equal(await git(local, 'diff', '--cached', '--name-only'), '')
  await until('ordinary file Diff', () => page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('.git-file')).find(el => el.textContent.includes('notes.txt'))
    if (!button) return false
    button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  await until('actual working Diff', () => page.evaluate('document.querySelector(".git-diff-host")?.innerText.includes("edited notes")'))
  await select(page, 'button[aria-label="关闭 Diff"]')
  await input(page, 'input[placeholder="提交说明"]', 'Submit only the selected notes')
  await capture(page, 'ordinary-commit')
  // Start confirmation while the edit is still in the auto-save debounce interval.
  await edit(page, 'unsaved editor data')
  await click(page, '提交', '.git-commit-actions button')
  await waitText(page, '这些文件有未保存内容')
  await writeFile(join(local, 'notes.txt'), 'external change while confirming\n')
  await click(page, '确认')
  await until('candidate or snapshot changed', () => page.evaluate('document.body.innerText.includes("内容已变化") || document.body.innerText.includes("状态已变化")'))
  assert.equal(await git(local, 'rev-parse', 'HEAD'), merge)
  assert.equal(await git(local, 'diff', '--cached', '--name-only'), '')
  await click(page, '提交', '.git-commit-actions button')
  await waitText(page, '候选内容编号')
  await click(page, '确认')
  await waitText(page, '已提交 ')
  assert.equal(await git(local, 'show', '--format=', '--name-only', 'HEAD'), 'notes.txt')
  assert.equal(await git(local, 'show', 'HEAD:notes.txt'), 'external change while confirming')
  assert.equal(await git(local, 'ls-files', '--others', '--exclude-standard'), 'scratch.txt')
  assert.equal(await page.evaluate('document.querySelector(".cm-content")?.innerText.includes("unsaved editor data")'), true)

  await writeFile(join(local, 'src', 'editor.txt'), 'pre-staged content\n')
  await git(local, 'add', 'src/editor.txt')
  await writeFile(join(local, 'src', 'editor.txt'), 'remaining working content\n')
  await writeFile(join(local, 'release.txt'), 'staged separate file\n')
  await git(local, 'add', 'release.txt')
  await waitText(page, 'editor.txt')
  await checkFile(page, '变更文件 release.txt')
  await input(page, 'input[placeholder="提交说明"]', 'Commit only the reviewed index')
  const indexBefore = await git(local, 'ls-files', '--stage')
  const before = await git(local, 'rev-parse', 'HEAD')
  await click(page, '提交', '.git-commit-actions button')
  await waitText(page, '有未勾选的暂存文件')
  await checkFile(page, '变更文件 src/editor.txt')
  await click(page, '提交', '.git-commit-actions button')
  assert.equal(await git(local, 'ls-files', '--stage'), indexBefore)
  assert.equal(await git(local, 'rev-parse', 'HEAD'), before)

  await clickMenu(page, 'button[aria-label="更多变更操作"]', '显示暂存区')
  await waitText(page, '2 个已暂存文件')
  assert.equal(await git(local, 'ls-files', '--stage'), indexBefore)
  await capture(page, 'professional-index')
  await click(page, '提交', '.git-commit-actions button')
  await waitText(page, 'src/editor.txt')
  await click(page, '确认')
  await until('professional commit completed', async () => await git(local, 'rev-parse', 'HEAD') !== before)
  assert.equal(await git(local, 'show', 'HEAD:src/editor.txt'), 'pre-staged content')
  assert.equal(await git(local, 'diff', '--name-only'), 'src/editor.txt')
  assert.equal(await git(local, 'ls-files', '--others', '--exclude-standard'), 'scratch.txt')
  await clickMenu(page, 'button[aria-label="更多变更操作"]', '按文件选择提交')
  // Clear the unrelated working change even when ordinary mode restored it from the earlier trial.
  await checkFile(page, '变更文件 src/editor.txt', false)
  await waitText(page, '本次提交 0 个文件')
  // Redirect only this fixture's push URL to a missing local repository and verify partial success.
  const originalRemoteTip = await git(data.remote, 'rev-parse', 'refs/heads/main')
  await git(local, 'remote', 'set-url', '--push', 'origin', join(data.profile, 'unavailable.git'))
  await writeFile(join(local, 'publish.txt'), 'commit survives a rejected delivery\n')
  await checkFile(page, '未纳入版本管理 publish.txt')
  await input(page, 'input[placeholder="提交说明"]', 'Commit survives an unavailable remote')
  await click(page, '提交并推送', '.git-commit-actions button')
  await waitText(page, '推送到：origin/main')
  await click(page, '确认')
  await until('local commit retained after remote failure', () => page.evaluate(
    'document.body.innerText.includes("已提交 ") && document.body.innerText.includes("Git 远程操作失败")'
  ))
  assert.equal(await git(local, 'show', '--format=', '--name-only', 'HEAD'), 'publish.txt')
  assert.equal(await git(data.remote, 'rev-parse', 'refs/heads/main'), originalRemoteTip)
  // Prove the draft stayed local, then dispose of the test buffer so the fixture can close normally.
  await select(page, 'button[aria-label="关闭 notes.txt"]')
  await waitText(page, '放弃 notes.txt 的未保存修改')
  await click(page, '确认')
}

/** Chooses a reference from the actual branch picker and executes the explicit switch action. */
async function switchBranch(page, query, label) {
  await select(page, 'button[aria-label="选择分支"]')
  await input(page, 'input[placeholder="搜索本地或远程分支"]', query)
  await click(page, label, '.branch-picker .n-tree-node-content__text')
  await click(page, '切换到此分支', '.branch-picker-actions button')
}

/** Checks the live titlebar controls at wide and zoomed widths and records both layouts. */
async function verifyGitToolbarLayout(page) {
  await select(page, 'button[aria-label="Git 变更"]')
  await until('worktree changes ready', () => page.evaluate('!!document.querySelector(".git-panel .git-groups")'))
  const layout = `(() => {
    // Hit-test each control's center and keep the native caption area out of the measured sequence.
    const array = ['项目菜单', '选择分支', '同步', 'Git 菜单', '查找文件', '顶栏设置'].map(label => {
      const button = document.querySelector('.toolbar button[aria-label="' + label + '"]')
      const rect = button.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return { label, left: rect.left, right: rect.right, clickable: hit?.closest('button') === button }
    })
    array.push({ label: '标题栏可用空间', left: document.querySelector('.caption-controls')?.getBoundingClientRect().left ?? innerWidth })
    return array
  })()`
  for (const [name, width, height, zoom] of [['wide', 1660, 960, 1], ['compact', 680, 500, 1.5]]) {
    await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await page.evaluate(`(() => {
      // A stylesheet survives Vue updating the workbench's inline theme tokens.
      let style = document.querySelector('#toolbar-audit-zoom')
      if (!style) {
        style = document.createElement('style')
        style.id = 'toolbar-audit-zoom'
        document.head.append(style)
      }
      style.textContent = '.workbench { --ui-scale: ${zoom} !important; }'
    })()`)
    if (name === 'compact') {
      await until('compact sidebar layout', () => page.evaluate('!!document.querySelector(".workbench-split.sidebar-overlay")'))
      if (await page.evaluate('!!document.querySelector(".workbench-split.sidebar-collapsed")')) {
        await select(page, 'button[aria-label="Git 变更"]')
      }
    }
    assert.equal(await page.evaluate('Number(getComputedStyle(document.querySelector(".workbench")).zoom)'), zoom)
    const bounds = await page.evaluate(layout)
    assert.ok(bounds.slice(0, -1).every((item, index) => item.clickable && item.right <= bounds[index + 1].left + 1),
      name + ': ' + JSON.stringify(bounds))
    const fieldEdges = await until(name + ' visible sidebar fields', () => page.evaluate(`(() => {
      const fields = [...document.querySelectorAll('.git-panel .git-repository-picker')]
        .map(row => row.firstElementChild.getBoundingClientRect())
      const viewport = document.querySelector('.git-panel').getBoundingClientRect()
      return fields.length === 2 && fields.every(rect => rect.width > 0 && rect.right <= viewport.right)
        ? fields.map(rect => rect.right)
        : false
    })()`))
    assert.ok(Math.abs(fieldEdges[0] - fieldEdges[1]) < 1, name + ' fields align: ' + fieldEdges.join(', '))
    await capture(page, 'toolbar-' + name)
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
  await page.evaluate("document.querySelector('#toolbar-audit-zoom').remove()")
  await capture(page, 'changes-without-branch-summary')
  await select(page, 'button[aria-label="项目文件"]')
}

/** Verifies real checkout, explicit targets, tracking, divergence and a rejected push. */
async function verifySync(page, data) {
  const { local, remote, peer } = data
  await git(local, 'add', '--', 'notes.txt', 'scratch.txt')
  await git(local, 'commit', '-qm', 'Local publication')
  await until('local update observed', () => page.evaluate('document.querySelector(".toolbar-sync")?.innerText.includes("↑1")'))
  await select(page, 'button[aria-label="选择分支"]')
  await input(page, 'input[placeholder="搜索本地或远程分支"]', 'feature/editor')
  await click(page, 'feature/editor', '.branch-picker .n-tree-node-content__text')
  await capture(page, 'branch-selector')
  await click(page, '切换到此分支', '.branch-picker-actions button')
  await until('real feature checkout', async () => await git(local, 'branch', '--show-current') === 'feature/editor')
  await until('feature toolbar', () => page.evaluate('document.querySelector(".toolbar-branch")?.innerText.includes("feature/editor")'))
  await switchBranch(page, 'main', 'main')
  await until('real main checkout', async () => await git(local, 'branch', '--show-current') === 'main')

  await select(page, 'button[aria-label="同步"]')
  await until('dedicated synchronization menu', () => page.evaluate('document.body.innerText.includes("查看待同步提交")'))
  await capture(page, 'sync-menu')
  await click(page, '推送提交', '.n-dropdown-option-body__label')
  await click(page, '推送提交', '.git-task-actions button')
  await waitText(page, 'main → origin/main')
  await click(page, '确认')
  await waitText(page, '推送成功')
  const published = await git(local, 'rev-parse', 'HEAD')
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/main'), published)
  await click(page, '关闭', '.git-task-actions button')

  await git(peer, 'config', 'user.name', 'Git UX Peer')
  await git(peer, 'config', 'user.email', 'git-ux-peer@example.invalid')
  await git(peer, 'config', 'commit.gpgsign', 'false')
  await git(peer, 'pull', '-q', '--ff-only')
  await writeFile(join(peer, 'peer.txt'), 'fetched changes\n')
  await git(peer, 'add', 'peer.txt')
  await git(peer, 'commit', '-qm', 'Peer update')
  await git(peer, 'push', '-q')
  const peerTip = await git(peer, 'rev-parse', 'HEAD')
  await clickMenu(page, 'button[aria-label="同步"]', '获取远程信息')
  await click(page, '获取远程信息', '.git-task-actions button')
  await until('tracking updated by fetch', async () => await git(local, 'rev-parse', 'origin/main') === peerTip)
  assert.equal(await git(local, 'rev-parse', 'HEAD'), published)
  await click(page, '关闭', '.git-task-actions button')
  await clickMenu(page, 'button[aria-label="同步"]', '拉取更新')
  await click(page, '拉取更新', '.git-task-actions button')
  await waitText(page, 'origin/main → main')
  await click(page, '确认')
  await until('fast-forward reached peer tip', async () => await git(local, 'rev-parse', 'HEAD') === peerTip)
  await click(page, '关闭', '.git-task-actions button')

  await git(local, 'branch', '--no-track', 'associate-me')
  await until('new local branch observed', () => page.evaluate('document.querySelector(".toolbar-branch")?.innerText.includes("main")'))
  await switchBranch(page, 'associate-me', 'associate-me')
  await until('new branch checkout', async () => await git(local, 'branch', '--show-current') === 'associate-me')
  await clickMenu(page, 'button[aria-label="同步"]', '拉取更新')
  await waitText(page, '当前分支还没有关联的远程分支')
  await select(page, '.git-task-dialog [aria-label="同步远程分支"] .n-base-selection')
  await click(page, 'main', '.n-base-select-option')
  await click(page, '关联此分支', '.git-task-actions button')
  await waitText(page, 'origin/main → associate-me')
  await click(page, '确认')
  await until('real upstream association', async () => await git(local, 'rev-parse', '--abbrev-ref', '@{upstream}') === 'origin/main')
  await click(page, '关闭', '.git-task-actions button')
  await switchBranch(page, 'main', 'main')
  await until('main restored', async () => await git(local, 'branch', '--show-current') === 'main')

  await writeFile(join(local, 'local-divergence.txt'), 'local divergence\n')
  await git(local, 'add', 'local-divergence.txt')
  await git(local, 'commit', '-qm', 'Local divergence')
  const localTip = await git(local, 'rev-parse', 'HEAD')
  await writeFile(join(peer, 'peer-divergence.txt'), 'remote divergence\n')
  await git(peer, 'add', 'peer-divergence.txt')
  await git(peer, 'commit', '-qm', 'Remote divergence')
  await git(peer, 'push', '-q')
  const remoteTip = await git(peer, 'rev-parse', 'HEAD')
  await clickMenu(page, 'button[aria-label="同步"]', '拉取更新')
  await click(page, '拉取更新', '.git-task-actions button')
  await click(page, '确认')
  await waitText(page, '本地和远程存在不同的提交')
  assert.equal(await git(local, 'rev-parse', 'HEAD'), localTip)
  await click(page, '查看待推送提交', '.git-task-dialog button')
  await until('outgoing range equals Git CLI', async () => JSON.stringify(await visibleCommits(page)) === JSON.stringify([localTip]))
  await clickMenu(page, 'button[aria-label="同步"]', '推送提交')
  await click(page, '推送提交', '.git-task-actions button')
  await click(page, '确认')
  await waitText(page, '本地和远程存在不同的提交')
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/main'), remoteTip)
  assert.equal(await git(local, 'rev-parse', 'HEAD'), localTip)
  await click(page, '关闭', '.git-task-actions button')
  await select(page, 'button[aria-label="Git 菜单"]')
  await waitText(page, '临时保存修改与记录')
  assert.equal(await page.evaluate('document.body.innerText.includes("高级 Git")'), false)
  await capture(page, 'git-menu')
  await click(page, '版本历史', '.n-dropdown-option-body__label')
  await writeFile(join(output, 'sync-cli.txt'), [
    await git(local, 'branch', '-vv'), await git(local, 'rev-list', '--left-right', 'main...origin/main'),
    'Verified remote tip: ' + remoteTip, 'Verified local tip: ' + localTip,
  ].join('\n\n') + '\n')
}

/** Validates configuration-only CRUD and verifies the original bare server remains unchanged. */
async function verifyRemotes(page, data) {
  const { local, remote } = data
  const remoteBefore = await git(remote, 'for-each-ref', '--format=%(refname) %(objectname)')
  const alternate = join(data.profile, 'alternate.git')
  await git(local, 'init', '-q', '--bare', '-b', 'main', alternate)
  await clickMenu(page, 'button[aria-label="Git 菜单"]', '远程仓库设置')
  await select(page, '.git-remotes-dialog [data-remote="origin"]')
  assert.equal(await page.evaluate(`(() => {
    const dialog = document.querySelector('.git-remotes-dialog')
    return !dialog.querySelector('.n-select') && !/拉取更新|强制推送|删除远程分支/.test(dialog.innerText)
  })()`), true)
  await capture(page, 'remote-settings')
  await click(page, '添加', '.git-remotes-dialog button')
  await input(page, 'input[placeholder="远程名称"]', 'review-url')
  await input(page, 'input[placeholder="SSH、HTTPS 或本地绝对路径"]', remote)
  await click(page, '保存配置', '.remote-editor button')
  await select(page, '.git-remotes-dialog [data-remote="review-url"]')
  assert.equal((await git(local, 'config', '--local', '--get', 'remote.review-url.url')).replaceAll('\\', '/'), remote.replaceAll('\\', '/'))
  await click(page, '编辑地址', '.git-remotes-dialog button')
  await input(page, 'input[placeholder="SSH、HTTPS 或本地绝对路径"]', alternate)
  await click(page, '保存配置', '.remote-editor button')
  await until('edited configuration', async () => (await git(local, 'config', '--local', '--get', 'remote.review-url.url')).replaceAll('\\', '/') === alternate.replaceAll('\\', '/'))
  await click(page, '重命名', '.git-remotes-dialog button')
  await waitText(page, '重命名远程配置')
  await input(page, 'input[placeholder="远程名称"]', 'integration')
  await click(page, '保存配置', '.remote-editor button')
  await select(page, '.git-remotes-dialog [data-remote="integration"]')
  assert.ok((await git(local, 'remote')).includes('integration'))
  await click(page, '删除配置', '.git-remotes-dialog button')
  await waitText(page, '服务器上的仓库与分支将保留')
  await click(page, '确认')
  await until('config removed', async () => !(await git(local, 'remote')).includes('integration'))
  assert.equal(await git(remote, 'for-each-ref', '--format=%(refname) %(objectname)'), remoteBefore)

  // Preserve every complex address verbatim on disk. Only the sanitized values reach the renderer.
  await git(local, 'config', '--local', '--add', 'remote.origin.url', 'https://fixture:masked-credential@example.invalid/project.git')
  await git(local, 'config', '--local', '--add', 'remote.origin.pushurl', alternate)
  const configPattern = '^remote\\.origin\\.(url|pushurl)' + '$'
  const configuredBefore = await git(local, 'config', '--local', '--get-regexp', configPattern)
  await click(page, '刷新', '.git-remotes-dialog button')
  await select(page, '.git-remotes-dialog [data-remote="origin"]')
  await select(page, '.git-remotes-dialog summary')
  await waitText(page, '地址中的凭据已遮盖')
  assert.equal(await page.evaluate('document.querySelector(".git-remotes-dialog").innerText.includes("masked-credential")'), false)
  assert.equal(await page.evaluate(`[...document.querySelectorAll('.git-remotes-dialog button')].find(button => button.innerText === '编辑地址').disabled`), true)
  assert.equal(await git(local, 'config', '--local', '--get-regexp', configPattern), configuredBefore)
  await capture(page, 'remote-multiple-urls')
  await click(page, '删除配置', '.git-remotes-dialog button')
  await waitText(page, '关联此远程的本地分支')
  await click(page, '取消')
  assert.equal(await git(local, 'config', '--local', '--get-regexp', configPattern), configuredBefore)
  await click(page, '删除配置', '.git-remotes-dialog button')
  await waitText(page, '关联此远程的本地分支')
  await click(page, '确认')
  await until('origin has been removed locally', async () => !(await git(local, 'remote')).includes('origin'))
  assert.equal(await git(remote, 'for-each-ref', '--format=%(refname) %(objectname)'), remoteBefore)
  await click(page, '关闭', '.git-remotes-dialog .git-task-actions button')
  await clickMenu(page, 'button[aria-label="同步"]', '获取远程信息')
  await waitText(page, '当前仓库还没有远程地址')
  await click(page, '关闭', '.git-task-actions button')
}

/** Runs the everyday file-to-remote cycle entirely through the redesigned desktop controls. */
async function verifyDaily(page, data) {
  const { local, remote, peer } = data
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1032, deviceScaleFactor: 1, mobile: false })
  await clickMenu(page, 'button[aria-label="Git 菜单"]', '版本历史')
  await until('all branches restored', async () => (await visibleCommits(page)).length === 5)
  // Dispatch the real shortcut in the release renderer and verify the change pane opened.
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 })
  await waitText(page, '未纳入版本管理')
  await writeFile(join(local, 'share.txt'), 'selected new file\n')
  await checkFile(page, '变更文件 notes.txt')
  await checkFile(page, '未纳入版本管理 share.txt')
  await until('open ordinary change comparison', () => page.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('.git-file')).find(el => el.textContent.includes('notes.txt'))
    if (!button) return false
    button.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  await until('editor shows actual change', () => page.evaluate('document.querySelector(".git-diff-host")?.innerText.includes("edited notes")'))
  await input(page, 'input[placeholder="提交说明"]', 'Publish the reviewed workspace changes')
  await until('submission choices enabled', () => page.evaluate(
    '[...document.querySelectorAll(".git-commit-actions button")].every(button => !button.disabled)'
  ))
  await capture(page, 'workbench-1920')
  await click(page, '提交', '.git-commit-actions button')
  await waitText(page, '候选内容编号')
  await click(page, '确认')
  await waitText(page, '已提交 ')
  const localTip = await git(local, 'rev-parse', 'HEAD')
  assert.deepEqual((await git(local, 'show', '--format=', '--name-only', 'HEAD')).split(/\r?\n/), ['notes.txt', 'share.txt'])
  assert.equal(await git(local, 'ls-files', '--others', '--exclude-standard'), 'scratch.txt')
  await clickMenu(page, 'button[aria-label="同步"]', '推送提交')
  await click(page, '推送提交', '.git-task-actions button')
  await click(page, '确认')
  await waitText(page, '推送成功')
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/main'), localTip)
  await click(page, '关闭', '.git-task-actions button')

  await git(peer, 'config', 'user.name', 'Git UX Peer')
  await git(peer, 'config', 'user.email', 'git-ux-peer@example.invalid')
  await git(peer, 'config', 'commit.gpgsign', 'false')
  await git(peer, 'pull', '-q', '--ff-only')
  await writeFile(join(peer, 'reply.txt'), 'change from the second clone\n')
  await git(peer, 'add', 'reply.txt')
  await git(peer, 'commit', '-qm', 'Reply from second clone')
  await git(peer, 'push', '-q')
  await clickMenu(page, 'button[aria-label="同步"]', '获取远程信息')
  await click(page, '获取远程信息', '.git-task-actions button')
  const peerTip = await git(peer, 'rev-parse', 'HEAD')
  await until('fetch updated only the remote tracking reference', async () => await git(local, 'rev-parse', 'origin/main') === peerTip)
  assert.equal(await git(local, 'rev-parse', 'HEAD'), localTip)
  await click(page, '关闭', '.git-task-actions button')
  await clickMenu(page, 'button[aria-label="同步"]', '拉取更新')
  await waitText(page, '先处理未保存或未提交的改动')
  // This scratch file belongs to the fixture. Removing it makes the worktree clean for pull.
  await unlink(join(local, 'scratch.txt'))
  await click(page, '拉取更新', '.git-task-actions button')
  await click(page, '确认')
  await until('pulled the second clone commit', async () => await git(local, 'rev-parse', 'HEAD') === peerTip)
  await click(page, '关闭', '.git-task-actions button')
  await select(page, 'button[aria-label="选择分支"]')
  await input(page, 'input[placeholder="搜索本地或远程分支"]', 'feature/editor')
  await click(page, 'feature/editor', '.branch-picker .n-tree-node-content__text')
  await clickMenu(page, '.branch-picker button[aria-label="所选分支操作"]', '查看分支历史')
  await until('browsed feature history', async () => (await visibleCommits(page)).length === 2)
  assert.equal(await git(local, 'branch', '--show-current'), 'main')
  await verifyRemotes(page, data)
  await writeFile(join(output, 'daily-cli.txt'), [
    'Submitted paths: notes.txt, share.txt', 'Unselected scratch.txt remained untracked before pull.',
    'Pushed local tip: ' + localTip, 'Fetched and pulled second-clone tip: ' + peerTip,
    'Branch after browsing: ' + await git(local, 'branch', '--show-current'),
  ].join('\n') + '\n')
}

/** Records the unmodified release controls for comparison with the redesigned workbench. */
async function baseline(page) {
  await select(page, 'button[aria-label="筛选"]')
  await capture(page, 'history-filters')
  await select(page, 'button[aria-label="分支与同步"]')
  await until('old branch menu', () => page.evaluate('document.body.innerText.includes("高级 Git")'))
  await capture(page, 'old-branch-menu')
  await click(page, '管理远程仓库', '.n-dropdown-option-body__label')
  await until('mixed remote window', () => page.evaluate('!!document.querySelector(".n-modal")'))
  await capture(page, 'old-remote-window')
}

/** Verifies color-only status rows in both themes and checks the independent staging layers. */
async function verifyFileStatus(page) {
  await select(page, 'button[aria-label="Git 变更"]')
  await until('Git file rows visible', () => page.evaluate('!!document.querySelector(".git-panel .git-file[data-status]")'))
  const readRows = () => page.evaluate(`[...document.querySelectorAll('.git-panel .git-file')].map(button => {
    const name = button.querySelector('.git-file-path > span')
    const label = button.getAttribute('aria-label')
    const color = getComputedStyle(name).color.match(/\\d+/g).slice(0, 3).map(Number)
    const buttonBounds = button.getBoundingClientRect()
    const textBounds = name.parentElement.getBoundingClientRect()
    return {
      path: button.title, status: button.dataset.status, label,
      color, hasColumn: !!button.querySelector('.git-kind'),
      basename: name.textContent,
      fitsVertically: textBounds.top >= buttonBounds.top && textBounds.bottom <= buttonBounds.bottom,
      lineRatios: [...name.parentElement.children].map(line => {
        const style = getComputedStyle(line)
        return parseFloat(style.lineHeight) / parseFloat(style.fontSize)
      }),
    }
  })`)
  const expected = [
    ['src/editor.txt', 'M', '修改'], ['src/new-file.txt', 'A', '新增，已暂存'],
    ['scratch.txt', 'A', '新增'], ['notes.txt', 'D', '删除，已暂存'],
  ]
  const palettes = [['暖色', '#f9f4ea', 'warm'], ['浅色', '#f5f8f7', 'light'], ['深色', '#1b2935', 'dark']]
  for (const [theme, panelColor, palette] of palettes) {
    await select(page, 'button[aria-label="顶栏设置"]')
    await click(page, theme, '.theme-card')
    await click(page, '保存设置', '.appearance-footer button')
    await until(theme + ' Git panel palette', () => page.evaluate(`!document.querySelector('.appearance-dialog')
      && getComputedStyle(document.querySelector('.workbench')).getPropertyValue('--panel').trim() === '${panelColor}'`))
    const rows = await readRows()
    assert.ok(rows.every(row => !row.hasColumn))
    for (const [path, status, label] of expected) {
      const row = rows.find(item => item.path === path && item.status === status)
      assert.ok(row?.label.endsWith(label), theme + ': ' + path + ' ' + JSON.stringify(rows))
      const [red, green, blue] = row.color
      const matches = status === 'M' ? blue > red + 45 && blue > green + 25
        : status === 'A' ? red > blue + 45 && red > green + 45
          : Math.max(red, green, blue) - Math.min(red, green, blue) < 25
      assert.ok(matches, theme + ': ' + path + ' ' + row.color.join(', '))
    }
    await capture(page, 'file-status-' + palette)
    // Verify the literal basename and space for descenders in both clipped text lines.
    for (const path of ['sql/cert_base_init.sql', 'sql/migrations/20261208_menu_labels.sql']) {
      const row = rows.find(item => item.path === path)
      assert.equal(row?.basename, path.split('/').at(-1))
      assert.equal(row.lineRatios.length, 2)
      assert.ok(row.lineRatios.every(ratio => ratio >= 1.25), theme + ': ' + path + ' ' + row.lineRatios.join(', '))
      assert.ok(row.fitsVertically, theme + ': both lines should fit in ' + path)
    }
  }

  await clickMenu(page, 'button[aria-label="更多变更操作"]', '显示暂存区')
  const split = (await readRows()).filter(row => row.path === 'notes.txt')
  assert.deepEqual(split.map(row => row.status).sort(), ['D', 'M'])
  console.log(JSON.stringify({ themes: palettes.map(([, , palette]) => palette), paths: expected.map(([path]) => path), split: split.map(row => row.status) }))
}

/** Adds a real five-parent merge with a preceding linear row on a nested current branch. */
async function addWideHistory(data) {
  const { local } = data
  const tip = await git(local, 'rev-parse', 'HEAD')
  const current = 'work/nested/current'
  await git(local, 'switch', '-c', current)
  await writeFile(join(local, 'main-lane.txt'), 'current branch\n')
  await git(local, 'add', '--', 'main-lane.txt')
  await gitAt(local, '2026-12-06T08:00:00+08:00', 'commit', '-qm', 'Current branch before merge')
  const parents = []
  for (let index = 1; index <= 4; index++) {
    const name = 'layout/lane-' + index
    await git(local, 'switch', '-c', name, tip)
    await writeFile(join(local, 'lane-' + index + '.txt'), 'independent branch\n')
    await git(local, 'add', '--', 'lane-' + index + '.txt')
    await gitAt(local, '2026-12-06T09:0' + index + ':00+08:00', 'commit', '-qm', 'Independent lane ' + index)
    parents.push(name)
  }
  await git(local, 'switch', current)
  await gitAt(local, '2026-12-06T10:00:00+08:00', 'merge', '-q', '--no-ff', '-m', 'Merge four side branches', ...parents)
  const merge = await git(local, 'rev-parse', 'HEAD')
  assert.equal((await git(local, 'show', '-s', '--format=%P', merge)).split(' ').length, 5)
  await writeFile(join(local, 'main-lane.txt'), 'after the wide merge\n')
  await gitAt(local, '2026-12-06T11:00:00+08:00', 'commit', '-qm', 'Linear newest row', '--', 'main-lane.txt')
  const head = await git(local, 'rev-parse', 'HEAD')
  const longRef = 'layout/01-' + 'long-reference-name-'.repeat(6) + 'fixture'
  await git(local, 'branch', longRef, head)
  await git(local, 'branch', 'layout/02-second-reference-for-the-same-commit', head)
  return { current, merge, head, longRef }
}

/** Checks the live reference marker and the measured subject spacing without changing Git from the UI. */
async function verifyCompactHistory(page, data, expected) {
  const current = await until('nested current branch is visible', () => page.evaluate(`(() => {
    const tree = document.querySelector('.history-refs')
    const item = tree.querySelector('[aria-current="true"]')
    if (!item) return false
    const name = item.querySelector('.file-name')
    const ordinary = tree.querySelector('[aria-label="main · refs/heads/main"] .file-name')
    return {
      name: name.textContent, label: item.getAttribute('aria-label'),
      rowHeight: item.closest('.n-tree-node-wrapper').getBoundingClientRect().height,
      icon: item.querySelector('.history-ref-icon')?.getAttribute('class'),
      color: getComputedStyle(name).color, ordinaryColor: getComputedStyle(ordinary).color,
      hasDuplicate: !!tree.querySelector('[aria-label$=" · HEAD"]'),
    }
  })()`))
  assert.equal(current.hasDuplicate, false)
  assert.equal(current.name, 'current')
  assert.ok(current.label.endsWith('refs/heads/' + expected.current))
  assert.ok(current.icon.includes('circle-check'))
  assert.notEqual(current.color, current.ordinaryColor)
  assert.ok(current.rowHeight <= 22, 'branch row height: ' + current.rowHeight)

  const layout = await page.evaluate(`[...document.querySelectorAll('.history-row')].map(row => {
    const time = row.querySelector('time').getBoundingClientRect()
    const subject = row.querySelector('.history-subject').getBoundingClientRect()
    return { oid: row.dataset.commit, gap: subject.left - time.right, hash: row.querySelector('.history-hash').getBoundingClientRect().left }
  })`)
  // The measured grid keeps three 17 px lanes by default and expands to five for this real merge.
  assert.equal(layout.find(row => row.oid === expected.head)?.gap, 51)
  assert.equal(layout.find(row => row.oid === expected.merge)?.gap, 85)
  assert.ok(layout.every(row => row.gap >= 51 && row.hash === layout[0].hash))
  const branchBadge = await page.evaluate(`(() => {
    const badge = document.querySelector('.history-row[data-commit="${expected.head}"] .history-ref')
    const title = badge.querySelector('.file-name')
    const count = badge.querySelector('.history-ref-count')
    return { shortened: title.scrollWidth > title.clientWidth, label: badge.title, number: count.textContent,
      countVisible: count.getBoundingClientRect().right <= badge.getBoundingClientRect().right }
  })()`)
  assert.ok(branchBadge.shortened, 'the long branch name is ellipsized')
  assert.ok(branchBadge.label.includes('refs/heads/' + expected.longRef))
  assert.equal(branchBadge.number, '3')
  assert.equal(branchBadge.countVisible, true)
  await capture(page, 'three-and-five-lanes')

  // Change the fixture profile to dark and validate visible graph pixels at 150% device scale.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1.5, mobile: false })
  await select(page, 'button[aria-label="工作台设置"]')
  await click(page, '深色', '.theme-card')
  await click(page, '保存设置', '.appearance-footer button')
  await until('dark high-DPI history graph', () => page.evaluate(`(() => {
    if (document.querySelector('.appearance-dialog')) return false
    const canvas = document.querySelector('.history-canvas')
    const accent = getComputedStyle(canvas).getPropertyValue('--accent').trim()
    const width = canvas.getBoundingClientRect().width
    return accent === '#6edcc5' && canvas.width === Math.round(width * 1.5)
      && canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value, index) => index % 4 === 3 && value)
  })()`))
  await capture(page, 'three-and-five-lanes-dark')

  await input(page, 'input[placeholder="搜索分支或标签"]', 'feature/editor')
  await pointAtReference(page, '.history-refs [data-history-ref="refs/heads/feature/editor"]', 2)
  await until('search can still filter by branch', async () => (await visibleCommits(page)).length === 2)
  assert.equal(await git(data.local, 'branch', '--show-current'), expected.current)
  await select(page, 'button[aria-label="定位当前分支"]')
  const currentRef = '.history-refs [aria-current="true"]'
  await until('current branch is selected without filtering', () => page.evaluate(`document.querySelector(${JSON.stringify(currentRef)})?.classList.contains('n-tree-node--selected')
    && document.querySelector('.history-active-ref')?.innerText.includes('feature/editor')`))
  await pointAtReference(page, currentRef, 2)
  await until('current branch can still scope the log', async () => (await visibleCommits(page)).includes(expected.head))
  await verifyQuietHover(page, currentRef + ' .file-name')
  await git(data.local, 'switch', '--detach', 'HEAD')
  await select(page, 'button[aria-label="定位当前提交"]')
  const head = '.history-refs [data-history-ref="HEAD"]'
  // Move keyboard focus to the HEAD leaf and activate it using the tree's Enter path.
  await pointAtReference(page, head, 1)
  await page.evaluate('document.querySelector(".history-refs .n-tree").focus()')
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await until('detached HEAD can still scope the log', () => page.evaluate(`document.querySelector('.history-active-ref')?.innerText.includes('当前 HEAD')`))
  console.log(JSON.stringify({ compactRowHeight: current.rowHeight, graphWidths: [51, 85], currentBranch: expected.current, detachedHead: true }))
}

/** Checks live ref counts when a new current branch appears before its folder is in the displayed tree. */
async function verifyRefCountRefresh(page, data) {
  const filter = 'input[placeholder="搜索分支或标签"]'
  await select(page, 'button[aria-label="Git 历史"]')
  await until('native history appears', () => page.evaluate('!!document.querySelector(".history-row")'))
  await input(page, filter, 'main')
  await until('tree filtered to main', () => page.evaluate('!!document.querySelector(\'.history-refs [aria-label="main · refs/heads/main"]\')'))

  // The real checkout update adds a single ancestor while its node is excluded by the active search.
  await git(data.local, 'switch', '-c', 'startup/current')
  await until('new checkout reaches the renderer', () => page.evaluate(
    'document.querySelector(".toolbar-branch .file-name")?.textContent === "startup/current"',
  ))
  await input(page, filter, '')
  await select(page, 'button[aria-label="定位当前分支"]')
  const refs = (await git(data.local, 'for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags')).split(/\r?\n/)
  const expected = ['heads', 'remotes', 'tags'].map(kind => refs.filter(ref => ref.startsWith('refs/' + kind + '/')).length)
  const labels = ['本地分支', '远程分支', '标签'].map((label, index) => label + ' (' + expected[index] + ')')
  await until('all three live ref counts and the nested checkout are visible', () => page.evaluate(`(() => {
    const tree = document.querySelector('.history-refs')
    const values = [...tree.querySelectorAll('.n-tree-node-content__text')].map(node => node.textContent)
    const checked = tree.querySelector('[aria-current="true"]')
    return ${JSON.stringify(labels)}.every(label => values.includes(label))
      && checked?.getAttribute('aria-label').endsWith('refs/heads/startup/current')
  })()`))
  await capture(page, 'real-ref-counts')
  console.log(JSON.stringify({ local: expected[0], remote: expected[1], tags: expected[2], branch: 'startup/current' }))
}

/** Starts and closes only the temporary desktop session and records phase-specific evidence. */
async function main() {
  await mkdir(output, { recursive: true })
  const data = await fixture()
  if (phase === 'file-status') {
    // The same path has a staged modification and an unstaged deletion.
    await git(data.local, 'add', '--', 'notes.txt')
    await unlink(join(data.local, 'notes.txt'))
    await writeFile(join(data.local, 'src', 'editor.txt'), 'modified source\n')
    await writeFile(join(data.local, 'src', 'new-file.txt'), 'new source\n')
    await git(data.local, 'add', '--', 'src/new-file.txt')
    await writeFile(join(data.local, 'sql', 'cert_base_init.sql'), '-- Updated schema fixture\n')
    await writeFile(join(data.local, 'sql', 'migrations', '20261208_menu_labels.sql'), '-- New migration fixture\n')
  }
  const wideHistory = phase === 'compact-history' ? await addWideHistory(data) : undefined
  const round = await launch(data.local, 'git-ux-' + phase, { profile: data.profile })
  const { page } = round
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
  if (phase === 'file-status') {
    await verifyFileStatus(page)
    await close(round)
    return
  }
  if (phase === 'toolbar-git') {
    await verifyGitToolbarLayout(page)
    // Save the fixture changes after capturing them so checkout can proceed on a clean tree.
    await git(data.local, 'add', '--', 'notes.txt', 'scratch.txt')
    await git(data.local, 'commit', '-qm', 'Toolbar fixture changes')
    await until('clean fixture snapshot', () => page.evaluate('document.querySelector(".toolbar-sync")?.innerText.includes("↑1")'))
    await select(page, 'button[aria-label="同步"]')
    await waitText(page, '查看待同步提交')
    await capture(page, 'sync-menu')
    await select(page, 'button[aria-label="同步"]')
    await select(page, 'button[aria-label="Git 菜单"]')
    await waitText(page, '临时保存修改与记录')
    await capture(page, 'git-menu')
    await click(page, '版本历史', '.n-dropdown-option-body__label')
    await until('history opens from the Git menu', () => page.evaluate('!!document.querySelector(".git-history")?.getClientRects().length'))
    await switchBranch(page, 'feature/editor', 'feature/editor')
    await until('relocated picker switches Git branch', async () => await git(data.local, 'branch', '--show-current') === 'feature/editor')
    await close(round)
    console.log(JSON.stringify({ phase, output, widths: [1660, 680], compactZoom: 1.5, fieldsAligned: true, branchSwitched: true }))
    return
  }
  if (phase === 'ref-count-refresh') {
    await verifyRefCountRefresh(page, data)
    await close(round)
    return
  }
  await click(page, 'notes.txt', '.n-tree-node-content__text')
  await historyBaseline(page, data)
  if (wideHistory) {
    await verifyCompactHistory(page, data, wideHistory)
    await close(round)
    return
  }
  if (phase === 'hover') await verifyGitHoverSurfaces(page)
  if (phase === 'g0') await baseline(page)
  else if (fullDiffFixture) await verifyUnfoldedDiff(page, data)
  else if (phase === 'code-map') await verifyCodeMap(page, data)
  else if (phase === 'line-commit') await verifyLineCommit(page, data)
  else await verifyHistory(page, data)
  if (phase === 'g2') {
    try { await verifyCommit(page, data) }
    catch (error) {
      await capture(page, 'commit-failure')
      console.error(await page.evaluate('document.body.innerText.slice(0, 2200)'))
      throw error
    }
  }
  if (['g3', 'g4'].includes(phase)) {
    try { await verifySync(page, data) }
    catch (error) {
      await capture(page, 'sync-failure')
      console.error(await page.evaluate('document.body.innerText.slice(0, 2200)'))
      throw error
    }
  }
  if (phase === 'g4') {
    try { await verifyRemotes(page, data) }
    catch (error) {
      await capture(page, 'remote-failure')
      console.error(await page.evaluate('document.body.innerText.slice(-2300)'))
      throw error
    }
  }
  if (phase === 'g5') await verifyDaily(page, data)
  await close(round)
  if (phase === 'g5') {
    const restored = await launch(data.local, 'git-ux-layout-restore', { profile: data.profile })
    await until('history dock and expanded filters restore', () => restored.page.evaluate(
      '!!document.querySelector(".git-history")?.getClientRects().length && !!document.querySelector(".history-filters input[placeholder=作者]")',
    ))
    await close(restored)
  }
  console.log(JSON.stringify({ phase, output, merge: data.merge, worktree: data.local }))
}

try { await main() } finally { await cleanup() }
