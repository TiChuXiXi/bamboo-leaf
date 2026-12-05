// Verify automatic disk writes and crash recovery through the Windows release's real editor and Git worktree.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, click, edit, launch, native, pause, tracked, until, waitText } from './desktop-harness.mjs'
import { clickSelector, git, invoke } from './m6-harness.mjs'

const fixtureParent = process.env.BAMBOOLEAF_AUTOSAVE_FIXTURES ?? tmpdir()
const workspace = await mkdtemp(join(fixtureParent, 'bambooleaf-autosave-git-'))
const profile = await mkdtemp(join(fixtureParent, 'bambooleaf-autosave-profile-'))
const widePath = join(workspace, 'encoded.txt')
const livePath = join(workspace, 'live.txt')
const mixedPath = join(workspace, 'mixed.txt')
const bom = Buffer.from([0xff, 0xfe])
const measurements = {}

/** Returns a genuine UTF-16LE file with its BOM and supplied line endings. */
const utf16 = text => Buffer.concat([bom, Buffer.from(text, 'utf16le')])

/** Opens the file from the actual project tree and waits for the editor to show that document. */
async function openFile(page, path, text) {
  // Layout restoration can select a different tab while the native workspace is still starting.
  await until('workspace ready', () => page.evaluate('!!document.querySelector(\'[aria-label="选择分支"]\')'))
  await until(path + ' open', () => page.evaluate(`(() => {
    const name = ${JSON.stringify(path)}
    const active = document.querySelector('.editor-tab.active .file-name')
    if (active?.textContent === name) {
      return document.querySelector('.cm-content')?.textContent.includes(${JSON.stringify(text)})
    }
    const tab = [...document.querySelectorAll('.editor-tab .file-name')].find(item => item.textContent === name)
    const tree = [...document.querySelectorAll('.project-tree .n-tree-node-content__text')].find(item => item.textContent === name)
    const target = tab ?? tree
    target?.click()
    return false
  })()`))
}

/** Ends just the fixture process without a close message so the next app launch exercises crash recovery. */
async function interrupt(round) {
  assert.ok(round.app.kill(), 'force exit applied to the owned app')
  await until('interrupted application exited', () => round.app.exitCode !== null || round.app.signalCode !== null)
  round.page.close()
  tracked.delete(round.app)
}

