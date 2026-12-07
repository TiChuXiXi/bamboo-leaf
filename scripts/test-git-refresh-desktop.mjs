// Verify passive and manual worktree refresh against actual Windows filesystem and Git state.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { cleanup, clickMenu, close, launch, pause, until } from './desktop-harness.mjs'

const exec = promisify(execFile)
const buttonSelector = 'button[aria-label="刷新 Git"]'

/** Creates and exercises an isolated repository, reports assertions to stdout, and closes its window. */
async function exercise() {
  const base = await mkdtemp(join(tmpdir(), 'bambooleaf-git-refresh-'))
  const repository = join(base, 'repository')
  const profile = join(base, 'profile')
  // The native settings override validates that its directory already exists.
  await Promise.all([mkdir(repository), mkdir(profile)])
  await exec('git.exe', ['init', '--quiet', '--template=', '-b', 'main'], { cwd: repository, timeout: 10000 })
  await writeFile(join(repository, '.gitignore'), 'events.log\n')

  const round = await launch(repository, 'git-refresh', { profile })
  const { page } = round
  await until('Git changes panel', () => page.evaluate(`(() => {
    const button = document.querySelector('button[aria-label="Git 变更"]')
    if (!button) return false
    button.click()
    return true
  })()`))
  await until('initial status', () => page.evaluate(`!!document.querySelector('.git-panel .git-groups')
    && !document.querySelector('${buttonSelector}').classList.contains('n-button--loading')`))
  // The sidebar starts at its change groups after the repository and filter controls.
  assert.equal(await page.evaluate(`!!document.querySelector('.git-panel .git-head')`), false)
  await pause(850)
  await page.evaluate(`(() => {
    // Count busy intervals even when a Git read begins and ends between CDP samples.
    const button = document.querySelector('${buttonSelector}')
    const spinner = { count: 0, busy: false }
    const observer = new MutationObserver(records => {
      const classes = records.map(record => record.oldValue ?? '').concat(button.className)
      for (const value of classes) {
        const busy = value.split(/\\s+/).includes('n-button--loading')
        if (busy && !spinner.busy) spinner.count++
        spinner.busy = busy
      }
    })
    observer.observe(button, { attributes: true, attributeFilter: ['class'], attributeOldValue: true })
    window.refreshAudit = spinner
  })()`)

  const externalPath = 'external-change.txt'
  let fileAppearedDuringWrites = false
  for (let n = 0; n < 12; n++) {
    await writeFile(join(repository, 'events.log'), 'background activity ' + n)
    if (n === 2) await writeFile(join(repository, externalPath), 'real worktree change\n')
    await pause(360)
    fileAppearedDuringWrites ||= await page.evaluate(`[...document.querySelectorAll('.git-panel .file-name')]
      .some(node => node.textContent === '${externalPath}')`)
  }
  // Also exercise the coalesced update at the tail of a dense burst of notifications.
  const burstPath = 'burst-result.txt'
  for (let n = 0; n < 20; n++) {
    await writeFile(join(repository, 'events.log'), 'rapid write ' + n)
    await pause(20)
  }
  await writeFile(join(repository, burstPath), 'last change in burst\n')
  await until('last file in rapid write burst', () => page.evaluate(`[...document.querySelectorAll('.git-panel .file-name')]
    .some(node => node.textContent === '${burstPath}')`))

  await clickMenu(page, 'button[aria-label="更多变更操作"]', '显示忽略项')
  await until('ignored file appears without the refresh button', () => page.evaluate(`[...document.querySelectorAll('.git-panel .file-name')]
    .some(node => node.textContent === 'events.log')`))
  const automatic = await page.evaluate('window.refreshAudit.count')
  console.log(JSON.stringify({ automaticSpinnerStarts: automatic, fileAppearedDuringWrites, burstResultVisible: true, ignoredFileVisible: true }))
  assert.equal(automatic, 0, 'only the manual refresh button should display the spinner')
  assert.equal(fileAppearedDuringWrites, true, 'automatic refresh should still pick up changes during sustained writes')

  await page.evaluate(`document.querySelector('${buttonSelector}').click()`)
  await until('manual refresh begins and stops', () => page.evaluate('window.refreshAudit.count === 1 && !window.refreshAudit.busy'))
  console.log(JSON.stringify({ manualSpinnerStarts: 1, manualSpinnerStopped: true }))
  await close(round)
}

try {
  await exercise()
} finally {
  await cleanup()
}
