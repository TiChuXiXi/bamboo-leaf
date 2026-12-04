// Benchmark the installed Windows release using reproducible 5,000-file Git fixtures and raw OS counters.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { appendFile, cp, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { click, close, cleanup, connect, launch, pause, runtime, until, waitText } from './desktop-harness.mjs'
import { clickSelector, git, input, invoke, legacyFixtures, sample } from './m6-harness.mjs'

const phase = process.argv[2] ?? 'quick'
assert.ok(['quick', 'soak'].includes(phase), 'choose quick or soak')
const output = join(runtime, 'artifacts', 'M6', 'performance-0.2.0-' + phase + '.jsonl')
const base = await mkdtemp(join(tmpdir(), 'code-workspace-m6-perf-'))
const profile = join(base, 'profile')
const program = join(base, 'program')
const project = join(base, 'workbench')
const fixtures = [project, join(base, 'java-clone'), join(base, 'vue-clone')]
const binary = join(program, 'code-workspace.exe')
const files = Array.from({ length: 20 }, (_, index) => 'view-' + String(index).padStart(2, '0') + '.ts')
/** Generates varied bounded TypeScript documents with a unique visible first line per sample. */
const source = index => 'export const workbenchSample = "unique-' + index + '"\n'
  + Array.from({ length: 12 + index * 34 }, (_, line) => '// Workbench document sample line ' + line + '\n').join('')
const trackedCount = 5000
const commitCount = 1200
let round

/** Adds a timestamped JSON line to the selected evidence file and mirrors it in the command log. */
async function record(kind, value) {
  const row = JSON.stringify({ kind, utc: new Date().toISOString(), ...value })
  await appendFile(output, row + '\n')
  console.log(row)
}

/** Creates a genuine Git history and source tree without running any code from the fixture. */
async function prepare() {
  await Promise.all([mkdir(profile), mkdir(project), cp(join(legacyFixtures(), 'installed-0.2.0'), program, { recursive: true })])
  await git(project, 'init', '--quiet', '--template=', '-b', 'main')
  await git(project, 'config', 'core.autocrlf', 'false')
  const records = []
  const initial = []
  const add = (path, content) => {
    const mark = initial.length + 1
    records.push('blob\nmark :' + mark + '\ndata ' + Buffer.byteLength(content) + '\n' + content + '\n')
    initial.push('M 100644 :' + mark + ' ' + path + '\n')
  }
  for (const [index, path] of files.entries()) add(path, source(index))
  add('.gitignore', 'ignored-output/\n')
  add('src/main/java/workbench/Main.java', 'package workbench;\npublic class Main { public static int sample = 1; }\n')
  add('web/src/App.vue', '<template><p>WorkBench</p></template>\n')
  // One blob can be referenced by thousands of distinct Git tree entries.
  const filler = initial.length + 1
  const line = 'fixture source\n'
  records.push('blob\nmark :' + filler + '\ndata ' + Buffer.byteLength(line) + '\n' + line + '\n')
  for (let index = initial.length; index < trackedCount; index++) {
    initial.push('M 100644 :' + filler + ' source/part-' + Math.floor(index / 350) + '/module/file-' + index + '.txt\n')
  }
  for (let count = 1; count <= commitCount; count++) {
    const label = 'Workbench fixture commit ' + count
    records.push('commit refs/heads/main\nmark :' + (trackedCount + count)
      + '\ncommitter Workbench Fixture <m6@example.invalid> ' + (1_700_000_000 + count)
      + ' +0000\ndata ' + label.length + '\n' + label + '\n' + (count === 1 ? initial.join('') : '') + '\n')
  }
  await new Promise((resolve, reject) => {
    const child = spawn('git.exe', ['fast-import', '--quiet'], { cwd: project, windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] })
    let error = ''
    child.stderr.on('data', data => { error += data.toString().slice(0, 2500) })
    child.on('error', reject)
    child.stdin.on('error', reject)
    child.on('exit', code => code === 0 ? resolve() : reject(Error(error)))
    child.stdin.end(records.join('') + 'done\n')
  })
  await git(project, 'checkout', '--force', 'main')
  assert.equal((await git(project, 'ls-files')).split('\n').length, trackedCount)
  assert.equal(Number(await git(project, 'rev-list', '--count', 'HEAD')), commitCount)
  await Promise.all(fixtures.slice(1).map(folder => git(base, '-c', 'core.autocrlf=false', 'clone', '--quiet', '--local', project, folder)))
  await Promise.all(fixtures.map(folder => writeFile(join(folder, files[0]), source(0) + '// local change\n')))
  const ignoredCount = phase === 'quick' ? 10000 : 0
  if (ignoredCount) {
    const ignored = join(project, 'ignored-output')
    await mkdir(ignored)
    for (let start = 0; start < ignoredCount; start += 200) {
      await Promise.all(Array.from({ length: Math.min(200, ignoredCount - start) }, (_, offset) =>
        writeFile(join(ignored, 'generated-' + (start + offset) + '.txt'), 'generated M6 ignored marker\n')))
    }
  }
  await writeFile(join(profile, 'workspace-v1.json'), JSON.stringify({ version: 1, recent: fixtures, layouts: {} }))
  await record('fixture', { trackedCount, commitCount, ignoredCount, phase })
}

