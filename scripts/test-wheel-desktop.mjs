// Drive real mouse-wheel input in the Windows release and measure the rendered scroll frames.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cleanup, click, close, launch, native, pause, until } from './desktop-harness.mjs'

const exec = promisify(execFile)
const baseline = process.argv.includes('--baseline')
const artifacts = process.env.BAMBOOLEAF_SCROLL_ARTIFACTS
const delta = 120

/** Runs Git in the temporary worktree and returns its output. */
async function git(worktree, ...args) {
  const { stdout } = await exec('git.exe', args, { cwd: worktree, windowsHide: true, timeout: 30000 })
  return stdout.trim()
}

/** Sends generated records to the named Git command and waits for it to consume them. */
function gitInput(worktree, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('git.exe', args, { cwd: worktree, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let errorText = ''
    child.stderr.on('data', data => { errorText += data })
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(Error(errorText)))
    child.stdin.end(input)
  })
}

/** Creates 460 real files, 192 commits and 100 real branch refs in an isolated fixture. */
async function fixture() {
  const worktree = await mkdtemp(join(tmpdir(), 'bambooleaf-wheel-repo-'))
  const profile = await mkdtemp(join(tmpdir(), 'bambooleaf-wheel-settings-'))
  await git(worktree, 'init', '-q', '-b', 'main', '--template=')
  // A real wide, tall file also provides a working-tree Diff with changes throughout its length.
  const lines = Array.from({ length: 280 }, (_, i) => 'Line ' + i + ' ' + '0123456789'.repeat(36))
  const original = lines.join('\n') + '\n'
  const files = Array.from({ length: 460 }, (_, i) => 'M 100644 :' + (i === 0 ? 2 : 1) + ' file-' + String(i).padStart(3, '0') + '.txt\n').join('')
  const records = ['blob\nmark :1\ndata 12\nscroll test\n', 'blob\nmark :2\ndata ' + original.length + '\n' + original + '\n']
  for (let i = 1; i <= 192; i++) {
    const title = 'Scroll commit ' + i
    records.push('commit refs/heads/main\ncommitter Scroll Test <scroll@example.invalid> '
      + (1_700_010_000 + i) + ' +0000\ndata ' + title.length + '\n' + title + '\n' + (i === 1 ? files : '') + '\n')
  }
  await gitInput(worktree, ['fast-import', '--quiet'], records.join('') + 'done\n')
  await git(worktree, 'reset', '--hard', 'HEAD')
  const tip = await git(worktree, 'rev-parse', 'HEAD')
  const root = await git(worktree, 'rev-list', '--max-parents=0', 'HEAD')
  const refs = Array.from({ length: 100 }, (_, i) => 'create refs/heads/wheel-' + String(i).padStart(3, '0') + ' ' + tip + '\n')
  await gitInput(worktree, ['update-ref', '--stdin'], refs.join(''))
  // Real modifications make the Git change list independently scrollable.
  await Promise.all(Array.from({ length: 100 }, (_, i) => {
    const modified = i === 0 ? lines.map((line, index) => index % 5 === 0 ? 'Edited ' + line : line).join('\n') + '\n' : 'changed\n'
    return writeFile(join(worktree, 'file-' + String(i).padStart(3, '0') + '.txt'), modified)
  }))
  return { worktree, profile, root }
}

/** Opens a visible tool using its accessibility label. */
async function open(page, label) {
  await until(label, () => page.evaluate(`(() => {
    const button = document.querySelector('button[aria-label=' + ${JSON.stringify(JSON.stringify(label))} + ']')
    if (!button || !button.getClientRects().length) return false
    button.click()
    return true
  })()`))
}

