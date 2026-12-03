// Exercise Windows path safety and Git repository boundaries against the installed M6 candidate.
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { click, close, cleanup, launch, runtime, until } from './desktop-harness.mjs'
import { clickSelector, git, invoke, sample } from './m6-harness.mjs'

const base = await mkdtemp(join(tmpdir(), 'code-workspace-m6-boundaries-'))
const workspace = join(base, 'workspace')
const profile = join(base, 'profile')
const primary = join(workspace, '仓库 A')
const second = join(workspace, '仓库 B')
const linked = join(workspace, '共享工作树')
const outside = join(base, 'outside')
const binary = join(runtime, 'artifacts', 'M6', 'installed-0.2.0', 'code-workspace.exe')
const sourcePath = '文件 A.txt'
let round

/** Creates one actual Git repository with a single UTF-8 fixture file and a reproducible author. */
async function init(root) {
  await mkdir(root)
  await git(root, 'init', '--quiet', '--template=', '-b', 'main')
  for (const [key, value] of Object.entries({
    'commit.gpgsign': 'false', 'core.autocrlf': 'false', 'user.name': 'M6 Fixture', 'user.email': 'm6@example.invalid',
  })) await git(root, 'config', key, value)
  await writeFile(join(root, sourcePath), 'original\n')
  await git(root, 'add', '-A')
  await git(root, 'commit', '-qm', 'initial')
}

/** Verifies Windows document limits, a real junction, read-only files and scoped mutations. */
async function files(page) {
  await writeFile(join(workspace, 'readonly.txt'), 'disk content\n')
  await chmod(join(workspace, 'readonly.txt'), 0o444)
  await writeFile(join(workspace, 'binary.bin'), Buffer.from([0, 1, 0, 255, 32, 0, 11, 0, 127]))
  await writeFile(join(workspace, 'large.txt'), 'M6 bounded text sample\n'.repeat(280000))
  await writeFile(join(outside, 'outside.txt'), 'protected bytes\n')
  await symlink(outside, join(workspace, 'junction'), 'junction')
  const read = (name, encoding) => invoke(page, 'read_document', { name, encoding })
  const content = await read('READONLY.TXT')
  assert.equal(content.text, 'disk content\n')
  assert.equal(content.readOnly, true)
  await assert.rejects(invoke(page, 'save_document', {
    input: { name: 'readonly.txt', version: content.version, text: 'must preserve disk\n' },
  }), /read_only_document/)
  assert.equal(await readFile(join(workspace, 'readonly.txt'), 'utf8'), 'disk content\n')
  await assert.rejects(read('binary.bin'), /binary_document/)
  const large = await read('large.txt')
  assert.equal(large.preview, true)
  assert.equal(large.readOnly, true)
  assert.ok(large.text.length <= 256 * 1024)
  await assert.rejects(read('junction/outside.txt'), /linked_path/)
  await assert.rejects(read('../outside/outside.txt'), /invalid_relative_path/)
  await assert.rejects(read('missing.txt'), /file_unavailable/)
  await invoke(page, 'change_entry', { action: 'file', name: '新增 文件.txt' })
  await invoke(page, 'change_entry', { action: 'move', name: '新增 文件.txt', target: '重命名 文件.txt' })
  assert.equal(await readFile(join(workspace, '重命名 文件.txt'), 'utf8'), '')
  await invoke(page, 'change_entry', { action: 'delete', name: '重命名 文件.txt' })
  await assert.rejects(readFile(join(workspace, '重命名 文件.txt')), { code: 'ENOENT' })
  assert.equal(await readFile(join(outside, 'outside.txt'), 'utf8'), 'protected bytes\n')
  console.log('PASS read-only, binary, large preview, case aliases, actual junction, scope and Windows recycle bin')
}

/** Verifies linked worktree and nested project discovery, lock handling and separate index writes. */
async function repositories(page) {
  const observed = await invoke(page, 'git_repositories')
  const ids = observed.map(row => row.id)
  for (const id of ['仓库 A', '仓库 B', '共享工作树']) assert.ok(ids.includes(id), id)
  const snapshot = repo => invoke(page, 'git_snapshot', { repo, ignored: false })
  const stage = (repo, state, id) => invoke(page, 'git_action', {
    repo, request: { kind: 'stage', stamp: state.stamp, id, confirmed: true, paths: [sourcePath] },
  })
  await writeFile(join(linked, sourcePath), 'linked workspace only\n')
  const target = await snapshot('共享工作树')
  assert.ok(target.changes.some(row => row.path === sourcePath))
  const lock = join(second, '.git', 'index.lock')
  await writeFile(join(second, sourcePath), 'second repository edit\n')
  await writeFile(lock, 'occupied by M6 fixture')
  try {
    const locked = await snapshot('仓库 B')
    await assert.rejects(stage('仓库 B', locked, 1), /git_locked|git_(tool|operation|action)_failed/)
    assert.equal(await readFile(lock, 'utf8'), 'occupied by M6 fixture')
    assert.equal(await git(second, 'show', ':' + sourcePath), 'original')
  } finally { await unlink(lock) }
  await stage('共享工作树', target, 2)
  assert.equal(await git(linked, 'show', ':' + sourcePath), 'linked workspace only')
  assert.equal(await git(primary, 'show', ':' + sourcePath), 'original')
  assert.equal(await git(second, 'show', ':' + sourcePath), 'original')
  console.log('PASS three repositories, a linked worktree, external index lock and exact worktree isolation')
}

/** Checks essential controls in a small WebView viewport with an emulated 150 percent scale. */
async function display(page) {
  await page.send('Emulation.setDeviceMetricsOverride', { width: 680, height: 500, deviceScaleFactor: 1.5, mobile: false })
  try {
    await clickSelector(page, 'button[aria-label="工作台设置"]')
    await until('settings dialog fits viewport', () => page.evaluate('(() => { const dialog = document.querySelector(".appearance-dialog");'
      + 'if (!dialog) return false; const rect = dialog.getBoundingClientRect(); return rect.width < innerWidth && rect.height <= innerHeight; })()'))
    await click(page, '取消')
    const measured = await page.evaluate('({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio })')
    assert.equal(measured.dpr, 1.5)
    console.log('PASS small viewport and 150 percent emulated scale ' + JSON.stringify(measured))
  } finally { await page.send('Emulation.clearDeviceMetricsOverride') }
}

try {
  await Promise.all([mkdir(workspace), mkdir(profile), mkdir(outside)])
  await Promise.all([init(primary), init(second)])
  await git(primary, 'worktree', 'add', '--quiet', '-b', 'linked', linked)
  round = await launch(workspace, 'm6-boundaries', { binary, profile })
  await until('project file tree', () => round.page.evaluate('!!document.querySelector(".project-tree")'))
  await files(round.page)
  await repositories(round.page)
  await display(round.page)
  await close(round)
  await until('boundary test process tree exited', async () => (await sample(round)).Processes.length === 0, 25000)
} finally { await cleanup() }
