// Drive the app's local release WebView and Windows test helper for isolated desktop scenarios.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const exec = promisify(execFile)
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const runtime = join(root, 'runtime')
const helper = join(root, 'scripts', 'test-m1-native.ps1')
// Use the canonical development release unless a fixture explicitly supplies an installed binary.
const executable = process.env.BAMBOOLEAF_TEST_EXE || process.env.CODE_WORKSPACE_TEST_EXE || join(runtime, 'cargo-target', 'release', 'BambooLeaf.exe')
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

/** Connects to a matching fixture WebView on this loopback debugging endpoint and exposes bounded CDP operations. */
async function connect(port, matches = () => true) {
  const endpoint = await until('WebView2 debugging target', async () => {
    const targets = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    return targets.find(target => target.type === 'page' && target.webSocketDebuggerUrl && matches(target))?.webSocketDebuggerUrl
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

/** Starts the selected release with an isolated WebView profile. Returns its process, page and start time. */
async function launch(project, phase = 'm1', options = {}) {
  const port = await loopbackPort()
  // WebView2 can hold a closed session's profile briefly. Give trial windows fresh profiles outside the build outputs.
  const webviewProfile = options.webviewProfile ?? await mkdtemp(join(tmpdir(), 'bambooleaf-' + phase + '-'))
  const started = performance.now()
  const app = spawn(options.binary ?? executable, project ? [project] : [], {
    cwd: root,
    env: {
      ...process.env,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: ['--remote-debugging-port=' + port, ...(options.browserArgs ?? [])].join(' '),
      WEBVIEW2_USER_DATA_FOLDER: webviewProfile,
      PATH: options.path ?? (join(runtime, 'ripgrep-15.2.0-x86_64-pc-windows-msvc') + ';' + process.env.PATH),
      ...(options.profile ? { CODE_WORKSPACE_PROFILE: options.profile } : {}),
    },
    stdio: 'ignore',
  })
  tracked.add(app)
  await new Promise((resolve, reject) => { app.once('spawn', resolve); app.once('error', reject) })
  const page = await connect(port)
  await waitText(page, '最近项目', false)
  return { app, page, port, started }
}

/** Waits for renderer text. If required is false, waits for either a recent list or the welcome title. */
async function waitText(page, text, required = true) {
  return until(text, () => page.evaluate('document.body.innerText.includes(' + JSON.stringify(text) + ')'
    + (required ? '' : ' || !!document.querySelector(".workbench-split") || document.body.innerText.includes("打开文件夹")')))
}

/** Clicks the visible matching control in this release renderer. */
async function click(page, text, selector = 'button') {
  const encoded = JSON.stringify(text)
  await until(text, () => page.evaluate(
    '(() => {const e=[...document.querySelectorAll(' + JSON.stringify(selector) + ')].find(x=>x.textContent.trim()==='
    + encoded + ' && !x.disabled && x.getClientRects().length); if (!e) return false; e.click(); return true})()',
  ))
}

/** Opens a visible Naive UI action menu by its selector and activates the named entry. */
async function clickMenu(page, trigger, label) {
  await until(trigger, () => page.evaluate('(() => { const node = document.querySelector(' + JSON.stringify(trigger)
    + '); if (!node || node.disabled || !node.getClientRects().length) return false; node.click(); return true })()'))
  await click(page, label, '.n-dropdown-option-body__label')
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

/** Closes only windows launched by this workflow, even if a later assertion fails. */
async function cleanup() {
  for (const app of tracked) {
    if (app.exitCode === null) {
      try { await native('close', ['-AppId', String(app.pid)]) } catch { /* The process may already be closing. */ }
      if (app.exitCode === null) app.kill()
    }
  }
}

export { runtime, native, pause, until, connect, launch, waitText, click, clickMenu, edit, close, tracked, cleanup }
