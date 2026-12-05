// Drive real mouse-wheel input in the Windows release and measure the rendered scroll frames.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cleanup, close, launch, pause, until } from './desktop-harness.mjs'

const exec = promisify(execFile)
const baseline = process.argv.includes('--baseline')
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
  const files = Array.from({ length: 460 }, (_, i) => 'M 100644 :1 file-' + String(i).padStart(3, '0') + '.txt\n').join('')
  const records = ['blob\nmark :1\ndata 12\nscroll test\n']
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
  await Promise.all(Array.from({ length: 100 }, (_, i) =>
    writeFile(join(worktree, 'file-' + String(i).padStart(3, '0') + '.txt'), 'changed\n')))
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

/** Waits for a genuine scroll container, positions it and returns a hit-tested pointer location. */
async function position(page, selector, top) {
  const point = await until(selector, () => page.evaluate(`(() => {
    const list = document.querySelector(${JSON.stringify(selector)})
    if (!list || !list.clientHeight || list.scrollHeight - list.clientHeight < 540) return false
    const rect = list.getBoundingClientRect()
    const x = Math.round(rect.left + rect.width / 2)
    const y = Math.round(rect.top + rect.height * 0.65)
    if (!list.contains(document.elementFromPoint(x, y))) return false
    list.scrollTop = ${top}
    return { x, y }
  })()`))
  await pause(75)
  return point
}

/** Records scrollTop at browser frames after trusted wheel input, independent of app instrumentation. */
function record(page, selector) {
  return page.evaluate(`(() => {
    const list = document.querySelector(${JSON.stringify(selector)})
    const trial = { start: list.scrollTop, wheels: [], frames: [] }
    const since = performance.now()
    window.wheelTrial = trial
    const input = event => {
      if (list.contains(event.target)) trial.wheels.push({ time: performance.now(), pos: list.scrollTop, delta: event.deltaY, trusted: event.isTrusted })
    }
    window.addEventListener('wheel', input, { capture: true, passive: true })
    function frame(time) {
      trial.frames.push({ time: performance.now(), pos: list.scrollTop })
      if (time - since < 300) requestAnimationFrame(frame)
      else window.removeEventListener('wheel', input, true)
    }
    requestAnimationFrame(frame)
    return true
  })()`)
}

/** Sends one trusted WebView2 mouse-wheel event at the tested list position. */
function wheel(page, point, deltaY) {
  return page.send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...point, deltaX: 0, deltaY })
}

/** Summarizes visible positions and checks both immediate response and gradual motion. */
async function measure(page, selector, mode) {
  const point = await position(page, selector, 210)
  await record(page, selector)
  await wheel(page, point, delta)
  if (mode === 'repeat') {
    for (let i = 0; i < 3; i++) {
      await pause(12)
      await wheel(page, point, delta / 2)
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
    await wheel(page, point, -delta)
  }
  const trial = await page.evaluate('new Promise(resolve => setTimeout(() => resolve(window.wheelTrial), 320))')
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
    distance: final - trial.start,
  }
  if (!baseline) {
    assert.ok(result.firstMs <= 65, selector + ' first frame ' + JSON.stringify(result))
    assert.ok(result.settledMs <= 150, selector + ' settling ' + JSON.stringify(result))
    if (mode === 'reverse') {
      const firstReverse = stops.find(frame => frame.time >= latest.time && frame.pos < latest.pos)
      assert.ok(firstReverse && firstReverse.time - latest.time <= 65, selector + ' reverse response')
      assert.equal(final, latest.pos - delta, selector + ' abandoned the old destination')
    } else {
      const expected = mode === 'repeat' ? 300 : delta
      assert.equal(result.distance, expected, selector + ' complete movement')
      assert.ok(result.positions >= 4 && result.firstStep < delta, selector + ' visible intermediate frames ' + JSON.stringify(result))
    }
  }
  return result
}

/** Exercises the real project tree, branch chooser and both history list scrolling surfaces. */
async function main() {
  const { worktree, profile, root } = await fixture()
  const round = await launch(worktree, 'wheel', { profile })
  const { page } = round
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1500, height: 900, deviceScaleFactor: 1, mobile: false })
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const result = {}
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
    const trial = await page.evaluate('new Promise(resolve => setTimeout(() => resolve(window.wheelTrial), 320))')
    assert.equal(trial.frames.find(frame => frame.pos !== trial.start)?.pos, trial.start + delta, 'reduced motion moves directly')
    await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  }
  // Jump to the real root commit, whose 460 paths fill the independently scrolling detail list.
  await page.evaluate('document.querySelector(".history-query input[placeholder=搜索提交]").focus()')
  await page.send('Input.insertText', { text: root })
  const details = '.history-detail-files'
  result.historyFiles = { single: await measure(page, details, 'single'), repeat: await measure(page, details, 'repeat') }
  await close(round)
  console.log(JSON.stringify(result, null, 2))
}

try { await main() } finally { await cleanup() }