/** Positions the chosen axis of a real viewport and returns its hit-tested pointer point. */
async function position(page, selector, start, axis = 'scrollTop') {
  const [extent, viewport] = axis === 'scrollTop' ? ['scrollHeight', 'clientHeight'] : ['scrollWidth', 'clientWidth']
  const point = await until(selector, () => page.evaluate(`(() => {
    const list = document.querySelector(${JSON.stringify(selector)})
    if (!list || !list.clientHeight || list.${extent} - list.${viewport} < ${start + 305}) return false
    const rect = list.getBoundingClientRect()
    // A horizontal Diff column can be taller than the visible vertical viewport.
    let { left, top, right, bottom } = rect
    for (let parent = list.parentElement; parent; parent = parent.parentElement) {
      const bounds = parent.getBoundingClientRect()
      const style = getComputedStyle(parent)
      if (style.overflowX !== 'visible') { left = Math.max(left, bounds.left); right = Math.min(right, bounds.right) }
      if (style.overflowY !== 'visible') { top = Math.max(top, bounds.top); bottom = Math.min(bottom, bounds.bottom) }
    }
    const x = Math.round((left + right) / 2)
    const y = Math.round(top + (bottom - top) * 0.65)
    if (!list.contains(document.elementFromPoint(x, y))) return false
    list.${axis} = ${start}
    return { x, y }
  })()`))
  await pause(75)
  return point
}

/** Records one viewport axis at browser frames. Returns whether the test probe was installed. */
function record(page, selector, axis = 'scrollTop') {
  return page.evaluate(`(() => {
    const list = document.querySelector(${JSON.stringify(selector)})
    const trial = { start: list.${axis}, wheels: [], frames: [] }
    const since = performance.now()
    window.wheelTrial = trial
    const input = event => {
      if (list.contains(event.target)) trial.wheels.push({ time: performance.now(), pos: list.${axis}, dx: event.deltaX, dy: event.deltaY, trusted: event.isTrusted })
    }
    window.addEventListener('wheel', input, { capture: true, passive: true })
    function frame(time) {
      trial.frames.push({ time: performance.now(), pos: list.${axis} })
      // Keep the trace alive across slow input dispatch during release startup.
      const lastInput = trial.wheels.at(-1)?.time
      if (lastInput ? time - lastInput < 320 : time - since < 2500) requestAnimationFrame(frame)
      else window.removeEventListener('wheel', input, true)
    }
    requestAnimationFrame(frame)
    return true
  })()`)
}

/** Sends trusted vertical, horizontal or Shift-wheel input and returns the WebView's response. */
function wheel(page, point, amount, input = 'vertical') {
  return page.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel', ...point, deltaX: input === 'horizontal' ? amount : 0,
    deltaY: input === 'horizontal' ? 0 : amount, modifiers: input === 'shift' ? 8 : 0,
  })
}

/** Exercises the specified viewport and axis, returning timing, first step and final distance. */
async function measure(page, selector, mode, { axis = 'scrollTop', input = 'vertical', start = 210 } = {}) {
  const point = await position(page, selector, start, axis)
  await record(page, selector, axis)
  await wheel(page, point, delta, input)
  if (mode === 'repeat') {
    for (let i = 0; i < 3; i++) {
      await pause(12)
      await wheel(page, point, delta / 2, input)
    }
  } else if (mode === 'reverse') {
    await page.evaluate(`new Promise((resolve, reject) => {
      const deadline = performance.now() + 180
      function moved() {
        const trial = window.wheelTrial
        if (trial.frames.some(frame => frame.pos > trial.start)) resolve(true)
        else if (performance.now() > deadline) reject(Error('first wheel did not move'))
        else requestAnimationFrame(moved)
      }
      moved()
    })`)
    await wheel(page, point, -delta, input)
  }
  const trial = await page.evaluate('new Promise(resolve => setTimeout(() => resolve(window.wheelTrial), 520))')
  assert.ok(trial.wheels.length && trial.wheels.every(event => event.trusted), selector + ' trusted input')
  const begin = trial.wheels[0].time
  const latest = trial.wheels.at(-1)
  const frames = trial.frames.filter(frame => frame.time >= begin)
  const first = frames.find(frame => frame.pos !== trial.start)
  assert.ok(first, selector + ' moved')
  const final = frames.at(-1).pos
  const stops = frames.filter((frame, index) => index === 0 || frame.pos !== frames[index - 1].pos)
  const settling = frames.find(frame => frame.time >= latest.time && Math.abs(frame.pos - final) <= 2)
  const result = {
    firstMs: Math.round(Math.max(0, first.time - begin)),
    settledMs: Math.round((settling?.time ?? frames.at(-1).time) - latest.time),
    positions: new Set(frames.map(frame => frame.pos)).size,
    firstStep: Math.abs(first.pos - trial.start),
    atInput: trial.wheels[0].pos - trial.start,
    distance: final - trial.start,
  }
  if (!baseline) {
    assert.ok(result.atInput > 0 && result.atInput < delta, selector + ' moves during input before the next render')
    assert.ok(result.firstMs <= 65, selector + ' first frame ' + JSON.stringify(result))
    assert.ok(result.settledMs <= 175, selector + ' settling ' + JSON.stringify(result))
    if (mode === 'reverse') {
      const firstReverse = stops.find(frame => frame.time >= latest.time && frame.pos < latest.pos)
      assert.ok(firstReverse && firstReverse.time - latest.time <= 65, selector + ' reverse response')
      assert.ok(final >= latest.pos - delta - 1 && final <= latest.pos - delta + 25,
        selector + ' abandoned the old destination ' + JSON.stringify({ final, latest: latest.pos, positions: stops.map(frame => frame.pos) }))
    } else {
      const expected = mode === 'repeat' ? 300 : delta
      assert.equal(result.distance, expected, selector + ' complete movement ' + JSON.stringify({ result, wheels: trial.wheels, positions: stops.map(frame => frame.pos) }))
      assert.ok(result.positions >= 4 && result.firstStep < delta, selector + ' visible intermediate frames ' + JSON.stringify(result))
    }
  }
  return result
}

