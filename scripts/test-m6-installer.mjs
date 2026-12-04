// Test the actual M6 and M5 installers, migration, local search and data-preserving removal.
import assert from 'node:assert/strict'
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { click, close, cleanup, launch, until, waitText } from './desktop-harness.mjs'
import { clickSelector, git, input, invoke, legacyFixtures, sample, windows } from './m6-harness.mjs'

// These scenarios deliberately use the published historical installers and their on-disk names.
const artifacts = legacyFixtures()
const setup = join(artifacts, 'code-workspace-0.2.0-x64-setup.exe')
const legacy = join(artifacts, 'upgrade-from-0.1.0-x64-setup.exe')
const upgradeOnly = process.argv[2] === 'upgrade'
const base = await mkdtemp(join(tmpdir(), 'code-workspace-m6-install-'))
const installDir = join(base, 'program')
const binary = join(installDir, 'code-workspace.exe')
const profile = join(base, 'profile')
const project = join(base, 'project')
const installArgs = ['-InstallDir', installDir]
const offlineArgs = ['--proxy-server=http://127.0.0.1:9']
const file = '旧编码 样本.txt'
const matching = Buffer.from([0x4d, 0x36, 0x2d, 0x6f, 0x66, 0x66, 0x6c, 0x69, 0x6e, 0x65, 0x20, 0xd6, 0xd0, 0xce, 0xc4, 13, 10])
let installed = false
let active

/** Runs the requested package and checks the version registered by the actual installer. */
async function install(source, expected) {
  const info = JSON.parse(await windows('install', [...installArgs, '-Setup', source], 240000))
  installed = true
  assert.equal(info.Version, expected)
  assert.equal(info.Location, installDir)
}

/** Opens the installed app without the developer PATH or a reachable web proxy. */
async function open() {
  const systemOnly = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32')
  active = await launch(project, 'm6-install', { binary, profile, path: systemOnly, browserArgs: offlineArgs })
  await waitText(active.page, 'Git 不可用')
  return active.page
}

/** Stops the active fixture window and explicitly checks its native/WebView shutdown. */
async function stop() {
  await close(active)
  await until('installed process tree exits', async () => (await sample(active)).Processes.length === 0, 25000)
  active = undefined
}

/** Proves bundled ripgrep works with Git absent and that the project bytes are preserved. */
async function offlineSearch(page) {
  const diagnostics = await invoke(page, 'workbench_diagnostics')
  assert.equal(diagnostics.version, '0.2.0')
  assert.equal(diagnostics.git, null)
  assert.match(diagnostics.ripgrep, /^ripgrep 15\.2\.0/)
  await clickSelector(page, 'button[aria-label="搜索项目"]')
  await until('search input', () => input(page, '.search-query input[placeholder="搜索项目"]', 'M6-offline'))
  // The search reader needs an explicit code page when lines contain legacy encoded bytes.
  await click(page, '自动编码', '.search-query .n-base-selection')
  await click(page, 'GBK', '.n-base-select-option')
  await click(page, '搜索')
  await waitText(page, file + ':1')
  await clickSelector(page, '.search-results .file-button')
  await until('search result arrived in editor', () => page.evaluate('document.querySelector(".cm-content")?.innerText.includes("M6-offline")'))
  await click(page, '保存')
  assert.deepEqual(await readFile(join(project, file)), matching)
  const peers = JSON.parse(await windows('traffic', ['-AppId', String(active.app.pid)]))
  assert.deepEqual(peers, [])
  return diagnostics.ripgrep
}

try {
  await Promise.all([mkdir(profile), mkdir(project)])
  // Keep a real Git repository and its bytes in the project while the app's PATH deliberately hides Git.
  await git(project, 'init', '--quiet', '--template=', '-b', 'main')
  await writeFile(join(project, file), matching)
  if (!upgradeOnly) {
    await install(setup, '0.2.0')
    await Promise.all(['rg.exe', 'COPYING', 'LICENSE-MIT', 'UNLICENSE'].map(name => access(join(installDir, 'tools', 'ripgrep', name))))
    const first = await open()
    const bundledRipgrep = await offlineSearch(first)
    await stop()

    // Stage the exact installed executable and tools for benchmarks without leaving a test install registered.
    const bench = join(artifacts, 'installed-0.2.0')
    await cp(installDir, bench, { recursive: true, filter: source => !source.toLowerCase().endsWith('uninstall.exe') })
    await windows('uninstall', installArgs, 240000)
    installed = false
    assert.deepEqual(await readFile(join(project, file)), matching)
    await access(join(project, '.git', 'HEAD'))
    await access(join(profile, 'workspace-v1.json'))
    console.log('PASS fresh NSIS install, bundled ' + bundledRipgrep + ', absent Git, local search/save, no remote TCP peers, normal uninstall')
  }

  await install(legacy, '0.1.0')
  console.log('Legacy 0.1.0 setup registered for upgrade')
  // Represent the actual version-1 layout before the additions in M5 and retain it through installer upgrade.
  const oldLayout = {
    version: 1,
    recent: [project],
    layouts: { [project]: { appearance: 'warm', sidebar: 276, active: file, tabs: [{ path: file, anchor: 3, head: 3 }], expanded: [] } },
  }
  const settingsFile = join(profile, 'workspace-v1.json')
  const originalSettings = JSON.stringify(oldLayout)
  await writeFile(settingsFile, originalSettings)
  const appearanceFile = join(profile, 'appearance-v1.json')
  await writeFile(appearanceFile, '{invalid theme settings')
  // The legacy installer supports explicit, data-preserving removal before replacing the binaries.
  await windows('uninstall', [...installArgs, '-InPlace'], 240000)
  installed = false
  assert.equal(await readFile(settingsFile, 'utf8'), originalSettings)
  await install(setup, '0.2.0')
  console.log('Candidate 0.2.0 registered after data-preserving removal of 0.1.0')
  // Installing the new version must leave workspace settings intact before its first launch.
  assert.equal(await readFile(settingsFile, 'utf8'), originalSettings)
  const upgraded = await open()
  const restored = await invoke(upgraded, 'workspace_layout')
  assert.equal(restored.sidebar, 276)
  assert.equal(restored.appearance, 'warm')
  assert.equal(restored.themeId, null)
  assert.deepEqual(restored.bookmarks, [])
  assert.equal(restored.tabs[0].path, file)
  const fallback = await invoke(upgraded, 'appearance_state')
  assert.equal(fallback.warning, 'theme_preferences_invalid')
  await until('restored text tab', () => upgraded.evaluate('document.querySelector(".cm-content")?.innerText.includes("M6-offline")'))
  await stop()
  await windows('uninstall', installArgs, 240000)
  installed = false
  assert.deepEqual(await readFile(join(project, file)), matching)
  await access(join(project, '.git', 'HEAD'))
  await access(settingsFile)
  assert.equal(await readFile(appearanceFile, 'utf8'), '{invalid theme settings')
  console.log('PASS registered 0.1.0 to 0.2.0 replacement upgrade, old layouts and tabs restored, invalid theme fallback, removal preserves project and app data')
} catch (error) {
  console.error('Installer assertion failed:', error)
  throw error
} finally {
  if (active?.app.exitCode === null) await cleanup()
  if (installed) {
    try { await windows('uninstall', installArgs, 240000) }
    catch (cleanupError) { console.error('Fixture uninstall failed:', cleanupError) }
  }
}