/** Measures renderer time from a visible button or tree click to an exact document text marker. */
async function measureClick(page, select, label, index, timed = true) {
  const config = JSON.stringify({ select, label, marker: 'unique-' + index + '"' })
  if (!timed || phase === 'soak') {
    // Observe background work without relying on a hidden WebView receiving animation frames.
    await click(page, label, select)
    await until(label + ' rendered', () => page.evaluate('document.querySelector(".editors .cm-content")?.innerText.includes('
      + JSON.stringify('unique-' + index + '"') + ')'))
    return
  }
  return page.evaluate('new Promise((resolve, reject) => { const info = ' + config + ';'
    + 'const el = [...document.querySelectorAll(info.select)].find(node => node.textContent.trim() === info.label);'
    + 'if (!el) { reject(Error(info.label)); return; } el.scrollIntoView({block:"nearest"});'
    + 'const start = performance.now(); el.click();'
    + 'const tick = () => { const time = performance.now();'
    + 'if (document.querySelector(".editors .cm-content")?.innerText.includes(info.marker)) resolve(time - start);'
    + 'else if (time - start > 3500) reject(Error("editor timeout " + info.label)); else requestAnimationFrame(tick); };'
    + 'requestAnimationFrame(tick); })')
}

/** Filters only the visible file tree and times the actual open action after the target is rendered. */
async function openFile(page, index, timed = true) {
  await until('file filter visible', () => input(page, 'input[placeholder="筛选已加载文件"]', files[index]))
  await waitText(page, files[index])
  return measureClick(page, '.n-tree-node-content__text', files[index], index, timed)
}

/** Opens a second project through the real recent-project path and waits for its bound renderer. */
async function openPeer(folder) {
  const listed = await (await fetch('http://127.0.0.1:' + round.port + '/json/list')).json()
  const prior = new Set(listed.map(item => item.id))
  const recent = await invoke(round.page, 'recent_workspaces')
  const entry = recent.find(path => path.toLowerCase() === folder.toLowerCase())
  assert.ok(entry, basename(folder))
  assert.equal(await invoke(round.page, 'use_recent', { root: entry, remove: false }), false)
  const peer = await connect(round.port, target => !prior.has(target.id))
  await until('peer workspace bound', () => peer.evaluate('!!document.querySelector(".project-tree")'))
  return peer
}

/** Closes the clean test peer and waits until diagnostics remove that window's backend session. */
async function shutPeer(peer, expected) {
  await peer.evaluate('void window.__TAURI_INTERNALS__.invoke("close_workspace")')
  await until('project count after closing peer', async () => (await invoke(round.page, 'workbench_diagnostics')).projects === expected)
  peer.close()
}

/** Totals private resident memory from the de-duplicated process sample. */
function resident(snapshot) {
  return snapshot.Processes.reduce((sum, row) => sum + row.PrivateBytes, 0)
}

/** Uses the real worktree Diff and history panels in one ordinary project. */
async function showHistoryAndDiff(page) {
  await clickSelector(page, 'button[aria-label="Git 历史"]')
  await until('native history loaded', () => page.evaluate('!!document.querySelector(".history-scroll .history-row")'))
  await clickSelector(page, 'button[aria-label="Git 变更"]')
  await click(page, files[0], '.git-panel .git-file .file-name')
  await until('rendered worktree comparison', () => page.evaluate('document.querySelector(".git-diff")?.innerText.includes("local change")'))
}

/** Samples an idle minute using per-process CPU counters divided by full-machine logical CPU time. */
async function idle() {
  const before = await sample(round)
  await pause(60000)
  const after = await sample(round)
  const previous = new Map(before.Processes.map(row => [row.Id, row.Cpu100ns]))
  const delta = after.Processes.reduce((sum, row) => sum + Math.max(0, row.Cpu100ns - (previous.get(row.Id) ?? 0)), 0)
  const cpuPercent = delta / ((after.Utc - before.Utc) * 10000 * after.LogicalCpu) * 100
  await record('idle', { cpuPercent, before, after })
}

