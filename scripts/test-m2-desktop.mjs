// Exercise the M2 Windows release against a temporary Git worktree, bare origin and second clone.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { launch, native, until, waitText, click, clickMenu, close, cleanup } from './desktop-harness.mjs'

const exec = promisify(execFile)

/** Executes a structured Git command entirely inside the isolated fixture. */
async function git(cwd, ...args) {
  const { stdout } = await exec('git.exe', args, {
    cwd, encoding: 'utf8', timeout: 30000, windowsHide: true,
  })
  return stdout.trimEnd()
}

/** Clicks a visible control for one path within the intended Git change group. */
async function rowButton(page, group, path, selector) {
  const expression = '(() => { const h=' + JSON.stringify(group)
    + ', p=' + JSON.stringify(path) + ', s=' + JSON.stringify(selector)
    + ';const section=[...document.querySelectorAll(".git-group")].find(node=>node.querySelector("h3 button")?.innerText.startsWith(h+" "));'
    + 'const row=[...(section?.querySelectorAll(".git-row")??[])].find(node=>node.querySelector(".file-name")?.innerText===p);'
    + 'const control=row?.querySelector(s); if (!control || control.disabled) return false; control.click(); return true })()'
  await until(group + ' ' + path, () => page.evaluate(expression))
}

/** Returns the current real Git fixture state after assertions about displayed and staged contents. */
async function exercise() {
  const base = await mkdtemp(join(tmpdir(), 'code-workspace-m2-'))
  const project = join(base, '源 仓库')
  const origin = join(base, 'origin.git')
  const clone = join(base, '核对 副本')
  const oldPath = 'A 中文.txt'
  const newPath = 'B 工作区.txt'
  await mkdir(project)
  await mkdir(origin)
  await git(project, 'init', '--quiet', '--template=', '-b', 'main')
  await git(origin, 'init', '--quiet', '--bare', '--template=', '-b', 'main')
  await git(project, 'config', 'user.name', 'Workspace Fixture')
  await git(project, 'config', 'user.email', 'workspace-fixture@example.invalid')
  await git(project, 'config', 'commit.gpgSign', 'false')
  await git(project, 'config', 'core.autocrlf', 'false')
  await git(project, 'remote', 'add', 'origin', origin)
  await writeFile(join(project, oldPath), 'HEAD 初始\n')
  await git(project, 'add', '--', oldPath)
  await git(project, 'commit', '-qm', 'initial fixture')
  await git(project, 'push', '-u', 'origin', 'main')
  const originalHead = await git(project, 'rev-parse', 'HEAD')
  await writeFile(join(project, oldPath), 'INDEX 已暂存\n')
  await git(project, 'add', '--', oldPath)
  await writeFile(join(project, oldPath), 'WORKING 未暂存\n')
  await writeFile(join(project, newPath), 'NEW 待提交\n')

  const round = await launch(project, 'm2', { profile: base })
  const { page } = round
  await until('Git button', () => page.evaluate('!!document.querySelector("button[aria-label=\\"Git 变更\\"]")'))
  await page.evaluate('document.querySelector("button[aria-label=\\"Git 变更\\"]").click()')
  await clickMenu(page, 'button[aria-label="更多变更操作"]', '显示暂存区')
  await waitText(page, '未暂存 1')
  await waitText(page, '已暂存 1')
  await waitText(page, '未跟踪 1')
  const started = performance.now()
  await rowButton(page, '未暂存', oldPath, 'button.git-file')
  await until('Working Tree compared with Index', () => page.evaluate(
    'document.querySelector(".git-diff-host")?.innerText.includes("WORKING 未暂存")'
    + ' && document.querySelector(".git-diff-host")?.innerText.includes("INDEX 已暂存")',
  ))
  const diffMs = performance.now() - started
  await rowButton(page, '已暂存', oldPath, 'button.git-file')
  await until('Index compared with HEAD', () => page.evaluate(
    'document.querySelector(".git-diff-host")?.innerText.includes("HEAD 初始")'
    + ' && document.querySelector(".git-diff-host")?.innerText.includes("INDEX 已暂存")'
    + ' && !document.querySelector(".git-diff-host")?.innerText.includes("WORKING 未暂存")',
  ))
  await click(page, '统一', '.diff-view-toggle button')
  await until('unified merge comparison', () => page.evaluate('document.querySelectorAll(".git-diff-host .cm-editor").length === 1'))
  const processTree = JSON.parse(await native('sample', ['-AppId', String(round.app.pid)]))
  assert.ok(processTree.some(item => /webview/i.test(item.Name)), 'resource sample includes WebView2')
  const privateBytes = processTree.reduce((sum, item) => sum + item.WorkingSetPrivate, 0)
  console.log('PASS Windows release displayed separate Git versions and switched Merge layouts')
  await page.evaluate('document.querySelector(\'[aria-label="关闭 Diff"]\').click()')

  await rowButton(page, '未跟踪', newPath, 'button[aria-label=暂存文件]')
  await waitText(page, '已暂存 2')
  await rowButton(page, '已暂存', newPath, '.n-checkbox')
  await page.evaluate('document.querySelector(".git-panel input[placeholder=提交说明]").focus()')
  await page.send('Input.insertText', { text: 'M2 desktop fixture' })
  await click(page, '提交')
  await waitText(page, '请复核全部暂存文件')
  assert.equal(await git(project, 'rev-parse', 'HEAD'), originalHead)
  const prepared = await git(project, '-c', 'core.quotePath=false', 'diff', '--cached', '--name-only')
  assert.deepEqual(prepared.split(/\r?\n/), [oldPath, newPath])
  await click(page, '正文与提交选项', '.git-panel summary')
  await click(page, '全选暂存')
  await click(page, '提交并推送')
  try {
    await until('commit confirmation includes both files', () => page.evaluate(
      '(() => { const dialog = document.querySelector(".n-dialog") ?? document.querySelector("[role=dialog]");'
      + 'return dialog?.innerText.includes("A 中文.txt") && dialog.innerText.includes("B 工作区.txt") })()',
    ))
  } catch (error) {
    console.error(await page.evaluate('document.body.innerText.slice(0, 1800)'))
    throw error
  }
  await click(page, '确认')
  await waitText(page, '推送成功', true)
  await git(base, '-c', 'core.autocrlf=false', 'clone', '--quiet', origin, clone)
  assert.equal(await git(clone, 'show', 'HEAD:' + oldPath), 'INDEX 已暂存')
  assert.equal(await git(clone, 'show', 'HEAD:' + newPath), 'NEW 待提交')
  assert.equal((await readFile(join(project, oldPath), 'utf8')).trim(), 'WORKING 未暂存')
  console.log('PASS explicit complete-index confirmation, real commit and push, second clone verification')

  // Stage outside the application and require the Git watcher to refresh the panel.
  await git(project, 'add', '--', oldPath)
  await waitText(page, '已暂存 1')
  await waitText(page, '未暂存 0')
  console.log('PASS external index update refreshed the Windows workbench')
  console.log(JSON.stringify({ diffMs, privateBytes, worktreeFiles: 2 }))
  await close(round)
}

try {
  await exercise()
} finally {
  await cleanup()
}
