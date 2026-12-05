// Verify M4 on the Windows release with isolated real Git worktrees, a bare remote and loopback HTTP.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, unlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { click, clickMenu, close, cleanup, launch, native, until, waitText } from './desktop-harness.mjs'

const exec = promisify(execFile)
const CONFLICT = '共同 文件.txt'
const PATCH = '部分 暂存.txt'
const EXTRA = '未跟踪 文件.txt'
const lines = Array.from({ length: 60 }, (_, index) => 'fixture line ' + (index + 1))
const original = lines.join('\n') + '\n'

/** Executes a native Git command in the fixture and returns standard output without the final LF. */
async function git(cwd, ...args) {
  const result = await exec('git.exe', args, { cwd, encoding: 'utf8', timeout: 45000, windowsHide: true })
  return result.stdout.trimEnd()
}

/** Creates a commit using only this fixture's explicitly prepared files. */
async function commit(repo, message) {
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-qm', message)
  return git(repo, 'rev-parse', 'HEAD')
}

/** Creates two different textual edits from a common ancestor and initializes the local bare remote. */
async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'code-workspace-m4-'))
  const repo = join(base, '高阶 Git')
  const remote = join(base, 'bare.git')
  await mkdir(repo)
  await mkdir(remote)
  await git(repo, 'init', '--quiet', '--template=', '-b', 'main')
  await git(remote, 'init', '--quiet', '--bare', '--template=', '-b', 'main')
  for (const [key, value] of Object.entries({
    'core.autocrlf': 'false', 'user.name': 'M4 Fixture', 'user.email': 'm4@example.invalid',
    'commit.gpgsign': 'false', 'credential.helper': '',
  })) await git(repo, 'config', key, value)
  await writeFile(join(repo, CONFLICT), 'base bytes\n')
  await writeFile(join(repo, PATCH), original)
  const root = await commit(repo, 'root fixture')
  await git(repo, 'switch', '-c', 'topic')
  await writeFile(join(repo, CONFLICT), 'incoming bytes\n')
  const topic = await commit(repo, 'topic changes')
  await git(repo, 'switch', 'main')
  await writeFile(join(repo, CONFLICT), 'current bytes\n')
  const main = await commit(repo, 'main changes')
  return { repo, base, remote, root, topic, main }
}

let ipcResult = 0
/** Starts one normal Tauri IPC and polls its result without tying up a long CDP evaluation. */
async function result(page, name, arguments_) {
  const id = ++ipcResult
  const call = 'window.__TAURI_INTERNALS__.invoke(' + JSON.stringify(name) + ', ' + JSON.stringify(arguments_) + ')'
  const begin = '(() => {const inbox = window.__m4TestResults ??= new Map(); '
    + call + '.then(value => inbox.set(' + id + ', {ok:true,value}), error => inbox.set(' + id
    + ', {ok:false,error:String(error)})); return true})()'
  await page.evaluate(begin)
  return until(name + ' ' + (arguments_?.request?.kind ?? ''), () => page.evaluate(
    '(() => {const inbox=window.__m4TestResults; const result=inbox.get(' + id
    + '); if(result) inbox.delete(' + id + '); return result ?? null})()',
  ), 25000)
}

/** Retries only the bounded I/O allocation error on nonmutating reads while the workbench refreshes. */
async function read(page, name, args) {
  return until(name, async () => {
    const reply = await result(page, name, args)
    if (reply.ok) return { value: reply.value }
    if (reply.error === 'local_io_busy' || reply.error === 'git_stale_snapshot') return null
    throw Error(reply.error)
  }).then(reply => reply.value)
}

/** Returns the current true fixture status for a new review. */
const snapshot = page => read(page, 'git_snapshot', { repo: '', ignored: false })

/** Reads the selected advanced payload from the normal window scope. */
const advanced = (page, kind, args = {}) => read(page, 'git_advanced_read', { repo: '', request: { kind, ...args } })