/** Saves the current release renderer if an artifact directory was requested. */
async function screenshot(page, name) {
  if (!artifacts) return
  const image = await page.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(artifacts, name + '.png'), Buffer.from(image.data, 'base64'))
}

/** Returns a visible hit point for the chosen DOM control without triggering it. */
async function center(page, selector) {
  return until(selector, () => page.evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!element?.getClientRects().length) return false
    const r = element.getBoundingClientRect()
    const x = r.left + r.width / 2
    const y = r.top + r.height / 2
    return element.contains(document.elementFromPoint(x, y)) && { x, y }
  })()`))
}

/** Emits a trusted WebView mouse event and returns the protocol acknowledgement. */
function mouse(page, type, point, button = 'none', buttons = 0) {
  return page.send('Input.dispatchMouseEvent', { type, ...point, button, buttons, clickCount: button === 'none' ? 0 : 1 })
}

/** Checks full-width docking, drag isolation and disappearance when closed. Returns measured geometry. */
async function dockLayout(page) {
  const layout = () => page.evaluate(`(() => {
    const rect = selector => document.querySelector(selector)?.getBoundingClientRect()
    const dock = rect('.history-dock')
    const split = rect('.workbench-split')
    const tree = rect('.project-tree')
    return {
      height: dock?.height ?? 0, editorHeight: rect('.document').height, dockLeft: dock?.left,
      dockRight: dock?.right, splitLeft: split.left, splitRight: split.right,
      historyLine: rect('.history-resizer')?.height, sidebarLine: rect('.workbench-split > .n-split__resize-trigger-wrapper').width,
      treeGap: rect('.n-split-pane-1').right - tree.right,
      selection: window.getSelection().toString(), renderedSelections: document.querySelectorAll('.cm-selectionBackground').length,
    }
  })()`)
  await open(page, 'Git 历史')
  const grip = await center(page, '.history-resizer')
  const before = await layout()
  assert.equal(before.dockLeft, before.splitLeft, 'history starts under the sidebar by default')
  assert.equal(before.dockRight, before.splitRight, 'history extends to the editor edge')
  assert.equal(before.historyLine, 1, 'one-pixel history divider')
  assert.equal(before.sidebarLine, 1, 'one-pixel sidebar divider')
  assert.ok(Math.abs(before.treeGap) < 1, 'project tree extends to the divider: ' + before.treeGap)
  await mouse(page, 'mouseMoved', grip)
  await mouse(page, 'mousePressed', grip, 'left', 1)
  for (let dy = 10; dy <= 90; dy += 10) await mouse(page, 'mouseMoved', { x: grip.x, y: grip.y + dy }, 'left', 1)
  await mouse(page, 'mouseReleased', { x: grip.x, y: grip.y + 90 }, 'left')
  const after = await until('dock shrink', async () => {
    const current = await layout()
    return current.height <= before.height - 80 && current
  })
  assert.equal(after.selection, before.selection, 'resizing never selects editor text')
  assert.equal(after.renderedSelections, before.renderedSelections, 'no CodeMirror text selection was painted')
  const treePoint = await center(page, '.project-tree .v-vl')
  await mouse(page, 'mouseMoved', treePoint)
  const scrollbarGap = await until('visible tree scrollbar placement', () => page.evaluate(`(() => {
    const rail = document.querySelector('.project-tree .n-scrollbar-rail--vertical')
    if (!rail?.getClientRects().length) return false
    const divider = document.querySelector('.workbench-split > .n-split__resize-trigger-wrapper')
    return { px: divider.getBoundingClientRect().left - rail.getBoundingClientRect().right }
  })()`))
  assert.ok(Math.abs(scrollbarGap.px) < 1, 'tree scrollbar touches the divider: ' + scrollbarGap.px)
  await screenshot(page, 'history-docked')
  const thumb = await center(page, '.project-tree .n-scrollbar-rail--vertical > .n-scrollbar-rail__scrollbar')
  const treeOffset = () => page.evaluate('document.querySelector(".project-tree .v-vl").scrollTop')
  const thumbBefore = await treeOffset()
  await mouse(page, 'mouseMoved', thumb)
  await mouse(page, 'mousePressed', thumb, 'left', 1)
  await mouse(page, 'mouseMoved', { x: thumb.x, y: thumb.y + 25 }, 'left', 1)
  assert.ok(await treeOffset() > thumbBefore, 'scrollbar thumb moves the tree while held')
  await mouse(page, 'mouseReleased', { x: thumb.x, y: thumb.y + 25 }, 'left')
  await open(page, '关闭历史')
  const closed = await until('history row fully gone', async () => {
    const current = await layout()
    return current.height === 0 && current.editorHeight >= after.editorHeight + after.height - 1 && current
  })
  assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-label")'), 'Git 历史')
  await screenshot(page, 'history-closed')
  return { dockHeight: before.height, afterDrag: after.height, closed: closed.height, scrollbarGap: scrollbarGap.px }
}

/** Opens a real file tab's context menu using the right mouse button. */
async function fileMenu(page, name) {
  const selector = '.editor-tab:has(> button[aria-label="关闭 ' + name + '"])'
  await until('tab exists in the horizontal strip', () => page.evaluate(`(() => {
    const tab = document.querySelector(${JSON.stringify(selector)})
    if (!tab) return false
    const strip = tab.parentElement
    strip.scrollLeft += tab.getBoundingClientRect().left - strip.getBoundingClientRect().left
    return true
  })()`))
  const target = await center(page, selector + ' .file-name')
  await mouse(page, 'mouseMoved', target)
  await mouse(page, 'mousePressed', target, 'right', 2)
  await mouse(page, 'mouseReleased', target, 'right')
  await until('file tab menu', () => page.evaluate('document.querySelector(".n-dropdown-menu")?.innerText.includes("关闭其他标签页")'))
}

/** Drives editor, search, tab, Diff and dock paths with actual worktree data. Adds results to the report. */
async function extended(page, result, worktree) {
  await open(page, '项目文件')
  await until('centered empty editor', () => page.evaluate('!!document.querySelector(".editor-empty-actions") && !document.querySelector(".central-tab-strip")'))
  await screenshot(page, 'editor-empty')
  await page.evaluate('document.querySelector(".editor-empty-actions button:first-child").click()')
  await until('quick file finder', () => page.evaluate('!!document.querySelector(".quick-search-dialog input:focus")'))
  await page.send('Input.insertText', { text: 'file-' })
  result.quickFinder = await measure(page, '.quick-results', 'repeat')
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await until('quick file finder closed', () => page.evaluate('!document.querySelector(".quick-search-dialog")'))
  await page.evaluate('document.querySelector(".editor-empty-actions button:last-child").click()')
  await until('project search panel', () => page.evaluate('!!document.querySelector(".search-panel input[placeholder=搜索项目]")?.getClientRects().length'))
  await page.evaluate('document.querySelector(".search-panel input[placeholder=搜索项目]").focus()')
  await page.send('Input.insertText', { text: 'scroll test' })
  await click(page, '搜索', '.search-query button')
  result.projectSearch = await measure(page, '.search-results', 'repeat')

  await open(page, '关闭历史')
  await open(page, '项目文件')
  await page.evaluate('document.querySelector(".project-tree .v-vl").scrollTop = 0')
  await click(page, 'file-000.txt', '.project-tree .n-tree-node-content__text')
  const editor = '.editor-pane .cm-scroller'
  result.editor = {
    single: await measure(page, editor, 'single'),
    repeat: await measure(page, editor, 'repeat'),
    reverse: await measure(page, editor, 'reverse'),
    horizontal: await measure(page, editor, 'repeat', { axis: 'scrollLeft', input: 'horizontal' }),
    shiftWheel: await measure(page, editor, 'single', { axis: 'scrollLeft', input: 'shift' }),
  }
  result.dock = await dockLayout(page)
  await page.evaluate('document.querySelector(".project-tree .v-vl").scrollTop = 0')
  for (let index = 1; index <= 19; index++) {
    const name = 'file-' + String(index).padStart(3, '0') + '.txt'
    await click(page, name, '.project-tree .n-tree-node-content__text')
    await until(name + ' opened', () => page.evaluate('document.querySelector(".editor-tab.active .file-name")?.textContent === ' + JSON.stringify(name)))
  }
  result.tabs = await measure(page, '.tab-bar', 'repeat', { axis: 'scrollLeft' })

  await open(page, 'Git 变更')
  await until('real working-tree diff', () => page.evaluate(`(() => {
    const row = document.querySelector('.git-file[title="file-000.txt"]')
    if (!row?.getClientRects().length) return false
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    return true
  })()`))
  result.diff = {
    vertical: await measure(page, '.git-diff-host .cm-mergeView', 'repeat'),
    horizontal: await measure(page, '.git-diff-host .cm-mergeViewEditor .cm-scroller', 'single', { axis: 'scrollLeft', input: 'horizontal' }),
  }
  await open(page, '关闭 Diff')
  await open(page, '项目文件')
  await click(page, 'file-000.txt', '.project-tree .n-tree-node-content__text')
  await until('CodeMirror document ready', () => page.evaluate(
    'document.querySelector(".editor-tab.active .file-name")?.textContent === "file-000.txt" && !!document.querySelector(".editor-pane .cm-content")',
  ))
  await page.evaluate('document.querySelector(".editor-pane .cm-content").focus()')
  await page.send('Input.insertText', { text: 'unsaved-marker ' })
  // An external edit keeps the tab dirty across the screenshot and close-menu interaction.
  await writeFile(join(worktree, 'file-000.txt'), 'External edit after the Diff test\n')
  await until('external file change', () => page.evaluate('document.querySelector(".document")?.innerText.includes("磁盘内容已修改")'))
  await until('dirty tab', () => page.evaluate('!!document.querySelector(".editor-tab.active .unsaved-dot")'))
  await fileMenu(page, 'file-001.txt')
  await pause(220)
  await screenshot(page, 'file-tab-menu')
  await click(page, '关闭左侧标签页', '.n-dropdown-option-body__label')
  await until('unsaved close prompt', () => page.evaluate('document.body.innerText.includes("并放弃其中 1 个文件的未保存修改")'))
  await click(page, '取消', '.n-dialog button')
  assert.equal(await page.evaluate('document.querySelectorAll(".tab-bar .editor-tab").length'), 20)
  assert.equal(await page.evaluate('!!document.querySelector(".editor-tab.active .unsaved-dot")'), true)
  await fileMenu(page, 'file-001.txt')
  await click(page, '在右侧分屏打开', '.n-dropdown-option-body__label')
  await until('target tab in right split', () => page.evaluate('document.querySelectorAll(".editors .cm-content").length === 2'))
  result.tabMenu = { inactiveTabTarget: true, dirtyCloseCancelled: true, splitOpened: true }
  result.splitEditor = await measure(page, '.editors .n-split-pane-1 .cm-scroller', 'single')
  // Resolve the intentionally created conflict so the fixture can exit normally.
  await click(page, 'file-000.txt', '.editor-tab .file-name')
  await click(page, '重载磁盘内容')
  await click(page, '确认', '.n-dialog button')
  await until('fixture editor reloaded', () => page.evaluate('!document.querySelector(".unsaved-dot")'))

  // A short viewport forces the theme controls to use their own settings scroller.
  await page.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 510, deviceScaleFactor: 1, mobile: false })
  await open(page, '工作台设置')
  result.settings = await measure(page, '.settings-fields', 'single', { start: 0 })
}

// Run the common list checks first, then the full workbench regression on the fixed release.
async function main() {
  const { worktree, profile, root } = await fixture()
  // The release fixture may be occluded by the user's foreground apps during automated frame sampling.
  const round = await launch(worktree, 'wheel', { profile, browserArgs: [
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ] })
  const { page } = round
  const result = {}
  if (!baseline) {
    if (artifacts) await mkdir(artifacts, { recursive: true })
    const frame = JSON.parse(await native('frame', ['-AppId', String(round.app.pid), '-ResizeSteps', '10',
      ...(artifacts ? ['-Screenshot', join(artifacts, 'resized-window.png')] : []),
    ]))
    assert.equal(frame.ResizeWidths.length, 20)
    assert.ok(Math.min(...frame.ResizeWidths) <= frame.InitialWidth - 100)
    assert.equal(frame.ResizeWidths.at(-1), frame.InitialWidth)
    assert.deepEqual([frame.Minimize, frame.Maximize, frame.Close, frame.TopBorder], [8, 9, 20, 12])
    result.nativeResize = { widths: frame.ResizeWidths, captionHitTests: [frame.Minimize, frame.Maximize, frame.Close] }
  }
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  for (const [list, selector, button] of [
    ['files', '.project-tree .v-vl', null],
    ['branches', '.branch-picker-tree .v-vl', '选择分支'],
    ['changes', '.git-groups', 'Git 变更'],
    ['historyRefs', '.history-refs', 'Git 历史'],
    ['commits', '.history-scroll', null],
  ]) {
    if (button) await open(page, button)
    result[list] = { single: await measure(page, selector, 'single'), repeat: await measure(page, selector, 'repeat') }
    if (!baseline) result[list].reverse = await measure(page, selector, 'reverse')
    if (list === 'branches') await open(page, button)
  }
  if (!baseline) {
    assert.equal(await page.evaluate(`(() => {
      const first = document.querySelector('.history-row').getBoundingClientRect().top
      const canvas = document.querySelector('.history-canvas').getBoundingClientRect().top
      return Math.abs(first - canvas) < 0.5
    })()`), true, 'history graph and commit rows share a scrolling surface')
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    const point = await position(page, '.history-scroll', 210)
    await record(page, '.history-scroll')
    await wheel(page, point, delta)
    const trial = await page.evaluate('new Promise(resolve => setTimeout(() => resolve(window.wheelTrial), 520))')
    assert.equal(trial.frames.find(frame => frame.pos !== trial.start)?.pos, trial.start + delta, 'reduced motion moves directly')
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  }
  // Jump to the real root commit, whose 460 paths fill the independently scrolling detail list.
  await page.evaluate('document.querySelector(".history-query input[placeholder=搜索提交]").focus()')
  await page.send('Input.insertText', { text: root })
  const details = '.history-detail-files'
  result.historyFiles = { single: await measure(page, details, 'single'), repeat: await measure(page, details, 'repeat') }
  if (!baseline) await extended(page, result, worktree)
  await close(round)
  const report = JSON.stringify(result, null, 2)
  if (artifacts) await writeFile(join(artifacts, 'measurements.json'), report + '\n')
  console.log(report)
}

try { await main() } finally { await cleanup() }
