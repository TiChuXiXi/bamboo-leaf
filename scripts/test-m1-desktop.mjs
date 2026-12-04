// Verify the release editor, external changes, search and recovery in isolated M1 fixtures.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { native, pause, until, launch, waitText, click, clickMenu, edit, close, tracked, cleanup } from './desktop-harness.mjs'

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
  await page.evaluate('document.querySelector("button[aria-label=搜索项目面板]").click()')
  await until('project search', () => page.evaluate('!!document.querySelector(".search-query input[placeholder=搜索项目]")'))
  await page.evaluate('document.querySelector(".search-query input[placeholder=搜索项目]").focus()')
  await page.send('Input.insertText', { text: '中文工作台' })
  const searching = performance.now()
  await click(page, '搜索', '.search-query button')
  await until('real ripgrep result', () => page.evaluate('document.querySelector(".search-results")?.innerText.includes("UTF-8 中文.txt")'))
  timings.searchMs = performance.now() - searching
  await page.evaluate('document.querySelector(".search-results button").click()')
  await until('opened search hit', () => page.evaluate('window.getSelection()?.toString()==="中文工作台"'))
  await clickMenu(page, 'button[aria-label="项目菜单"]', '深色主题')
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
    'document.querySelector(".welcome-rows")?.innerText.includes(' + JSON.stringify(fixture.Ordinary) + ')',
  ))
  await until('open recent project', () => round.page.evaluate('(() => { const item = [...document.querySelectorAll(".welcome-project")].find(node => node.title === '
    + JSON.stringify(fixture.Ordinary) + '); if (!item) return false; item.dispatchEvent(new MouseEvent("dblclick",{bubbles:true})); return true })()'))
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
    'document.querySelector(".cm-content")?.innerText.includes("异常退出恢复样本") && document.querySelector(".tab-bar [aria-label=未保存]")',
  ))
  await click(round.page, '保存')
  await until('saved recovered text', async () =>
    (await readFile(join(fixture.Ordinary, 'UTF-8 中文.txt'), 'utf8')).includes('异常退出恢复样本'))
  await close(round)
  console.log('PASS dirty crash recovery, explicit disk save and normal close')
} finally {
  await cleanup()
}
