// Verify the real Windows release with isolated files, native folder selection and WebView2 DOM actions.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const runtime = join(root, 'runtime')
const helper = join(root, 'scripts', 'test-m1-native.ps1')
const executable = join(runtime, 'cargo-target', 'release', 'code-workspace.exe')
/** Waits the specified milliseconds without blocking CDP callbacks. */
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Runs the native helper for the current test process. Returns its captured standard output. */
async function native(mode, args = []) {
  const result = await exec('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, '-Mode', mode, ...args,
  ], { cwd: root, encoding: 'utf8', timeout: 25000, windowsHide: true })
  return result.stdout.trim()
}

/** Reserves a temporary loopback port and releases the socket before the WebView starts. */
async function loopbackPort() {
  const server = createServer()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}

/** Repeats a predicate until it succeeds or a bounded deadline expires. Returns its truthy value. */
async function until(label, callback, timeout = 16000) {
  const deadline = Date.now() + timeout
  let lastFailure
  while (Date.now() < deadline) {
    try {
      const result = await callback()
      if (result) return result
    } catch (error) { lastFailure = error }
    await pause(85)
  }
  throw Error(label + (lastFailure ? ': ' + lastFailure.message : ''), { cause: lastFailure })
}

/** Connects to the test WebView's loopback debugging endpoint and exposes bounded CDP operations. */
async function connect(port) {
  const endpoint = await until('WebView2 debugging target', async () => {
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    return targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl)?.webSocketDebuggerUrl
  })
  const socket = new WebSocket(endpoint)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let sequence = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    const item = pending.get(message.id)
    if (!item) return
    pending.delete(message.id)
    clearTimeout(item.timer)
    if (message.error) item.reject(Error(message.error.message))
    else item.resolve(message.result)
  })
  /** Runs a CDP command on the fixture's WebView and returns its response. */
  function send(method, params = {}) {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); reject(Error(method + ' timed out')) }, 4500)
      pending.set(id, { timer, resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }
  /** Evaluates a fixture-local UI expression and returns its serializable result. */
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  return { send, evaluate, close: () => socket.close() }
}

/** Starts the tested release with a separate profile. Returns its process and the connected page. */
async function launch(project) {
  const port = await loopbackPort()
  const app = spawn(executable, project ? [project] : [], {
    cwd: root,
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=' + port,
      WEBVIEW2_USER_DATA_FOLDER: join(runtime, 'm1-desktop-webview'),
      PATH: join(runtime, 'ripgrep-15.2.0-x86_64-pc-windows-msvc') + ';' + process.env.PATH,
    },
    stdio: 'ignore',
  })
  tracked.add(app)
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject) })
  const page = await connect(port)
  await waitText(page, '最近项目', false)
  return { app, page }
}

/** Waits for renderer text. If required is false, waits for either a recent list or the welcome title. */
async function waitText(page, text, required = true) {
  return until(text, () => page.evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')'
    + (required ? '' : ' || document.body.innerText.includes("打开文件夹")')))
}

/** Clicks the visible matching control in this release renderer. */
async function click(page, text, selector = 'button') {
  const encoded = JSON.stringify(text)
  await until(text, () => page.evaluate(
    '(() => {const e=[...document.querySelectorAll(' + JSON.stringify(selector) + ')].find(x=>x.textContent.trim()==='
    + encoded + ' && !x.disabled && x.getClientRects().length); if (!e) return false; e.click(); return true})()',
  ))
}

/** Writes text through the actual focused CodeMirror editor and dispatches its native input event. */
async function edit(page, text) {
  await until('active editor', () => page.evaluate('!!document.querySelector(".cm-content[contenteditable=true]")'))
  await page.evaluate('document.querySelector(".cm-content[contenteditable=true]").focus()')
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 })
  await page.send('Input.insertText', { text })
  await until('updated CodeMirror text', () => page.evaluate('document.querySelector(".cm-content").innerText.includes(' + JSON.stringify(text.trim()) + ')'))
}

/** Closes the owned native window and waits for normal application exit. */
async function close({ app, page }) {
  await native('close', ['-AppId', String(app.pid)])
  await until('application exit', () => app.exitCode !== null, 12000)
  assert.equal(app.exitCode, 0)
  page.close()
  tracked.delete(app)
}