let sequence = 100
/** Submits one reviewed backend action and asserts the exact expected success or classified failure. */
async function act(page, kind, options = {}, expected, approval) {
  const current = approval ?? (await snapshot(page)).stamp
  const reply = await result(page, 'git_action', {
    repo: '', request: { kind, id: ++sequence, stamp: current, confirmed: true, ...options },
  })
  if (expected) {
    assert.equal(reply.ok, false, kind + ' unexpectedly succeeded')
    assert.ok([expected].flat().includes(reply.error), kind + ': ' + reply.error)
  } else {
    assert.equal(reply.ok, true, kind + ': ' + reply.error)
  }
  return reply.value
}

/** Updates a real input/textarea through its browser event, preserving Vue's normal model path. */
async function input(page, selector, value) {
  const code = '(() => {const node=document.querySelector(' + JSON.stringify(selector) + '); if (!node) return false;'
    + 'const owner=node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;'
    + 'Object.getOwnPropertyDescriptor(owner, "value").set.call(node,' + JSON.stringify(value) + ');'
    + 'node.dispatchEvent(new Event("input", {bubbles:true})); return true})()'
  try { await until(selector, () => page.evaluate(code)) }
  catch (error) {
    console.log('Input context', await page.evaluate('document.body.innerText.slice(-1400)'))
    throw error
  }
}

/** Clicks the visible control matching this specific fixture selector. */
async function clickSelector(page, selector) {
  await until(selector, () => page.evaluate('(() => { const node=document.querySelector(' + JSON.stringify(selector)
    + '); if (!node || node.disabled || !node.getClientRects().length) return false; node.click(); return true })()'))
}

/** Accepts the workbench's current non-destructive fixture-only confirmation dialog. */
async function approve(page) {
  await click(page, '确认', '.n-dialog button')
}

/** Exercises manual merge resolution through the visible difference and continuation controls. */
async function mergeWorkflow(round, sample) {
  const { page } = round
  await clickMenu(page, 'button[aria-label="Git 菜单"]', '合并分支')
  await input(page, '.git-advanced-dialog input[placeholder="完整提交 Hash 或选定引用"]', sample.topic)
  await click(page, '合并分支', '.git-advanced-dialog button')
  await approve(page)
  await waitText(page, '进行中 · 合并')
  const conflicted = await snapshot(page)
  assert.equal(conflicted.operation, 'merge')
  assert.equal(conflicted.changes.find(item => item.conflict)?.path, CONFLICT)

  assert.equal((await git(sample.repo, 'ls-files', '-u', '--', CONFLICT)).split('\n').length, 3)
  await until('real conflict file button', () => page.evaluate(
    '(() => {const buttons=[...document.querySelectorAll(".git-advanced-dialog .advanced-list button")];'
    + 'const node=buttons.find(item=>item.textContent.includes(' + JSON.stringify(CONFLICT) + '));'
    + 'if (!node) return false; node.click(); return true})()',
  ))
  await until('three actual Git versions', () => page.evaluate(
    '[...document.querySelectorAll(".conflict-side pre")].map(x=>x.textContent.trim()).join("|") === "base bytes|current bytes|incoming bytes"',
  ))
  const stage2 = await git(sample.repo, 'rev-parse', ':2:' + CONFLICT)
  const stage3 = await git(sample.repo, 'rev-parse', ':3:' + CONFLICT)
  const model = await advanced(page, 'conflict', { path: CONFLICT })
  assert.equal(model.current.oid, stage2)
  assert.equal(model.incoming.oid, stage3)
  await click(page, '比较当前侧与对方侧', '.git-conflict-dialog button')
  try {
    await until('merge renderer with actual sides', () => page.evaluate(
      '(() => { const host=document.querySelector(".git-conflict-dialog .git-diff-host"); return '
      + 'host?.innerText.includes("current bytes") && host?.innerText.includes("incoming bytes") '
      + '&& host.querySelectorAll(".cm-editor").length === 2 })()',
    ))
  } catch (error) {
    console.log('Comparison context', await page.evaluate('document.querySelector(".git-conflict-dialog")?.innerText.slice(-1400)'))
    throw error
  }
  await click(page, '返回三方版本', '.git-conflict-dialog button')
  await input(page, '.conflict-result textarea', 'reviewed resolution\n')
  await click(page, '保存结果并暂存', '.git-conflict-dialog button')
  await approve(page)
  await waitText(page, '0 个待解决文件')
  assert.equal(await git(sample.repo, 'show', ':' + CONFLICT), 'reviewed resolution')
  assert.equal(await git(sample.repo, 'ls-files', '-u'), '')
  await click(page, '继续操作', '.git-advanced-dialog button')
  await approve(page)
  await until('finished merge', async () => (await snapshot(page)).operation === null)
  const merged = await git(sample.repo, 'rev-parse', 'HEAD')
  assert.deepEqual((await git(sample.repo, 'show', '-s', '--format=%P', merged)).split(' '), [sample.main, sample.topic])
  await clickSelector(page, '.git-advanced-dialog .n-base-close')
  console.log('PASS Windows three-stage merge, compared exact objects, manual save to index and native continuation')
  return merged
}

