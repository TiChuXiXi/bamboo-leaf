// Share short native calls and verified renderer interactions across the M6 release tests.
import { execFile } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { until } from './desktop-harness.mjs'

const exec = promisify(execFile)
const here = dirname(fileURLToPath(import.meta.url))
let nextRequest = 0

/** Returns the explicitly supplied archive for legacy installer tests. It never populates runtime. */
export function legacyFixtures() {
  const archive = process.env.BAMBOOLEAF_M6_FIXTURES
  if (!archive) throw Error('Set BAMBOOLEAF_M6_FIXTURES to the historical M6 installer fixture directory.')
  return resolve(archive)
}

/** Runs the bounded Windows test helper for the specified mode and arguments. */
export async function windows(mode, args = [], timeout = 30000) {
  const result = await exec('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'test-m6-native.ps1'), '-Mode', mode, ...args,
  ], { encoding: 'utf8', timeout, windowsHide: true })
  return result.stdout.trim()
}

/** Invokes the application's ordinary IPC. Polls out-of-band so a slow native operation cannot block CDP. */
export async function invoke(page, command, args = {}) {
  const id = ++nextRequest
  await page.evaluate('(() => { const results = window.m6Results ??= new Map(); window.__TAURI_INTERNALS__.invoke('
    + JSON.stringify(command) + ',' + JSON.stringify(args)
    + ').then(value => results.set(' + id + ',{ok:true,value}), value => results.set(' + id + ',{ok:false,value})); return true })()')
  const reply = await until(command, () => page.evaluate('(() => { const value = window.m6Results.get(' + id
    + '); if (value) window.m6Results.delete(' + id + '); return value ?? null })()'), 25000)
  if (!reply.ok) throw Error(command + ': ' + String(reply.value))
  return reply.value
}

/** Clicks a visible enabled renderer control by its CSS selector. */
export async function clickSelector(page, selector) {
  await until(selector, () => page.evaluate('(() => { const el = document.querySelector(' + JSON.stringify(selector)
    + '); if (!el || el.disabled || !el.getClientRects().length) return false; el.click(); return true })()'))
}

/** Updates a fixture input through the renderer's ordinary input event. */
export function input(page, selector, value) {
  return page.evaluate('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return false; el.value = '
    + JSON.stringify(value) + '; el.dispatchEvent(new Event("input", {bubbles:true})); return true })()')
}

/** Captures the owned Windows application and WebView process tree, including memory and CPU counters. */
export async function sample(round) {
  return JSON.parse(await windows('sample', ['-AppId', String(round.app.pid)]))
}

/** Starts a fixture-local Git command and returns UTF-8 output with its final newline removed. */
export async function git(cwd, ...args) {
  const result = await exec('git.exe', args, { cwd, encoding: 'utf8', timeout: 90000, windowsHide: true, maxBuffer: 12 * 1024 * 1024 })
  return result.stdout.trimEnd()
}