/** Runs the short release matrix including five cold-process starts, latency and three real windows. */
async function quick() {
  const coldMs = []
  const webviewProfile = join(base, 'webview')
  // Report first setup separately. The five cold processes reuse the persistent WebView data of an installed user.
  round = await launch(project, 'm6-first-run', { binary, profile, webviewProfile })
  await until('first project operable', () => round.page.evaluate('!!document.querySelector(".project-tree .n-tree-node-content__text")'))
  const firstRunMs = performance.now() - round.started
  let coldMemory
  for (let index = 0; index < 5; index++) {
    await close(round)
    await until('previous WebView tree exited', async () => (await sample(round)).Processes.length === 0, 25000)
    round = await launch(project, 'm6-cold', { binary, profile, webviewProfile })
    await until('project operable', () => round.page.evaluate('!!document.querySelector(".project-tree .n-tree-node-content__text")'))
    coldMs.push(performance.now() - round.started)
    if (index === 4) coldMemory = await sample(round)
  }
  const page = round.page
  const openMs = []
  for (let index = 0; index < files.length; index++) openMs.push(await openFile(page, index))
  const tabs = files.slice(12)
  const tabMs = []
  for (let pass = 0; pass < 3; pass++) {
    for (const [offset, name] of tabs.entries()) tabMs.push(await measureClick(page, '.editor-tab button:first-child', name, offset + 12))
  }
  await record('latencies', { firstRunMs, coldMs, openMs, tabMs })
  // Run the representative 5–10-tab workflow before taking its settled resident sample.
  for (const name of files.slice(0, 12)) await clickSelector(page, 'button[aria-label=' + JSON.stringify('关闭 ' + name) + ']')
  await showHistoryAndDiff(page)
  await pause(2500)
  const single = await sample(round)
  // Interact with each new window before adding the next so it remains visible during the renderer check.
  const second = await openPeer(fixtures[1])
  await openFile(second, 1, false)
  const third = await openPeer(fixtures[2])
  await openFile(third, 1, false)
  await pause(2500)
  const three = await sample(round)
  await record('quick', { firstRunMs, coldMs, openMs, tabMs, coldMemory, single, three, singlePrivateBytes: resident(single), threePrivateBytes: resident(three) })
  await shutPeer(third, 2)
  await shutPeer(second, 1)
  await idle()
  await click(page, '关闭 Diff')
  await clickSelector(page, 'button[aria-label="关闭历史"]')
  await clickSelector(page, 'button[aria-label="搜索项目"]')
  await until('search input mounted', () => input(page, '.search-query input[placeholder="搜索项目"]', 'generated M6 ignored marker'))
  await click(page, '搜索')
  // Default search must skip the ignored tree. Explicit inclusion must stream verified paths through ripgrep.
  await pause(350)
  assert.equal(await page.evaluate('document.querySelectorAll(".search-results .file-button").length'), 0)
  await click(page, '包含忽略项', '.search-panel .n-checkbox')
  await click(page, '搜索')
  await until('ignored paths included explicitly', () => page.evaluate('document.querySelector(".search-results .file-button")?.title.includes("ignored-output/")'))
  await record('ignored-search', { ignoredCount: 10000, defaultExcluded: true, explicitIncluded: true })
  await close(round)
  await until('last WebView tree exited', async () => (await sample(round)).Processes.length === 0, 25000)
}

/** Performs repeated mixed editor, search, history, Diff and multi-window activity for four hours. */
async function soak() {
  round = await launch(project, 'm6-soak', { binary, profile })
  const page = round.page
  await until('workspace operable', () => page.evaluate('!!document.querySelector(".project-tree .n-tree-node-content__text")'))
  for (let index = 0; index < 8; index++) await openFile(page, index)
  const start = Date.now()
  const required = 4 * 60 * 60 * 1000
  await record('soak-start', { required, sample: await sample(round) })
  let iteration = 0
  while (Date.now() - start < required) {
    iteration++
    await measureClick(page, '.editor-tab button:first-child', files[iteration % 8], iteration % 8)
    if (iteration % 4 === 1) {
      await showHistoryAndDiff(page)
      await click(page, '关闭 Diff')
      await clickSelector(page, 'button[aria-label="关闭历史"]')
      await clickSelector(page, 'button[aria-label="Git 变更"]')
    } else if (iteration % 4 === 2) {
      await clickSelector(page, 'button[aria-label="搜索项目"]')
      await until('search input mounted', () => input(page, '.search-query input[placeholder="搜索项目"]', 'workbenchSample'))
      await click(page, '搜索')
      await until('real search results', () => page.evaluate('!!document.querySelector(".search-results .file-button")'))
      await clickSelector(page, 'button[aria-label="搜索项目"]')
    } else if (iteration % 4 === 3) {
      const peer = await openPeer(fixtures[1])
      await openFile(peer, 1)
      await shutPeer(peer, 1)
    } else {
      const name = files[1]
      await clickSelector(page, 'button[aria-label=' + JSON.stringify('关闭 ' + name) + ']')
      await openFile(page, 1)
    }
    const reading = await sample(round)
    await record('soak-cycle', { iteration, elapsedMs: Date.now() - start, privateBytes: resident(reading), sample: reading })
    await pause(Math.min(45000, Math.max(0, required - (Date.now() - start))))
  }
  await record('soak-finished', { iteration, elapsedMs: Date.now() - start, sample: await sample(round) })
  await close(round)
  await until('soak WebView tree exited', async () => (await sample(round)).Processes.length === 0, 25000)
  await record('soak-closed', { iteration })
}

try {
  await prepare()
  if (phase === 'quick') await quick()
  else await soak()
} finally {
  if (round?.app.exitCode === null) await cleanup()
}