/** Verifies native rebase begin/abort/continue and real cherry-pick/revert commit identities. */
async function integrationWorkflow(page, sample, merged) {
  const { repo } = sample
  await git(repo, 'switch', '-c', 'replay', sample.root)
  await writeFile(join(repo, CONFLICT), 'replayed bytes\n')
  const replay = await commit(repo, 'replay conflict')
  await act(page, 'rebase', { target: sample.topic }, ['git_conflict', 'git_command_failed'])
  const model = await advanced(page, 'conflict', { path: CONFLICT })
  assert.equal(model.operation, 'rebase')
  assert.equal(model.current.content.text, 'incoming bytes\n')
  assert.equal(model.incoming.content.text, 'replayed bytes\n')
  assert.equal(model.incoming.commit, replay)
  await act(page, 'stash_save', { message: 'must be blocked' }, 'git_operation_in_progress')
  await act(page, 'advanced_abort', { options: { expected: 'rebase' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), replay)
  assert.equal(await git(repo, 'status', '--porcelain'), '')
  await act(page, 'rebase', { target: sample.topic }, ['git_conflict', 'git_command_failed'])
  const fresh = await advanced(page, 'conflict', { path: CONFLICT })
  await act(page, 'resolve_conflict', {
    paths: [CONFLICT], version: fresh.working.version, options: { expected: fresh.stamp, strategy: 'incoming' },
  })
  assert.equal(await git(repo, 'rev-parse', ':' + CONFLICT), fresh.incoming.oid)
  await act(page, 'advanced_continue', { options: { expected: 'rebase' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD^'), sample.topic)
  assert.equal(await readFile(join(repo, CONFLICT), 'utf8'), 'replayed bytes\n')
  await git(repo, 'switch', '-c', 'skip-fixture', sample.root)
  await writeFile(join(repo, CONFLICT), 'skip this replay\n')
  await commit(repo, 'commit to skip')
  await act(page, 'rebase', { target: sample.topic }, ['git_conflict', 'git_command_failed'])
  await act(page, 'advanced_skip', { options: { expected: 'rebase' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), sample.topic)
  await git(repo, 'switch', 'replay')
  await act(page, 'cherry_pick', { target: merged }, 'git_mainline_required')
  await git(repo, 'switch', '-c', 'pick-source', sample.root)
  await writeFile(join(repo, 'pick.txt'), 'selected commit\n')
  const pick = await commit(repo, 'unrelated pick')
  await git(repo, 'switch', 'replay')
  await act(page, 'cherry_pick', { target: pick })
  const picked = await git(repo, 'rev-parse', 'HEAD')
  assert.equal(await git(repo, 'show', 'HEAD:pick.txt'), 'selected commit')
  await act(page, 'revert', { target: picked })
  assert.equal(await git(repo, 'ls-tree', 'HEAD', '--', 'pick.txt'), '')
  assert.equal(await git(repo, 'show', '-s', '--format=%s', 'HEAD'), 'Revert "unrelated pick"')
  console.log('PASS real rebase conflict stage identity, rejected incompatible action, abort, continue, skip, cherry-pick and revert')
}

/** Proves single-hunk operations keep other staged entries intact, and reject stale patches. */
async function hunkWorkflow(round, sample) {
  const { page } = round
  const { repo } = sample
  const edits = [...lines]
  edits[2] = 'first selected hunk'
  edits[42] = 'separate second hunk'
  await writeFile(join(repo, PATCH), edits.join('\n') + '\n')
  await writeFile(join(repo, 'staged-before.txt'), 'unrelated reviewed index\n')
  await git(repo, 'add', '--', 'staged-before.txt')
  const before = await git(repo, 'rev-parse', ':staged-before.txt')
  const started = performance.now()
  await clickSelector(page, 'button[aria-label="Git 变更"]')
  await clickMenu(page, 'button[aria-label="更多变更操作"]', '显示暂存区')
  await until('working tree Diff for the edited file', () => page.evaluate(
    '(() => { const buttons=[...document.querySelectorAll(".git-group .git-file")];'
    + 'const node=buttons.find(item=>item.closest(".git-group")?.querySelector("h3 button")?.innerText.startsWith("未暂存 ")'
    + '&& item.querySelector(".file-name")?.innerText === ' + JSON.stringify(PATCH) + ');'
    + 'if (!node) return false; node.click(); return true })()',
  ))
  await click(page, '查看 Git 差异块', '.git-diff-control button')
  await until('two genuine Git patch blocks', () => page.evaluate('document.querySelectorAll(".git-hunk").length === 2'))
  const hunksMs = performance.now() - started
  await click(page, '暂存此块', '.git-hunk button')
  await approve(page)
  await until('selected chunk indexed', async () => (await git(repo, 'show', ':' + PATCH)).includes(edits[2]))
  assert.ok(!(await git(repo, 'show', ':' + PATCH)).includes(edits[42]))
  assert.equal(await git(repo, 'rev-parse', ':staged-before.txt'), before)
  const staged = await advanced(page, 'hunks', { path: PATCH, mode: 'index' })
  await act(page, 'hunk', { paths: [PATCH], options: { expected: staged.stamp, strategy: 'index', number: 1 } })
  assert.equal(await git(repo, 'show', ':' + PATCH), original.trimEnd())
  const stale = await advanced(page, 'hunks', { path: PATCH, mode: 'working' })
  await writeFile(join(repo, PATCH), edits.join('\n') + '\nexternal after review\n')
  await act(page, 'hunk', { paths: [PATCH], options: { expected: stale.stamp, strategy: 'working', number: 1 } },
    ['git_hunk_changed', 'git_stale_snapshot'])
  assert.equal(await git(repo, 'rev-parse', ':staged-before.txt'), before)
  await git(repo, 'restore', '--worktree', '--', PATCH)
  await git(repo, 'restore', '--staged', '--', 'staged-before.txt')
  await unlink(join(repo, 'staged-before.txt'))
  console.log('PASS Windows one-hunk Stage, native Unstage, stale patch rejection and unrelated index preserved')
  return hunksMs
}

/** Exercises stash layers, normal apply and pop, then a true conflicting pop that preserves its entry. */
async function stashWorkflow(page, sample) {
  const { repo } = sample
  await writeFile(join(repo, PATCH), 'kept original staging\n')
  await git(repo, 'add', '--', PATCH)
  await writeFile(join(repo, EXTRA), 'include untracked\n')
  await act(page, 'stash_save', { message: 'isolated stash', options: { includeUntracked: true } })
  const model = (await advanced(page, 'overview')).stash[0]
  assert.equal(model.parents.length, 3)
  assert.equal(await git(repo, 'status', '--porcelain'), '')
  assert.equal(await git(repo, 'show', model.parents[1] + ':' + PATCH), 'kept original staging')
  assert.equal(await git(repo, 'show', model.parents[2] + ':' + EXTRA), 'include untracked')
  const request = { target: model.selector, options: { expected: model.oid, restoreIndex: true } }
  await act(page, 'stash_apply', request)
  assert.equal(await git(repo, 'show', ':' + PATCH), 'kept original staging')
  assert.equal(await git(repo, 'rev-parse', 'refs/stash'), model.oid)
  await git(repo, 'restore', '--staged', '--worktree', '--', PATCH)
  await unlink(join(repo, EXTRA))
  await act(page, 'stash_pop', request)
  assert.equal((await advanced(page, 'overview')).stash.length, 0)
  await git(repo, 'restore', '--staged', '--worktree', '--', PATCH)
  await unlink(join(repo, EXTRA))
  await writeFile(join(repo, CONFLICT), 'stashed side\n')
  await act(page, 'stash_save', { message: 'conflict stash' })
  const conflictStash = (await advanced(page, 'overview')).stash[0]
  await writeFile(join(repo, CONFLICT), 'changed before pop\n')
  await commit(repo, 'conflicting commit')
  const pop = { target: conflictStash.selector, options: { expected: conflictStash.oid } }
  await act(page, 'stash_pop', pop, ['git_conflict', 'git_command_failed'])
  assert.equal(await git(repo, 'rev-parse', 'refs/stash'), conflictStash.oid)
  const conflict = await advanced(page, 'conflict', { path: CONFLICT })
  await act(page, 'resolve_conflict', { paths: [CONFLICT], version: conflict.working.version,
    options: { expected: conflict.stamp, strategy: 'current' } })
  await act(page, 'stash_drop', pop)
  assert.equal((await advanced(page, 'overview')).stash.length, 0)
  assert.equal(await git(repo, 'status', '--porcelain'), '')
  console.log('PASS real stash layers, Apply, Pop, Drop and retained conflict result')
}

/** Verifies the conservative stage-choice paths for a deleted side and exact binary blobs. */
async function specialConflicts(page, sample) {
  const { repo } = sample
  const beforeDelete = await git(repo, 'rev-parse', 'HEAD')
  await git(repo, 'switch', '-c', 'deleted-side', sample.root)
  await unlink(join(repo, CONFLICT))
  const deletion = await commit(repo, 'delete on separate branch')
  await git(repo, 'switch', 'replay')
  await act(page, 'merge', { target: deletion }, 'git_conflict')
  const deleted = await advanced(page, 'conflict', { path: CONFLICT })
  assert.equal(deleted.incoming.content.kind, 'absent')
  await act(page, 'resolve_conflict', { paths: [CONFLICT], version: deleted.working.version,
    options: { expected: deleted.stamp, strategy: 'incoming' } })
  await assert.rejects(readFile(join(repo, CONFLICT)), { code: 'ENOENT' })
  assert.equal(await git(repo, 'ls-files', '-u'), '')
  await act(page, 'advanced_abort', { options: { expected: 'merge' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), beforeDelete)
  assert.equal(await readFile(join(repo, CONFLICT), 'utf8'), 'changed before pop\n')

  const objectName = 'binary fixture.bin'
  await writeFile(join(repo, objectName), Buffer.from([0, 1, 2, 3, 4]))
  await commit(repo, 'binary ancestor')
  await git(repo, 'switch', '-c', 'binary-incoming')
  const incomingBytes = Buffer.from([0, 31, 51, 127])
  await writeFile(join(repo, objectName), incomingBytes)
  const target = await commit(repo, 'binary incoming')
  await git(repo, 'switch', 'replay')
  await writeFile(join(repo, objectName), Buffer.from([0, 10, 20, 30]))
  const beforeBinary = await commit(repo, 'binary current')
  await act(page, 'merge', { target }, 'git_conflict')
  const binary = await advanced(page, 'conflict', { path: objectName })
  assert.equal(binary.incoming.content.kind, 'binary')
  await act(page, 'resolve_conflict', { paths: [objectName], version: binary.working.version,
    options: { expected: binary.stamp, strategy: 'incoming' } })
  assert.equal(await git(repo, 'rev-parse', ':' + objectName), binary.incoming.oid)
  assert.deepEqual(await readFile(join(repo, objectName)), incomingBytes)
  await act(page, 'advanced_abort', { options: { expected: 'merge' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), beforeBinary)
  const localFile = 'local-output.txt'
  await writeFile(join(repo, '.gitignore'), localFile + '\n')
  await commit(repo, 'ignore local worktree output')
  await git(repo, 'switch', '-c', 'tracked-output')
  await writeFile(join(repo, localFile), 'other branch tracked content\n')
  await git(repo, 'add', '-f', '--', localFile)
  await git(repo, 'commit', '-qm', 'track formerly ignored output')
  const trackedTip = await git(repo, 'rev-parse', 'HEAD')
  await git(repo, 'switch', 'replay')
  await writeFile(join(repo, localFile), 'preserve local ignored content\n')
  await act(page, 'merge', { target: trackedTip }, 'git_dirty_worktree')
  await act(page, 'branch_switch', { target: 'tracked-output' }, 'git_dirty_worktree')
  assert.equal(await readFile(join(repo, localFile), 'utf8'), 'preserve local ignored content\n')
  await unlink(join(repo, localFile))
  console.log('PASS modify/delete and binary stages, and merge/switch preserve colliding ignored files')
}

/** Validates exact tag/remote config and lease rejection after a second clone changes the server ref. */
async function refsWorkflow(page, sample) {
  const { repo, remote, base } = sample
  await act(page, 'remote_add', { remote: 'origin', options: { source: remote } })
  assert.equal(await git(repo, 'remote', 'get-url', 'origin'), remote)
  await act(page, 'push', { remote: 'origin' })
  const localTip = await git(repo, 'rev-parse', 'HEAD')
  const tracking = await git(repo, 'rev-parse', 'refs/remotes/origin/replay')
  await act(page, 'tag_create', { target: 'm4-annotated', message: 'reviewed tag', options: { source: sample.root } })
  const tag = (await advanced(page, 'overview')).tags.find(item => item.name === 'm4-annotated')
  assert.equal(tag.annotated, true)
  await act(page, 'tag_checkout', { target: tag.name })
  assert.equal((await snapshot(page)).branch, null)
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), sample.root)
  await git(repo, 'switch', 'replay')
  await act(page, 'tag_push', { target: tag.name, remote: 'origin', options: { expected: tag.oid } })
  assert.equal(await git(remote, 'rev-parse', 'refs/tags/m4-annotated'), tag.oid)
  await act(page, 'tag_delete_remote', { target: tag.name, remote: 'origin' })
  assert.equal(await git(remote, 'tag', '--list', 'm4-annotated'), '')
  await act(page, 'tag_delete', { target: tag.name, options: { expected: tag.oid } })
  assert.equal(await git(repo, 'tag', '--list', 'm4-annotated'), '')
  const peer = join(base, 'peer checkout')
  await git(base, '-c', 'core.autocrlf=false', 'clone', '--quiet', '--branch', 'replay', remote, peer)
  await git(peer, 'config', 'user.name', 'M4 Peer')
  await git(peer, 'config', 'user.email', 'm4-peer@example.invalid')
  await git(peer, 'config', 'commit.gpgsign', 'false')
  await writeFile(join(peer, 'peer.txt'), 'peer published\n')
  const peerTip = await commit(peer, 'peer independent update')
  await git(peer, 'push', '--quiet', 'origin', 'replay')
  await act(page, 'push_lease', { target: 'replay', remote: 'origin', options: { expected: tracking } },
    ['git_remote_failed', 'git_non_fast_forward', 'git_remote_lease_changed'])
  assert.equal(await git(remote, 'rev-parse', 'refs/heads/replay'), peerTip)
  await act(page, 'fetch', { remote: 'origin' })
  await act(page, 'pull_strategy', { options: { strategy: 'ff' } })
  assert.equal(await git(repo, 'rev-parse', 'HEAD'), peerTip)
  await act(page, 'branch_at', { target: 'from-root', options: { source: sample.root } })
  assert.equal(await git(repo, 'rev-parse', 'from-root'), sample.root)
  await act(page, 'branch_delete_force', { target: 'from-root', options: { expected: sample.topic } }, 'git_stale_snapshot')
  await act(page, 'branch_delete_force', { target: 'from-root', options: { expected: sample.root } })
  assert.equal(await git(repo, 'branch', '--list', 'from-root'), '')
  await act(page, 'branch_track', { target: 'track-review', options: { source: 'refs/remotes/origin/replay' } })
  assert.equal(await git(repo, 'rev-parse', 'track-review'), peerTip)
  assert.notEqual(peerTip, localTip)
  await act(page, 'branch_delete_remote', { remote: 'origin', target: 'replay', options: { expected: peerTip } })
  assert.equal(await git(remote, 'branch', '--list', 'replay'), '')
  await act(page, 'remote_add', { remote: 'edit-me', options: { source: remote } })
  await act(page, 'remote_edit', { remote: 'edit-me', options: { source: peer } })
  assert.equal(await git(repo, 'remote', 'get-url', 'edit-me'), peer)
  await act(page, 'remote_remove', { remote: 'edit-me' })
  assert.ok(!(await git(repo, 'remote')).split('\n').includes('edit-me'))
  console.log('PASS annotated tags, branch creation/tracking, remote config, ff pull and stale remote lease rejected')
}

/** Exercises the native error/cancellation paths over loopback, without personal servers or credentials. */
async function localTransport(page) {
  let seen = false
  const server = createServer((request, response) => {
    if (request.url.includes('/slow/')) { seen = true; return }
    response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="M4 isolated fixture"' })
    response.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const port = server.address().port
    await act(page, 'remote_add', { remote: 'auth-fixture', options: { source: 'http://127.0.0.1:' + port + '/auth' } })
    await act(page, 'fetch', { remote: 'auth-fixture' }, 'git_authentication_failed')
    await act(page, 'remote_add', { remote: 'slow-fixture', options: { source: 'http://127.0.0.1:' + port + '/slow' } })
    const activeId = ++sequence
    const stamp = (await snapshot(page)).stamp
    const reply = result(page, 'git_action', { repo: '', request: { id: activeId, kind: 'fetch', remote: 'slow-fixture', stamp } })
    await until('pending Git HTTP request', () => seen, 3500)
    await result(page, 'git_cancel', { id: activeId })
    assert.equal((await reply).error, 'git_cancelled')
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
  console.log('PASS Git HTTP authentication failure and native cancellation on loopback')
}

try {
  const sample = await fixture()
  const profile = await mkdtemp(join(tmpdir(), 'bambooleaf-m4-settings-'))
  const round = await launch(sample.repo, 'm4', { profile })
  const { page } = round
  const merged = await mergeWorkflow(round, sample)
  await integrationWorkflow(page, sample, merged)
  const hunksMs = await hunkWorkflow(round, sample)
  await stashWorkflow(page, sample)
  await specialConflicts(page, sample)
  await refsWorkflow(page, sample)
  await localTransport(page)
  const processes = JSON.parse(await native('sample', ['-AppId', String(round.app.pid)]))
  assert.ok(processes.some(item => /webview/i.test(item.Name)))
  console.log(JSON.stringify({ hunksMs, privateBytes: processes.reduce((sum, item) => sum + item.WorkingSetPrivate, 0) }))
  await close(round)
} finally {
  await cleanup()
}