const tracked = new Set()
const fixture = JSON.parse(await native('fixture'))
const gbk = join(fixture.Ordinary, 'GBK 中文.txt')
const original = await readFile(gbk)
const large = join(fixture.Ordinary, '大量文件')
await mkdir(large)
// Create a bounded ordinary-project fixture before opening the app.
for (let start = 0; start < 5000; start += 100) {
  await Promise.all(Array.from({ length: 100 }, (_, offset) =>
    writeFile(join(large, 'sample-' + (start + offset) + '.ts'), 'export const sample = ' + (start + offset) + '\n')))
}
const timings = {}
try {
  let round = await launch(fixture.Ordinary)
  const { page } = round
  await waitText(page, '普通目录')
  const opened = performance.now()
  await click(page, 'GBK 中文.txt', '.n-tree-node-content')
  await until('GBK fixture text', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("中文编码测试")'))
  timings.openMs = performance.now() - opened
  await click(page, '保存')
  assert.deepEqual(await readFile(gbk), original)
  await edit(page, '代码工作台修改\n')
  await click(page, '保存')
  await until('GBK CRLF bytes on disk', async () => {
    const bytes = await readFile(gbk)
    return new TextDecoder('gbk').decode(bytes) === '代码工作台修改\r\n'
  })
  console.log('PASS GBK editor, unchanged save, original encoding and CRLF')

  await edit(page, '本地未保存')
  await writeFile(gbk, Buffer.from([214, 208, 206, 196, 13, 10]))
  await waitText(page, '磁盘内容已修改')
  await click(page, '比较')
  await until('comparison dialog', () => page.evaluate('[...document.querySelectorAll(".compare-dialog textarea")].some(input => input.value.includes("本地未保存"))'))
  await page.evaluate('document.querySelector(".compare-dialog button.n-base-close")?.click()')
  await click(page, '重载磁盘内容')
  await click(page, '确认')
  await until('disk version reloaded', () => page.evaluate('document.querySelector(".cm-content")?.innerText.trim()==="中文"'))
  console.log('PASS watcher conflict, comparison and explicit discard')

  await click(page, 'UTF-8 中文.txt', '.n-tree-node-content')
  await until('UTF-8 file', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("中文工作台")'))
  await click(page, '分屏')
  await until('two editor panes', () => page.evaluate('document.querySelectorAll(".cm-editor").length===2'))
  await click(page, '关闭分屏')
  await page.evaluate('document.querySelector("button[aria-label=搜索项目]").click()')
  await until('project search', () => page.evaluate('!!document.querySelector(".search-query input[placeholder=搜索项目]")'))
  await page.evaluate('document.querySelector(".search-query input[placeholder=搜索项目]").focus()')
  await page.send('Input.insertText', { text: '中文工作台' })
  const searching = performance.now()
  await click(page, '搜索')
  await until('real ripgrep result', () => page.evaluate('document.querySelector(".search-results")?.innerText.includes("UTF-8 中文.txt")'))
  timings.searchMs = performance.now() - searching
  await page.evaluate('document.querySelector(".search-results button").click()')
  await until('opened search hit', () => page.evaluate('window.getSelection()?.toString()==="中文工作台"'))
  await page.evaluate('document.querySelector(".appearance .n-base-selection").click()')
  await click(page, '深色', '.n-base-select-option')
  await until('dark workspace theme', () => page.evaluate('getComputedStyle(document.querySelector(".workbench")).getPropertyValue("--background").trim()==="#15202b"'))
  console.log('PASS multi-tab, split, ripgrep jump and theme switch')

  // Check that large-scale changes leave the window responsive while the watched project stays open.
  const burst = performance.now()
  for (let start = 0; start < 1000; start += 50) {
    await Promise.all(Array.from({ length: 50 }, (_, offset) =>
      writeFile(join(large, 'sample-' + (start + offset) + '.ts'), 'export const changed = ' + (start + offset) + '\n')))
  }
  await until('renderer remains responsive after event burst', () => page.evaluate('!!document.querySelector(".toolbar")'))
  timings.burstMs = performance.now() - burst
  await pause(1400)
  const processes = JSON.parse(await native('sample', ['-AppId', String(round.app.pid)]))
  assert.ok(processes.some(record => /webview/i.test(record.Name)), 'measure includes WebView2')
  timings.projectPrivateBytes = processes.reduce((sum, record) => sum + record.WorkingSetPrivate, 0)
  console.log('PASS generated project and notification burst, 5000 files, 1000 writes')
  console.log(JSON.stringify(timings))
  await close(round)

  round = await launch()
  await until('recent project appears', () => round.page.evaluate(
    'document.querySelector(".recent")?.innerText.includes(' + JSON.stringify(fixture.Ordinary) + ')',
  ))
  await click(round.page, fixture.Ordinary)
  await until('restored tabs', () => round.page.evaluate(
    'document.querySelector(".tab-bar")?.innerText.includes("GBK 中文.txt") && document.querySelector(".tab-bar")?.innerText.includes("UTF-8 中文.txt")',
  ))
  await until('restored dark theme', () => round.page.evaluate(
    'getComputedStyle(document.querySelector(".workbench")).getPropertyValue("--background").trim()==="#15202b"',
  ))
  console.log('PASS recent-project reopening, tab restoration and normal window exit')
  await click(round.page, 'UTF-8 中文.txt', '.editor-tab button')
  await edit(round.page, '异常退出恢复样本')
  await pause(2000)
  // Simulate a crash only for this test process, after the recovery buffer's write interval.
  round.app.kill()
  await until('fixture process exit', () => round.app.exitCode !== null || round.app.signalCode !== null)
  round.page.close()
  tracked.delete(round.app)

  round = await launch(fixture.Ordinary)
  await until('recovered crash buffer', () => round.page.evaluate(
    'document.querySelector(".cm-content")?.innerText.includes("异常退出恢复样本") && document.querySelector(".tab-bar")?.innerText.includes("未保存")',
  ))
  await click(round.page, '保存')
  await until('saved recovered text', async () =>
    (await readFile(join(fixture.Ordinary, 'UTF-8 中文.txt'), 'utf8')).includes('异常退出恢复样本'))
  await close(round)
  console.log('PASS dirty crash recovery, explicit disk save and normal close')
} finally {
  for (const app of tracked) {
    if (app.exitCode === null) {
      try { await native('close', ['-AppId', String(app.pid)]) } catch { /* The process may already be closing. */ }
      if (app.exitCode === null) app.kill()
    }
  }
}