try {
  await git(workspace, 'init', '-q', '-b', 'main', '--template=')
  await writeFile(widePath, utf16('第一行\r\n第二行\r\n'))
  await writeFile(livePath, 'on disk\n')
  await writeFile(mixedPath, 'one\r\ntwo\nthree\r\n')
  await git(workspace, 'add', '--', 'encoded.txt', 'live.txt', 'mixed.txt')
  await git(workspace, '-c', 'user.name=Auto Save Test', '-c', 'user.email=autosave@example.invalid', 'commit', '-qm', 'Seed editor files')

  let round = await launch(workspace, 'auto-save', { profile })
  await openFile(round.page, 'encoded.txt', '第一行')
  assert.equal(await round.page.evaluate('document.querySelector(".editor-command-actions").innerText.includes("保存")'), false)
  const inputTime = performance.now()
  await edit(round.page, '自动保存\n保留格式\n')
  await until('automatic UTF-16LE disk bytes', async () => (await readFile(widePath)).equals(utf16('自动保存\r\n保留格式\r\n')))
  measurements.saveMs = Math.round(performance.now() - inputTime)
  assert.equal(await git(workspace, 'diff', '--cached', '--name-only'), '')
  console.log('PASS automatic write without a save command, UTF-16LE BOM and CRLF preserved, Git index unchanged')

  // Trusted edits continue inside the idle delay so only the maximum-wait deadline can save during this burst.
  await round.page.evaluate('document.querySelector(".cm-content").focus()')
  for (let index = 0; index < 11; index++) {
    await round.page.send('Input.insertText', { text: 'burst-' + index + ' ' })
    await pause(275)
  }
  assert.ok((await readFile(widePath)).subarray(2).toString('utf16le').includes('burst-0'), 'continuous editing reached disk before it went idle')
  await until('newest text reached disk', async () => (await readFile(widePath)).subarray(2).toString('utf16le').includes('burst-10'))
  console.log('PASS continuous typing reaches disk and the newest edit is retained')

  await openFile(round.page, 'mixed.txt', 'one')
  await edit(round.page, '混合换行保留草稿')
  await waitText(round.page, '自动保存失败')
  assert.equal(await readFile(mixedPath, 'utf8'), 'one\r\ntwo\nthree\r\n')
  await until('ambiguous line ending draft persists', async () =>
    (await invoke(round.page, 'recover_drafts')).some(draft => draft.path === 'mixed.txt' && draft.text.includes('混合换行保留草稿')))
  console.log('PASS unresolved mixed line endings leave disk bytes intact and retain a recoverable draft')

  await openFile(round.page, 'live.txt', 'on disk')
  await edit(round.page, '保留我的本地内容')
  await writeFile(livePath, 'external version\n')
  await waitText(round.page, '磁盘内容已修改')
  await until('conflicting edit durably recorded', async () =>
    (await invoke(round.page, 'recover_drafts')).some(draft => draft.path === 'live.txt' && draft.text.includes('保留我的本地内容')))
  assert.equal(await readFile(livePath, 'utf8'), 'external version\n')
  await interrupt(round)

  round = await launch(workspace, 'auto-save-crash-reopen', { profile })
  await openFile(round.page, 'live.txt', '保留我的本地内容')
  await waitText(round.page, '磁盘内容已修改')
  assert.equal(await readFile(livePath, 'utf8'), 'external version\n')
  await openFile(round.page, 'mixed.txt', '混合换行保留草稿')
  console.log('PASS hard process exit and reopen restore both editors; external version remains unchanged')

  // Normal closure with a conflict asks whether to exit and retains the same drafts.
  await native('close', ['-AppId', String(round.app.pid)])
  await waitText(round.page, '恢复草稿已保留')
  await click(round.page, '确认', '.n-dialog button')
  await until('normal exit retained drafts', () => round.app.exitCode !== null)
  assert.equal(round.app.exitCode, 0)
  round.page.close()
  tracked.delete(round.app)

  // Reopening demonstrates that confirming window close did not discard the conflict buffer.
  round = await launch(workspace, 'auto-save-normal-reopen', { profile })
  await openFile(round.page, 'live.txt', '保留我的本地内容')
  await waitText(round.page, '磁盘内容已修改')
  // Wait beyond auto-save's idle deadline to catch a reset conflict baseline on a second reopen.
  await pause(1000)
  assert.equal(await readFile(livePath, 'utf8'), 'external version\n')
  await click(round.page, '重载磁盘内容')
  await click(round.page, '确认', '.n-dialog button')
  await until('external file restored after explicit discard', () => round.page.evaluate('document.querySelector(".cm-content")?.textContent.includes("external version")'))
  // Discard the intentionally unresolved mixed-line draft to finish the isolated window normally.
  await clickSelector(round.page, '[aria-label="关闭 mixed.txt"]')
  await click(round.page, '确认', '.n-dialog button')
  await until('all fixture tabs clean', () => round.page.evaluate('!document.querySelector(".unsaved-dot")'))

  await openFile(round.page, 'encoded.txt', '自动保存')
  await edit(round.page, '关闭时完成写入\n')
  await clickSelector(round.page, 'button[aria-label="关闭窗口"]')
  await until('close flushed the pending file', () => round.app.exitCode !== null)
  assert.equal(round.app.exitCode, 0)
  round.page.close()
  tracked.delete(round.app)
  assert.deepEqual(await readFile(widePath), utf16('关闭时完成写入\r\n'))
  console.log('PASS normal close flushes eligible pending edits; conflicts are recoverable after a confirmed close')
  const output = process.env.BAMBOOLEAF_SCROLL_ARTIFACTS
  if (output) {
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'autosave.json'), JSON.stringify(measurements, null, 2) + '\n')
  }
  console.log(JSON.stringify(measurements))
} finally { await cleanup() }
