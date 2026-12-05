// Capture the BambooLeaf Git workflow against an isolated real Git worktree, bare remote and second clone.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { click, clickMenu, close, cleanup, launch, runtime, until } from './desktop-harness.mjs'

const exec = promisify(execFile)
const phase = process.argv[2] ?? 'g0'
const output = join(runtime, 'artifacts', 'git-ux', phase)

/** Executes Git in the specified isolated folder and returns its textual output. */
async function git(cwd, ...args) {
  const { stdout } = await exec('git.exe', args, { cwd, windowsHide: true, timeout: 30000 })
  return stdout.trim()
}

/** Creates the scenario's private repositories and returns their paths and known commit IDs. */
async function fixture() {
  const home = await mkdtemp(join(tmpdir(), 'bambooleaf-gux-'))
  const local = join(home, 'worktree')
  const remote = join(home, 'remote.git')
  const peer = join(home, 'second-clone')
  await mkdir(local)
  await git(local, 'init', '-q', '-b', 'main', '--template=')
  await git(local, 'config', 'user.name', 'Git UX Tester')
  await git(local, 'config', 'user.email', 'git-ux@example.invalid')
  await git(local, 'config', 'commit.gpgsign', 'false')
  await git(local, 'config', 'core.autocrlf', 'false')
  await mkdir(join(local, 'src'))
  await writeFile(join(local, 'src', 'editor.txt'), 'baseline\nline two\nline three\n')
  await writeFile(join(local, 'notes.txt'), 'initial notes\n')
  await git(local, 'add', '.')
  await git(local, 'commit', '-qm', 'Initial workspace')
  const root = await git(local, 'rev-parse', 'HEAD')
  await git(local, 'branch', 'feature/editor')
  await git(local, 'branch', 'release/next')
  await writeFile(join(local, 'src', 'editor.txt'), 'main branch\nline two\nline three\n')
  await git(local, 'commit', '-qam', 'Improve the editor')
  await git(local, 'switch', 'feature/editor')
  await writeFile(join(local, 'feature.txt'), 'feature\n')
  await git(local, 'add', 'feature.txt')
  await git(local, 'commit', '-qm', 'Add feature documentation')
  await git(local, 'switch', 'release/next')
  await writeFile(join(local, 'release.txt'), 'release notes\n')
  await git(local, 'add', 'release.txt')
  await git(local, 'commit', '-qm', 'Prepare the next release')
  await git(local, 'switch', 'main')
  await git(local, 'merge', '-q', '--no-ff', '-m', 'Integrate feature and release branches', 'feature/editor', 'release/next')
  const merge = await git(local, 'rev-parse', 'HEAD')
  await git(local, 'tag', '-a', 'v1.0', '-m', 'Release baseline', root)
  await git(local, 'init', '-q', '--bare', '-b', 'main', remote)
  await git(local, 'remote', 'add', 'origin', remote)
  await git(local, 'push', '-qu', 'origin', 'main', 'feature/editor', 'release/next', '--tags')
  await git(local, 'remote', 'set-head', 'origin', 'main')
  await git(local, '-c', 'core.autocrlf=false', 'clone', '-q', remote, peer)
  await writeFile(join(local, 'notes.txt'), 'edited notes\n')
  await writeFile(join(local, 'scratch.txt'), 'keep this local\n')
  return { local, remote, peer, root, merge, profile: home }
}

/** Clicks the fixture's visible control selected by its accessibility label or stable selector. */
async function select(page, selector) {
  await until(selector, () => page.evaluate(`(() => {
    const item = document.querySelector(${JSON.stringify(selector)})
    if (!item || item.disabled || !item.getClientRects().length) return false
    item.click()
    return true
  })()`))
}

/** Captures the current desktop WebView in the phase evidence directory. */
async function capture(page, name) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
  await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'))
}

/** Reads the currently rendered commit IDs from the virtualized row controls. */
function visibleCommits(page) {
  return page.evaluate('[...document.querySelectorAll(".history-row")].map(row => row.dataset.commit)')
}

/** Opens Git history and verifies its displayed commits against Git in the same repository. */
async function historyBaseline(page, data) {
  const args = ['--branches', '--remotes', '--tags', 'HEAD']
  const expected = (await git(data.local, 'log', '--topo-order', '--format=%H', ...args)).split(/\r?\n/)
  const parents = await git(data.local, 'log', '--topo-order', '--format=%H %P', ...args)
  const refs = await git(data.local, 'symbolic-ref', 'HEAD')
  const graph = await git(data.local, 'log', '--all', '--graph', '--decorate', '--oneline', '--topo-order')
  assert.equal((await git(data.local, 'show', '-s', '--format=%P', data.merge)).split(' ').length, 3)
  await select(page, 'button[aria-label="Git 历史"]')
  await until('same worktree history', async () => (await visibleCommits(page)).length === expected.length)
  assert.deepEqual(await visibleCommits(page), expected)
  const pixels = await page.evaluate(`(() => {
    const canvas = document.querySelector('.history-canvas')
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const columns = new Set()
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i]) columns.add(Math.floor((i - 3) / 4) % canvas.width)
    }
    return [...columns]
  })()`)
  assert.ok(pixels.length > 12, 'real branches occupy more than a single graph lane')
  await writeFile(join(output, 'git-cli.txt'), [
    await git(data.local, 'rev-parse', '--show-toplevel'), refs, await git(data.local, 'show-ref', '--head'),
    parents, graph, 'UI commit IDs: ' + JSON.stringify(await visibleCommits(page)),
    'Painted graph columns: ' + JSON.stringify(pixels),
    'Path src/editor.txt: ' + await git(data.local, 'log', '--full-history', '--format=%H', ...args, '--', 'src/editor.txt'),
  ].join('\n\n') + '\n')
  await capture(page, 'history')
}

/** Records the unmodified release controls for comparison with the redesigned workbench. */
async function baseline(page) {
  await select(page, 'button[aria-label="筛选"]')
  await capture(page, 'history-filters')
  await select(page, 'button[aria-label="分支与同步"]')
  await until('old branch menu', () => page.evaluate('document.body.innerText.includes("高级 Git")'))
  await capture(page, 'old-branch-menu')
  await click(page, '管理远程仓库', '.n-dropdown-option-body__label')
  await until('mixed remote window', () => page.evaluate('!!document.querySelector(".n-modal")'))
  await capture(page, 'old-remote-window')
}

/** Starts and closes only the temporary desktop session and records phase-specific evidence. */
async function main() {
  await mkdir(output, { recursive: true })
  const data = await fixture()
  const round = await launch(data.local, 'git-ux-' + phase, { profile: data.profile })
  const { page } = round
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 960, deviceScaleFactor: 1, mobile: false })
  await click(page, 'notes.txt', '.n-tree-node-content__text')
  await historyBaseline(page, data)
  if (phase === 'g0') await baseline(page)
  await close(round)
  console.log(JSON.stringify({ phase, output, merge: data.merge, worktree: data.local }))
}

try { await main() } finally { await cleanup() }
