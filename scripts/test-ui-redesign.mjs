// Capture the same fixture-driven workbench scenarios before and after the layout changes.
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { cleanup, click, close, edit, launch, native, pause, tracked, until, waitText } from './desktop-harness.mjs'
import { clickSelector, git, input, invoke, sample } from './m6-harness.mjs'

const verify = process.argv.includes('--verify')
const workflow = process.argv.includes('--workflow')
const idleSample = process.argv.includes('--idle')
const selectionOnly = process.argv.includes('--selection')
const gutterOnly = process.argv.includes('--gutter')
const settingsOnly = process.argv.includes('--settings')
const clientCaption = process.argv.includes('--caption-client')
const captionOnly = clientCaption || process.argv.includes('--caption')
const output = process.argv.find((value, index) => index > 1 && !value.startsWith('--'))
if (!output) throw Error('Provide an output directory for screenshots and measurements.')
await mkdir(output, { recursive: true })

// The design workflow opens a representative real file while the long-line baseline stays reproducible.
const sourcePath = 'src/main/java/com/bambooleaf/web/UserService.java'
const javaSource = `package com.bambooleaf.web;

import java.util.List;
import java.util.Optional;

// Looks up enabled accounts by their display name.
public final class UserService {
    private final UserRepository users;

    public UserService(UserRepository users) {
        this.users = users;
    }

    public Optional<User> findByAccount(String account) {
        return users.findByAccount(account);
    }

    public List<User> listActiveUsers() {
        return users.findAll().stream()
                .filter(User::active)
                .toList();
    }
}
`

/** Creates a private application profile and Git fixture. Returns both paths and the merge parent IDs. */
async function fixture() {
  const base = await mkdtemp(join(tmpdir(), 'bambooleaf-ui-'))
  const root = join(base, workflow ? 'BambooLeaf Sample' : 'worktree')
  const profile = join(base, 'profile')
  const remote = join(base, 'remote.git')
  await Promise.all([mkdir(root), mkdir(profile), mkdir(remote)])
  await git(root, 'init', '-q', '--template=', '-b', 'main')
  await git(root, 'config', 'user.name', 'BambooLeaf Fixture')
  await git(root, 'config', 'user.email', 'fixture@example.test')
  const line = '长行内容 '.repeat(240)
  await writeFile(join(root, 'Long.md'), '# Before\n' + line + '\n')
  if (gutterOnly) {
    // Real TypeScript folds near the top and beside a four-digit line number exercise both lanes.
    const lines = ['function firstFold() {', '  return 11', '}',
      ...Array.from({ length: 1000 }, (_, index) => '// Fixture line ' + (index + 1)),
      'function lastFold() {', '  return 19', '}', '']
    await writeFile(join(root, 'GutterFixture.ts'), lines.join('\n'))
  }
  await writeFile(join(root, 'legacy.txt'), Buffer.from([0xff, 0xfe, 0x2d, 0x4e, 0x0d, 0, 0x0a, 0]))
  const deep = join(root, 'a-very-long-folder-name-for-the-project-tree', 'deeper-project-folder')
  await mkdir(deep, { recursive: true })
  await writeFile(join(deep, 'a-very-long-name-for-project-navigation.txt'), 'fixture\n')
  if (workflow) {
    await mkdir(dirname(join(root, sourcePath)), { recursive: true })
    await writeFile(join(root, sourcePath), javaSource)
    // Real directories and files exercise file-type and folder-role icons in the desktop tree.
    for (const [path, content] of [
      ['README.md', '# BambooLeaf Sample\n\nLocal design verification project.\n'],
      ['config/editor.json', '{ "indent": 4 }\n'],
      ['src/main/java/com/bambooleaf/web/model/Account.java', '// Local model fixture.\nrecord Account(String name) {}\n'],
      ['src/main/java/com/bambooleaf/web/repository/UserRepository.java', '// Local repository fixture.\ninterface UserRepository {}\n'],
      ['assets/mark.svg', '<!-- Local image fixture. --><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4"/></svg>\n'],
      ['test/accounts.test.ts', '// This fixture documents the expected account shape.\nexport const sampleAccount = { name: "Demo" }\n'],
      ['index.vue', '<!-- Local Vue view fixture. -->\n<template><main>BambooLeaf</main></template>\n'],
      ['project.ts', '// Shared project name fixture.\nexport const project = "BambooLeaf"\n'],
    ]) {
      const target = join(root, path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, content)
    }
  }
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'Linear root')
  if (workflow) {
    // These real commits fill the virtual graph and leave the later merge parent test unchanged.
    for (const subject of ['记录本地开发约定', '整理用户服务入口', '添加工作台验收说明', '核对服务配置项']) {
      await git(root, 'commit', '--allow-empty', '-qm', subject)
    }
    await git(root, 'tag', 'v0.2.0')
  }
  await git(root, 'switch', '-qc', 'feature')
  await writeFile(join(root, 'feature.txt'), 'feature\n')
  if (workflow) await writeFile(join(root, 'application.yml'), 'spring:\n  application:\n    name: bamboo-sample\n')
  await git(root, 'add', '.')
  await git(root, 'commit', '-qm', 'Feature commit')
  await git(root, 'switch', '-q', 'main')
  await git(root, 'commit', '--allow-empty', '-qm', 'Main commit')
  const mergeMessage = workflow ? 'Merge feature\n\n合入应用配置与工作区示例。主分支保留原有账户处理逻辑，便于逐个核对文件。' : 'Merge feature'
  await git(root, 'merge', '--no-ff', '-qm', mergeMessage, 'feature')
  await git(remote, 'init', '--bare', '-q')
  await git(root, 'remote', 'add', 'origin', remote)
  await git(root, 'push', '-qu', 'origin', 'main')
  await writeFile(join(root, 'stash-note.txt'), 'Stashed sample\n')
  await git(root, 'stash', 'push', '-qu', '-m', 'UI fixture stash')
  await writeFile(join(root, 'Long.md'), '# Staged\n' + line + ' staged\n')
  await git(root, 'add', 'Long.md')
  await writeFile(join(root, 'Long.md'), '# Working\n' + line + ' working\n')
  if (workflow) {
    const change = 'if (account == null || account.isBlank()) {\n            return Optional.empty();\n        }\n        return users.findByAccount(account.trim());'
    await writeFile(join(root, sourcePath), javaSource.replace('return users.findByAccount(account);', change))
    await writeFile(join(root, 'application.yml'), 'spring:\n  application:\n    name: bamboo-desktop\n')
    await writeFile(join(root, 'local-overrides.json'), '{ "preview": true }\n')
  }
  return { root, profile, parents: (await git(root, 'show', '-s', '--format=%P', 'HEAD')).split(' ') }
}

/** Captures viewport, scroll owners and a screenshot of the current test view. */
async function capture(page, name) {
  const values = await page.evaluate(`(() => {
    const metrics = node => {
      const rect = node.getBoundingClientRect()
      return { width: Math.round(rect.width), height: Math.round(rect.height),
        scrollX: node.scrollWidth - node.clientWidth, scrollY: node.scrollHeight - node.clientHeight,
        bottom: Math.round(rect.bottom) }
    }
    const selectors = ['.main', '.n-split-pane-1, .n-split-pane-2', '.git-diff-host', '.cm-scroller', '.history-scroll',
      '.history-details', '.appearance-dialog', '.settings-fields', '.appearance-footer']
    return { viewport: [innerWidth, innerHeight], ratio: devicePixelRatio, root: metrics(document.scrollingElement),
      // Hidden settings stay mounted but have no displayed scroll or footer bounds.
      panels: Object.fromEntries(selectors.map(selector => [selector,
        [...document.querySelectorAll(selector)].filter(node => node.getClientRects().length).map(metrics)])) }
  })()`)
  const screenshot = await page.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(join(output, name + '.png'), Buffer.from(screenshot.data, 'base64'))
  if (verify) {
    assert.ok(values.root.scrollX <= 1 && values.root.scrollY <= 1, JSON.stringify(values))
    const controls = values.panels['.appearance-footer']
    if (controls.length) assert.ok(controls.every(row => row.bottom <= values.viewport[1] && row.height > 0))
  }
  return values
}

/** Opens a visible dropdown entry and returns when the matching action receives the click. */
async function menu(page, label) {
  await click(page, label, '.n-dropdown-option-body__label')
}

/** Opens a plain file from its real tree entry. */
async function openFile(page, name) {
  await click(page, name, '.n-tree-node-content__text')
  await until('editable document', () => page.evaluate('!!document.querySelector(".cm-content[contenteditable=true]")'))
}

/** Changes the viewport and waits for ResizeObserver-driven layouts before inspecting it. */
async function viewport(page, width, height, deviceScaleFactor = 1) {
  await page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
  await until('requested viewport', () => page.evaluate('innerWidth === ' + width + ' && innerHeight === ' + height))
  await pause(165)
}

/** Sends one actual pointer drag in this WebView, without moving the Windows desktop pointer. */
async function drag(page, selector, deltaX, deltaY) {
  const [x, y] = await page.evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
    return [Math.round((rect.left + rect.right) / 2), Math.round((rect.top + rect.bottom) / 2)]
  })()`)
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: x + deltaX, y: y + deltaY })
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: x + deltaX, y: y + deltaY })
}

/** Sends a physical-style key pair through the WebView, including the supplied modifier mask. */
async function pressKey(page, key, windowsVirtualKeyCode, modifiers = 0) {
  const event = { key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key, windowsVirtualKeyCode, modifiers }
  await page.send('Input.dispatchKeyEvent', { ...event, type: 'rawKeyDown' })
  await page.send('Input.dispatchKeyEvent', { ...event, type: 'keyUp' })
}

/** Verifies that real pointer drags leave UI text alone and that intentional text selection still works. */
async function verifyTextSelection(page) {
  await viewport(page, 1660, 960)
  await openFile(page, 'Long.md')
  await clickSelector(page, '[aria-label="工作台设置"]')
  await waitText(page, '外观与主题')
  await click(page, '深色', '.theme-card')
  await until('the workbench uses the live dark theme', () => page.evaluate(
    'document.querySelector(".workbench").style.getPropertyValue("--background") === "#15202b"',
  ))
  const selectedText = () => page.evaluate('getSelection().toString()')
  await drag(page, '.settings-section-heading h2', 165, 64)
  const draggedText = await selectedText()
  if (draggedText) await capture(page, 'native-selection-baseline')
  assert.equal(draggedText, '', 'dragging across settings text must not start a browser selection')

  // The palette is teleported to body and must still update the live accent with the mouse held down.
  await clickSelector(page, '.appearance-fields [aria-label="主题色"]')
  await until('color palette opens', () => page.evaluate(
    '!!document.querySelector(".n-color-picker-pallete")?.getClientRects().length',
  ))
  const accent = () => page.evaluate('document.querySelector(".workbench").style.getPropertyValue("--accent")')
  const previousAccent = await accent()
  await drag(page, '.n-color-picker-pallete', 355, -40)
  await until('palette drag updates the live theme', async () => (await accent()) !== previousAccent)
  assert.equal(await selectedText(), '', 'dragging the color palette must not select settings text')
  await pause(180)
  await capture(page, 'palette-drag')

  // A real textbox keeps its native selection, including fields in a teleported popup.
  await page.evaluate('document.querySelector(".n-color-picker-panel input")?.focus()')
  await pressKey(page, 'a', 65, 2)
  assert.equal(await page.evaluate(`(() => {
    const field = document.activeElement
    return field?.matches('.n-color-picker-panel input') && field.selectionStart === 0 &&
      field.selectionEnd === field.value.length && field.value.length > 0
  })()`), true, 'the HEX field remains selectable')

  await click(page, '取消', '.appearance-footer button')
  await click(page, '丢弃', '.n-dialog button')
  await until('settings closed', () => page.evaluate('!document.querySelector(".appearance-dialog")'))
  await drag(page, '.project-tree .n-tree-node-content__text', 42, 58)
  assert.equal(await selectedText(), '', 'dragging sidebar labels must not select HTML text')

  await page.evaluate('document.querySelector(".editor-host .cm-content").focus()')
  await pressKey(page, 'a', 65, 2)
  await until('real source remains selectable', () => page.evaluate(
    'getSelection().toString().includes("Working") && !!document.querySelector(".editor-host .cm-selectionBackground")',
  ))
  await capture(page, 'source-selection')
  console.log('PASS settings and palette drag, sidebar labels, editable HEX text and actual source selection')
}

/** Reads the rendered arrow and number beside a real source line, or null while it is offscreen. */
function gutterRow(page, source) {
  return page.evaluate(`(() => {
    const editor = document.querySelector('.editor-host .cm-editor')
    const line = [...editor.querySelectorAll('.cm-line')].find(row => row.textContent.includes(${JSON.stringify(source)}))
    if (!line) return null
    const top = line.getBoundingClientRect().top
    const atLine = selector => [...editor.querySelectorAll(selector)].find(row =>
      row.getBoundingClientRect().height > 0 && Math.abs(row.getBoundingClientRect().top - top) < 2)
    const number = atLine('.cm-lineNumbers .cm-gutterElement')
    const fold = atLine('.cm-foldGutter .cm-gutterElement:has(>span)')
    if (!number || !fold) return null
    const numbers = number.getBoundingClientRect()
    const arrow = fold.getBoundingClientRect()
    const marker = fold.firstElementChild.getBoundingClientRect()
    const icon = getComputedStyle(fold, '::after')
    const matrix = new DOMMatrix(icon.transform === 'none' ? undefined : icon.transform)
    return {
      number: number.textContent, numberWidth: numbers.width, numberEnd: numbers.right, arrowStart: arrow.left,
      arrowWidth: arrow.width, markerWidth: marker.width,
      x: Math.floor(arrow.right - 2), y: Math.round((arrow.top + arrow.bottom) / 2),
      shape: icon.clipPath, size: [icon.width, icon.height], duration: icon.transitionDuration,
      center: [arrow.left + parseFloat(icon.left), arrow.top + parseFloat(icon.top)],
      angle: Math.round(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI),
    }
  })()`)
}

/** Captures the gutter and adjacent code at native scale around the supplied source row. */
async function captureGutterDetail(page, row, name) {
  const detail = await page.send('Page.captureScreenshot', { format: 'png', clip: {
    x: Math.floor(row.numberEnd - row.numberWidth), y: Math.max(0, row.y - 14), width: 272, height: 166, scale: 1,
  } })
  await writeFile(join(output, name + '.png'), Buffer.from(detail.data, 'base64'))
}

/** Records angles during actual fold transitions, independently of the test runner's timing. */
async function recordFoldMotion(page) {
  await page.evaluate(`(() => {
    window.foldTransitions = []
    // The gutter row stays mounted while CodeMirror swaps its inner marker.
    const isFold = event => event.propertyName === 'transform' && event.pseudoElement === '::after' &&
      event.target.matches('.cm-foldGutter .cm-gutterElement')
    document.addEventListener('transitionstart', event => {
      if (!isFold(event)) return
      const trace = { angles: [], ended: false }
      window.foldTransitions.push(trace)
      const sample = () => {
        if (trace.ended) return
        const matrix = new DOMMatrix(getComputedStyle(event.target, '::after').transform)
        trace.angles.push(Math.atan2(matrix.b, matrix.a) * 180 / Math.PI)
        requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    })
    const finish = event => {
      if (!isFold(event)) return
      const trace = window.foldTransitions.at(-1)
      if (trace) {
        trace.ended = true
        trace.completed = event.type === 'transitionend'
        trace.duration = event.elapsedTime
      }
    }
    document.addEventListener('transitionend', finish)
    document.addEventListener('transitioncancel', finish)
  })()`)
}

/** Verifies the reserved lanes and real fold actions with small and four-digit line numbers. */
async function verifyEditorGutter(page) {
  await viewport(page, 1660, 960)
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await clickSelector(page, '[aria-label="工作台设置"]')
  await click(page, '深色', '.theme-card')
  await click(page, '保存设置', '.appearance-footer button')
  await until('dark settings saved', () => page.evaluate('!document.querySelector(".appearance-dialog")'))
  await openFile(page, 'GutterFixture.ts')
  const top = await until('a fold beside line one', () => gutterRow(page, 'function firstFold()'))
  if (top.shape === 'none') await captureGutterDetail(page, top, 'gutter-symbol-baseline')
  assert.equal(top.number, '1')
  assert.ok(top.arrowWidth >= 22 && top.markerWidth >= 21 && top.arrowStart >= top.numberEnd - 1, JSON.stringify(top))
  assert.ok(top.shape.startsWith('polygon') && top.angle === 90 && top.size[0] === top.size[1], JSON.stringify(top))
  await capture(page, 'gutter-dark')
  await captureGutterDetail(page, top, 'gutter-detail')
  await recordFoldMotion(page)

  /** Clicks the outer edge to toggle the actual fold, away from the chevron itself. */
  const toggleFold = async folded => {
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: top.x, y: top.y })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x: top.x, y: top.y })
    await until(folded ? 'first function collapsed' : 'first function expanded', () => page.evaluate(
      '!!document.querySelector(".editor-host .cm-foldPlaceholder") === ' + folded,
    ))
  }
  for (const [index, folded] of [true, false].entries()) {
    await toggleFold(folded)
    const trace = await until('a real transition ran to completion', () => page.evaluate(
      'window.foldTransitions[' + index + ']?.ended && window.foldTransitions[' + index + ']',
    ))
    assert.ok(trace.completed && Math.abs(trace.duration - 0.16) < 0.01 &&
      trace.angles.some(angle => angle > 3 && angle < 87), JSON.stringify(trace))
    const row = await gutterRow(page, 'function firstFold()')
    assert.equal(row.angle, folded ? 0 : 90)
    assert.deepEqual(row.center, top.center)
    assert.deepEqual(row.size, top.size)
    assert.equal(row.shape, top.shape)
    if (folded) {
      await capture(page, 'gutter-folded')
      await captureGutterDetail(page, row, 'gutter-detail-folded')
    }
  }
  const motion = await page.evaluate('window.foldTransitions')
  await writeFile(join(output, 'fold-motion.json'), JSON.stringify(motion, null, 2) + '\n')

  // Reduced motion keeps the same glyph, actual fold action and end states without rotation in between.
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await until('reduced-motion setting applied', async () => (await gutterRow(page, 'function firstFold()')).duration === '0s')
  await toggleFold(true)
  assert.equal((await gutterRow(page, 'function firstFold()')).angle, 0)
  await toggleFold(false)
  assert.equal((await gutterRow(page, 'function firstFold()')).angle, 90)
  assert.equal(await page.evaluate('window.foldTransitions.length'), 2)
  await page.evaluate('document.querySelector(".editor-host .cm-content").focus()')
  await pressKey(page, 'End', 35, 2)
  const end = await until('four-digit number and fold visible together', () => gutterRow(page, 'function lastFold()'))
  assert.equal(end.number, '1004')
  assert.ok(end.numberWidth >= top.numberWidth && end.arrowWidth === top.arrowWidth && end.arrowStart >= end.numberEnd - 1,
    JSON.stringify({ top, end }))
  await capture(page, 'gutter-four-digits')
  console.log('PASS fixed chevron center, rotation in both directions, reduced motion, and four-digit line numbers')
}

/** Checks that clicking an actual folder label, icon or arrow can open and close lazily loaded folders. */
async function verifyFolderClicks(page) {
  const name = 'a-very-long-folder-name-for-the-project-tree'
  const rootSelector = '.project-tree .n-tree-node[title="' + name + '"]'
  const childSelector = '.project-tree .n-tree-node[title="' + name + '/deeper-project-folder"]'
  const fileSelector = '.project-tree .n-tree-node[title$="/a-very-long-name-for-project-navigation.txt"]'
  const has = selector => page.evaluate('!!document.querySelector(' + JSON.stringify(selector) + ')')
  await click(page, name, '.n-tree-node-content__text')
  await until('folder label loads its direct children', () => has(childSelector))
  await clickSelector(page, childSelector + ' .n-tree-node-content__text')
  await until('nested folder label loads its file', async () => {
    if (await has(fileSelector)) return true
    const visible = await page.evaluate('[...document.querySelectorAll(".project-tree .n-tree-node[title]")].map(node => node.title)')
    throw Error('Rendered paths: ' + visible.join(', '))
  })
  assert.equal(await page.evaluate('!!document.querySelector(".document .cm-content")'), false)
  await clickSelector(page, rootSelector + ' .file-type-icon')
  await until('folder icon collapses the row', async () => !await has(childSelector))
  await clickSelector(page, rootSelector + ' .n-tree-node-switcher')
  await until('folder arrow reopens the cached path', () => has(fileSelector))
  await click(page, name, '.n-tree-node-content__text')
  await until('folder label collapses the row', async () => !await has(childSelector))
}

/** Catalogs the live editor, Git menu and history dock on the same real fixture. */
async function initialWorkflow(page, root) {
  const restoredWidth = await page.evaluate('innerWidth')
  await clickSelector(page, '.caption-controls [aria-label="最大化或还原窗口"]')
  await until('native maximize', () => page.evaluate('innerWidth > ' + (restoredWidth + 24)))
  await clickSelector(page, '.caption-controls [aria-label="最大化或还原窗口"]')
  await until('native restore', () => page.evaluate('Math.abs(innerWidth - ' + restoredWidth + ') <= 2'))
  await viewport(page, 1672, 941)
  await openFile(page, 'legacy.txt')
  assert.match(await page.evaluate('document.querySelector(".encoding").textContent'), /UTF-16LE/)
  await edit(page, '原编码已保存\n')
  // Healthy edits now save automatically. Conflicting close recovery has its own fixture.
  await until('original bytes persisted', async () => {
    const doc = await invoke(page, 'read_document', { name: 'legacy.txt' })
    return doc.encoding === 'UTF-16LE' && doc.bom && doc.eol === 'CRLF' && doc.text.includes('原编码已保存')
  })
  await clickSelector(page, '[aria-label="查找文件"]')
  await until('quick search input', () => input(page, '.quick-search-dialog input', 'long'))
  await waitText(page, 'Long.md')
  await until('quick match', () => page.evaluate('!!document.querySelector(\'.quick-result[title="Long.md"]\')'))
  await capture(page, 'quick-search')
  await clickSelector(page, '.quick-result[title="Long.md"]')
  await until('working file opened', () => page.evaluate('document.querySelector(".cm-content")?.textContent.includes("Working")'))
  await clickSelector(page, '[aria-label="Git 历史"]')
  await waitText(page, 'Feature commit')
  // Check collapsed root rows separately from the Java row revealed by the virtual tree.
  const rootKinds = await page.evaluate('[...new Set([...document.querySelectorAll(".project-tree [data-file-kind]")].map(node => node.dataset.fileKind))]')
  for (const kind of ['vue', 'typescript', 'document', 'config', 'source-folder', 'test-folder', 'asset-folder', 'config-folder']) {
    assert.ok(rootKinds.includes(kind), 'expected ' + kind + ' in visible root icons: ' + rootKinds.join(', '))
  }
  await until('selected merge details', () => page.evaluate('document.querySelector(".history-detail-heading")?.textContent.includes("Merge feature")'))
  // Close the completed encoding and long-line checks before setting up the three D01 working tabs.
  await clickSelector(page, '.editor-tab [aria-label="关闭 legacy.txt"]')
  await clickSelector(page, '.editor-tab [aria-label="关闭 Long.md"]')
  await until('fixture validation tabs closed', () => page.evaluate('!document.querySelector(".editor-tab")'))
  await clickSelector(page, '[aria-label="查找文件"]')
  await until('Java source search', () => input(page, '.quick-search-dialog input', 'UserService.java'))
  await until('Java source result', () => page.evaluate('[...document.querySelectorAll(".quick-result")].some(node => node.title.endsWith("UserService.java"))'))
  await clickSelector(page, '.quick-result[title$="UserService.java"]')
  await until('Java editor rendered', () => page.evaluate('document.querySelector(".cm-content")?.textContent.includes("public final class UserService")'))
  await openFile(page, 'application.yml')
  await until('configuration tab opened', () => page.evaluate('!!document.querySelector(".editor-tab button[title=\'application.yml\']")'))
  await openFile(page, 'README.md')
  await until('document tab opened', () => page.evaluate('!!document.querySelector(".editor-tab button[title=\'README.md\']")'))
  await clickSelector(page, '.editor-tab button[title$="UserService.java"]')
  await until('focused Java working tab', () => page.evaluate('!!document.querySelector(".editor-tab.active [data-file-kind=java]")'))
  await pressKey(page, 'PageUp', 33, 2)
  await until('Ctrl+PageUp wraps to the last document', () => page.evaluate(
    'document.querySelector(".editor-tab.active button")?.title === "README.md"',
  ))
  await pressKey(page, 'PageDown', 34, 2)
  await until('Ctrl+PageDown returns to Java', () => page.evaluate('!!document.querySelector(".editor-tab.active [data-file-kind=java]")'))
  await clickSelector(page, '[aria-label="定位当前文件"]')
  await until('Java visible in tree', () => page.evaluate('[...document.querySelectorAll(".project-tree .n-tree-node-content__text")].some(node => node.textContent === "UserService.java")'))
  await until('visible attribution settled', () => page.evaluate('!document.querySelector(".cm-line[data-blame]")?.getAttribute("data-blame")?.includes("正在读取")'))
  await until('Java symbol in the tree and active tab', () => page.evaluate(
    '!!document.querySelector(".project-tree [data-file-kind=java]") && !!document.querySelector(".editor-tab.active [data-file-kind=java]")',
  ))
  await verifyOverview(page, '.editor-pane', true)
  // D01 keeps the project tree alongside the history dock and ending at the status bar.
  assert.ok(await page.evaluate(`Math.abs(
    document.querySelector('.workbench-split > .n-split-pane-1').getBoundingClientRect().bottom -
    document.querySelector('.status').getBoundingClientRect().top
  ) <= 1`))
  // A long title must stay inside the active tab along with its close button.
  const tabBounds = await page.evaluate(`(() => {
    const tab = document.querySelector('.editor-tab.active')
    const label = tab.querySelector('.file-name')
    const previous = label.textContent
    label.textContent = 'AlertMessageSeverityWithAnExtraLongFilename.java'
    const bounds = tab.getBoundingClientRect()
    const title = label.getBoundingClientRect()
    const close = tab.querySelector('button:last-child').getBoundingClientRect()
    label.textContent = previous
    return { left: bounds.left, right: bounds.right, titleRight: title.right, closeLeft: close.left, closeRight: close.right }
  })()`)
  assert.ok(tabBounds.titleRight <= tabBounds.closeLeft + 1 && tabBounds.closeRight <= tabBounds.right + 1, JSON.stringify(tabBounds))
  // Focus the active tab label and verify that only the tab itself draws the selection surface.
  const focusBackground = await page.evaluate(`(() => {
    const button = document.querySelector('.editor-tab.active > button:first-child')
    button.focus()
    return getComputedStyle(button).backgroundColor
  })()`)
  assert.equal(focusBackground, 'rgba(0, 0, 0, 0)')
  await capture(page, 'D01-workbench')
  const historySize = await page.evaluate('document.querySelector(".history-resizer").getAttribute("aria-valuenow")')
  await drag(page, '.history-resizer', 0, -60)
  await until('history drag changed its ratio', () => page.evaluate('document.querySelector(".history-resizer").getAttribute("aria-valuenow") !== ' + JSON.stringify(historySize)))
  const sidebarWidth = await page.evaluate('document.querySelector(".workbench-split .n-split-pane-1").clientWidth')
  await drag(page, '.workbench-split > .n-split__resize-trigger-wrapper', 25, 0)
  await until('sidebar drag changed its width', () => page.evaluate('document.querySelector(".workbench-split .n-split-pane-1").clientWidth > ' + sidebarWidth))
  await click(page, '最大化')
  assert.equal(await page.evaluate('!!document.querySelector(".history-maximized")'), true)
  await click(page, '还原')
  await click(page, '横跨工作区')
  await until('history spans the workspace when requested', () => page.evaluate('!document.querySelector(".sidebar-beside-history")'))
  await click(page, '横跨工作区')
  await until('workspace restores its full-height sidebar', () => page.evaluate('!!document.querySelector(".sidebar-beside-history")'))
  await clickSelector(page, 'button[aria-label="关闭历史"]')
  await clickSelector(page, 'button[aria-label="Git 历史"]')
  await waitText(page, 'Merge feature')
  await openFile(page, 'feature.txt')
  await clickSelector(page, '[aria-label^="定位归因提交 "]')
  await waitText(page, '归因提交筛选')
  await click(page, '返回完整历史')
  await waitText(page, 'Merge feature')
  // External writes use the isolated worktree and remain visible through the real watcher.
  await writeFile(join(root, 'external.txt'), 'External change\n')
  await clickSelector(page, '[aria-label="分支与同步"]')
  await menu(page, '管理远程仓库')
  await until('configured remote appears', () => page.evaluate('document.querySelector(".remote-table")?.textContent.includes("origin")'))
  await capture(page, 'git-remotes')
  await clickSelector(page, '.git-advanced-dialog .n-card-header__close')
  await clickSelector(page, '[aria-label="分支与同步"]')
  await menu(page, 'Stash')
  await waitText(page, '保存 Stash')
  await capture(page, 'git-stash')
  await clickSelector(page, '.git-advanced-dialog .n-card-header__close')
  await clickSelector(page, 'button[aria-label="关闭历史"]')
}

/** Asserts that the scoped canvas has painted real source, or yields its space on a narrow layout. */
async function verifyOverview(page, selector, visible) {
  await until('source overview ' + (visible ? 'drawn' : 'collapsed'), () => page.evaluate(`(() => {
    const canvas = document.querySelector(${JSON.stringify(selector + ' .code-overview')})
    if (!canvas) return false
    if (!${visible}) return canvas.getBoundingClientRect().width === 0
    if (!canvas.clientWidth) return false
    return canvas.getContext('2d').getImageData(0, 0, canvas.width, Math.min(canvas.height, 140)).data
      .some((value, index) => index % 4 === 3 && value > 70)
  })()`))
}

/** Compares two real layers, verifies Git index confirmation, and opens a read-only review. */
async function gitWorkflow(page, root) {
  await viewport(page, 1672, 941)
  await clickSelector(page, 'button[aria-label="Git 历史"]')
  // Use the real working-tree Java diff for D02 while the long-line matrix above covers overflow.
  await until('working Java comparison row', () => page.evaluate(`(() => {
    const item = [...document.querySelectorAll('.git-file')].find(node => node.title.endsWith('UserService.java'))
    if (!item) return false
    item.click()
    return true
  })()`))
  await until('dual-pane Java diff', () => page.evaluate('document.querySelector(".cm-mergeView")?.textContent.includes("account.trim()")'))
  await verifyOverview(page, '.git-diff-host', true)
  await until('unvisited comparison reports its hunk count', () => page.evaluate(
    'document.querySelector(".diff-block-count")?.textContent.trim() === "1 处差异"',
  ))
  await clickSelector(page, '[aria-label="下一差异"]')
  await until('the only hunk is current and can be revisited', () => page.evaluate(
    'document.querySelector(".diff-block-count")?.textContent.trim() === "1 / 1" && '
    + 'document.querySelector(\'[aria-label="上一差异"]\')?.disabled === false && document.querySelector(\'[aria-label="下一差异"]\')?.disabled === false',
  ))
  await input(page, '.git-mutations textarea', 'docs: record the UI overflow test')
  await until('ready commit composer', () => page.evaluate('[...document.querySelectorAll(".git-commit-actions button")].some(button => button.textContent.trim() === "提交" && !button.disabled)'))
  await capture(page, 'D02-diff')
  await until('external file noticed', () => page.evaluate('!![...document.querySelectorAll(".git-file")].find(node => node.textContent.includes("external.txt"))'))
  await until('working version', () => page.evaluate(`(() => {
    const labels = [...document.querySelectorAll('.git-group')]
    const group = labels.find(node => node.querySelector('h3')?.textContent.trimStart().startsWith('未暂存'))
    const item = [...group?.querySelectorAll('.git-file') ?? []].find(node => node.textContent.includes('Long.md'))
    if (!item) return false
    item.click()
    return true
  })()`))
  await until('comparison tabs share the document strip', () => page.evaluate('document.querySelectorAll("[aria-label=比较标签] .diff-tab").length === 3'))
  await click(page, '统一', '.diff-view-toggle button')
  await click(page, 'Long.md · 暂存')
  await until('staged comparison retained its own mode', () => page.evaluate('!!document.querySelector(".git-diff-host .cm-mergeView")'))
  await click(page, 'Long.md · 工作区')
  await until('working comparison restored unified mode', () => page.evaluate('!!document.querySelector(".git-diff-host > .cm-editor")'))
  await pressKey(page, 'PageUp', 33, 2)
  await until('Ctrl+PageUp switches within comparison tabs', () => page.evaluate(
    'document.querySelector(".diff-tab.active button")?.title.endsWith("UserService.java")',
  ))
  await pressKey(page, 'w', 87, 2)
  await until('Ctrl+W closes the current comparison', () => page.evaluate(
    'document.querySelectorAll(".diff-tab").length === 2 && ![...document.querySelectorAll(".diff-tab button")].some(button => button.title.endsWith("UserService.java"))',
  ))
  await click(page, '编辑器', '.tab-return')
  await until('underlying document remains open', () => page.evaluate('!!document.querySelector(\'.editor-tab button[title="feature.txt"]\')'))
  await input(page, '.git-mutations textarea', 'UI fixture staged file')
  await click(page, '提交')
  await waitText(page, '确认下列实际暂存项')
  await click(page, '确认', '.n-dialog button')
  await until('commit used staged bytes', async () => (await git(root, 'show', 'HEAD:Long.md')).startsWith('# Staged'))
  assert.match(await git(root, 'status', '--porcelain', '--', 'Long.md'), /^ M Long\.md/m)
  await clickSelector(page, '[aria-label="分支与同步"]')
  await menu(page, '变更审阅')
  await waitText(page, '变更审阅')
  await clickSelector(page, '[data-review-path$="UserService.java"] .git-file')
  await until('review actions in Diff', () => page.evaluate('!!document.querySelector(".git-diff-heading .review-progress")'))
  await capture(page, 'review')
}

/** Samples the same isolated application's private workset and whole-machine idle CPU. */
async function idle(round) {
  const start = await sample(round)
  await pause(60000)
  const end = await sample(round)
  const previous = new Map(start.Processes.map(process => [process.Id, process.Cpu100ns]))
  const elapsed = end.Utc - start.Utc
  const work = end.Processes.reduce((sum, process) => sum + Math.max(0, process.Cpu100ns - (previous.get(process.Id) ?? process.Cpu100ns)), 0)
  return { start, end, elapsed, cpuPercent: work / (elapsed * 10000 * end.LogicalCpu) * 100 }
}

/**
 * Samples welcome layout at several WebView sizes. Takes the active CDP page, moves its test
 * viewport, and returns the content metrics after asserting fixed type, aligned controls and spacing.
 */
async function verifyWelcomeLayout(page) {
  const measurements = []
  for (const [width, height] of [[1120, 770], [1586, 992], [650, 480], [550, 480]]) {
    await viewport(page, width, height)
    const bounds = await page.evaluate(`(() => {
      const query = selector => document.querySelector(selector)
      query('.welcome-rows').scrollTop = 0
      const center = element => {
        const { top, height } = element.getBoundingClientRect()
        return top + height / 2
      }
      // The native input rect gives the caret's line center even when the caret is blinking.
      const search = query('.welcome-list-heading .n-input')
      const searchCenters = [
        search, search.querySelector('input'), search.querySelector('.n-input__prefix .n-icon'),
        search.querySelector('.n-input__placeholder span'),
      ].map(center)
      const selections = [
        '.app-brand img', '.welcome-product h1',
        '.welcome-open .n-icon', '.welcome-open strong', '.welcome-list-heading h2',
        '.welcome-project-mark', '.welcome-project-label strong', '.welcome-project-label .file-name',
      ]
      const sizes = selections.map(selector => {
        const element = query(selector)
        const { fontSize } = getComputedStyle(element)
        const width = element.matches('img, .n-icon, .welcome-project-mark')
          ? element.getBoundingClientRect().width : null
        return { fontSize, width }
      })
      return {
        width: innerWidth, height: innerHeight, sizes,
        brand: [query('.app-brand').textContent.trim(), query('.app-brand img').naturalWidth, !!query('.welcome-product img')],
        controls: [...document.querySelectorAll('.toolbar-commands .n-icon, .caption-controls .n-icon')].map(center),
        searchCenters,
        firstRowGap: query('.welcome-row').getBoundingClientRect().top - query('.welcome-rows').getBoundingClientRect().top,
        overflow: [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight],
      }
    })()`)
    assert.equal(bounds.brand[0], '')
    assert.ok(bounds.brand[1] > 0)
    assert.equal(bounds.brand[2], false)
    assert.equal(bounds.controls.length, 5)
    assert.ok(Math.max(...bounds.controls) - Math.min(...bounds.controls) <= 1, JSON.stringify(bounds))
    assert.ok(Math.max(...bounds.searchCenters) - Math.min(...bounds.searchCenters) <= 1, JSON.stringify(bounds))
    assert.ok(bounds.firstRowGap >= 12 && bounds.overflow.every(value => value <= 1), JSON.stringify(bounds))
    if (measurements.length) assert.deepEqual(bounds.sizes, measurements[0].sizes)
    measurements.push(bounds)
  }
  return measurements
}

/** Reopens the real saved profile and verifies welcome metadata and the pin operation. */
async function verifyWelcome(profile, root) {
  // Add real recent entries through native window launches using the same private profile.
  for (const [name, branch] of [['Design Notes'], ['Desktop Tools', 'main'], ['Theme Samples'], ['Device Client', 'feature/review']]) {
    const path = join(dirname(root), name)
    await mkdir(path)
    await writeFile(join(path, 'README.md'), '# ' + name + '\n')
    if (branch) {
      await git(path, 'init', '-q', '--template=', '-b', branch)
      await git(path, 'add', 'README.md')
      await git(path, '-c', 'user.name=BambooLeaf Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'Open recent sample')
    }
    const recent = await launch(path, 'ui-recent', { profile })
    await waitText(recent.page, 'README.md')
    if (branch) await until('actual recent branch ' + branch, () => recent.page.evaluate(
      'document.querySelector(".toolbar-branch .file-name")?.textContent === ' + JSON.stringify(branch),
    ))
    await close(recent)
  }
  const launched = await launch(undefined, 'ui-welcome', { profile })
  try {
    const { page } = launched
    await waitText(page, '最近项目')
    await until('recent fixture project', () => page.evaluate('!!document.querySelector(".welcome-row")'))
    const projects = await invoke(page, 'recent_project_info')
    assert.ok(projects[0].openedAt)
    const pinned = projects[2].root
    assert.equal(await page.evaluate(`(() => {
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      document.querySelector('.welcome-projects').dispatchEvent(event)
      return event.defaultPrevented
    })()`), true)
    // Pin an unselected entry through its menu to check that reordering leaves selection alone.
    await until('open a different row menu', () => page.evaluate(`(() => {
      const project = [...document.querySelectorAll('.welcome-project')].find(button => button.title === ${JSON.stringify(pinned)})
      const menu = project?.closest('.welcome-row').querySelector('button[aria-haspopup=menu]')
      if (!menu) return false
      menu.click()
      return true
    })()`))
    await menu(page, '置顶')
    await until('pin reorder preserves the selected project', async () => {
      if ((await invoke(page, 'recent_project_info'))[0]?.root !== pinned) return false
      const order = await page.evaluate(`({
        first: document.querySelector('.welcome-row .welcome-project')?.title,
        selected: document.querySelector('[data-recent="active"] .welcome-project')?.title,
      })`)
      if (order.first === pinned && order.selected === projects[0].root) return true
      throw Error('Recent list order or selected project did not settle after pinning')
    })
    // Right-click the active project to verify the WebView still delivers genuine context events.
    const [x, y] = await page.evaluate(`(() => {
      const project = document.querySelector('[data-recent="active"] .welcome-project')
      const { left, top, width, height } = project.getBoundingClientRect()
      return [Math.round(left + width / 2), Math.round(top + height / 2)]
    })()`)
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'right', buttons: 2, clickCount: 1, x, y })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'right', buttons: 0, clickCount: 1, x, y })
    await until('recent project context menu', () => page.evaluate(
      '[...document.querySelectorAll(".n-dropdown-option-body__label")].some(label => label.textContent.trim() === "重新定位")',
    ))
    await clickSelector(page, '[data-recent="active"] button[aria-haspopup="menu"]')
    await pressKey(page, 'f', 70, 2)
    await until('Ctrl+F focuses recent project search', () => page.evaluate(
      'document.activeElement === document.querySelector(".welcome-list-heading input")',
    ))
    const reordered = await invoke(page, 'recent_project_info')
    const activeIndex = reordered.findIndex(item => item.root === projects[0].root)
    assert.ok(activeIndex >= 0 && activeIndex + 1 < reordered.length)
    await pressKey(page, 'ArrowDown', 40)
    await until('search arrow moves selection without taking focus', () => page.evaluate(
      'document.querySelector(\'[data-recent="active"] .welcome-project\')?.title === ' + JSON.stringify(reordered[activeIndex + 1].root)
      + ' && document.activeElement === document.querySelector(".welcome-list-heading input")',
    ))
    const version = await page.evaluate('document.querySelector(".welcome-version")?.textContent')
    assert.match(version, /^v\d+\.\d+\.\d+/)
    assert.equal(projects.length, 5)
    const welcomeLayout = await verifyWelcomeLayout(page)
    await writeFile(join(output, 'welcome-layout.json'), JSON.stringify(welcomeLayout, null, 2))
    await viewport(page, 1586, 992)
    // Load the packaged CSS image in the real WebView and check its sizing and scroll behavior.
    const backdrop = await page.evaluate(`(async () => {
      const panel = document.querySelector('.welcome-brand')
      const style = getComputedStyle(panel)
      const asset = style.backgroundImage.match(/url\\("([^"]+)"\\)/)?.[1]
      if (!asset) return null
      const image = new Image()
      image.src = asset
      await image.decode()
      return {
        loaded: image.naturalWidth > 0 && image.naturalHeight > 0,
        packaged: new URL(asset).pathname.includes('welcome-background-'),
        cover: style.backgroundSize.split(',').every(value => value.trim() === 'cover'),
        centered: style.backgroundPosition.split(',').every(value => value.trim() === '50% 50%'),
        noRepeat: style.backgroundRepeat.split(',').every(value => value.trim() === 'no-repeat'),
        scroll: panel.scrollHeight - panel.clientHeight,
      }
    })()`)
    assert.deepEqual(backdrop, {
      loaded: true, packaged: true, cover: true, centered: true, noRepeat: true, scroll: 0,
    })
    await capture(page, 'D04-welcome')
    await clickSelector(page, '[aria-label="工作台设置"]')
    // A teleported settings surface is also covered by the window-level handler.
    await until('settings context menu suppressed', () => page.evaluate(`(() => {
      const surface = document.querySelector('.appearance-dialog')
      if (!surface || !surface.getBoundingClientRect().height) return false
      const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })
      surface.dispatchEvent(event)
      return event.defaultPrevented && surface.querySelector('.settings-title').textContent.trim() === '设置'
    })()`))
    // Save a dark preset in the isolated welcome profile and check the same artwork is tinted.
    await click(page, '深色', '.theme-card')
    await click(page, '保存设置', '.appearance-footer button')
    await until('dark welcome background', () => page.evaluate(`(() => {
      if (document.querySelector('.appearance-dialog')) return false
      const panel = document.querySelector('.welcome-brand-dark')
      if (!panel) return false
      const style = getComputedStyle(panel)
      return style.backgroundImage.includes('welcome-background-')
        && style.getPropertyValue('--welcome-background-tint').trim() !== 'transparent'
    })()`))
    await capture(page, 'D04-welcome-dark')
    await clickSelector(page, '[aria-label="工作台设置"]')
    await click(page, '诊断', '.settings-navigation button')
    await waitText(page, '请先打开项目')
    assert.equal(await page.evaluate('document.querySelector(".appearance-dialog")?.innerText.includes("workspace_required")'), false)
    await click(page, '取消', '.appearance-footer button')
    await close(launched)
  } finally { launched.page.close() }
}

/** Runs the release settings workflow with the isolated project, profile and screenshot output. Returns after the proof window exits. */
async function verifySettingsLifecycle(initial, root, profile) {
  let round = initial
  let { page } = round
  /** Waits for the expected modal and dot visibility. Reads rendered bounds without changing the workbench. */
  const redraw = async (visible, pending) => until('settings visibility and pending indicator', () => page.evaluate(
    `Boolean(document.querySelector('.appearance-dialog')?.getClientRects().length) === ${visible}
      && Boolean(document.querySelector('.rail-settings .settings-pending-dot')) === ${pending}`,
  ))
  /** Opens settings from the rail and waits until the visible modal takes over. */
  const open = async () => { await clickSelector(page, '.rail-settings'); await redraw(true, false) }
  /** Hides settings and waits for the notification dot to match the supplied draft state. */
  const minimize = async pending => { await clickSelector(page, '[aria-label="最小化设置"]'); await redraw(false, pending) }
  /** Selects the displayed preset by name and returns the click result. */
  const preset = name => click(page, name, '.theme-card')
  /** Returns the workbench background token without changing the current theme. */
  const background = () => page.evaluate('document.querySelector(".workbench").style.getPropertyValue("--background")')
  /** Reads the native persisted appearance without writing any settings. */
  const saved = () => invoke(page, 'appearance_state')
  /** Posts a native close request for the owned window and returns its dispatch result. */
  const requestClose = () => native('close', ['-AppId', String(round.app.pid)])
  /** Restarts the owned workspace with the same profile and updates the active test connection. */
  const reopen = async () => {
    round = await launch(root, 'ui-settings', { profile })
    page = round.page
    await waitText(page, 'Long.md')
  }
  /** Verifies normal exit and releases the owned connection and cleanup registration. */
  const expectExit = async () => {
    await until('normal settings window exit', () => round.app.exitCode !== null, 12000)
    assert.equal(round.app.exitCode, 0)
    page.close()
    tracked.delete(round.app)
  }

  const originalBackground = await background()
  const original = await saved()
  await open()
  assert.equal(await page.evaluate('!!document.querySelector(".appearance-sample, #appearance-live-preview")'), false)
  await viewport(page, 650, 480)
  await click(page, '区域与配色', '.settings-navigation button')
  const narrow = await capture(page, 'settings-narrow')
  assert.equal(narrow.panels['.settings-fields'].length, 1)
  assert.ok(narrow.panels['.settings-fields'][0].scrollX <= 1, 'the narrow settings form has no horizontal overflow')
  await click(page, '外观与主题', '.settings-navigation button')
  await viewport(page, 1120, 770)
  await minimize(false)
  await open()
  await preset('深色')
  await click(page, '区域与配色', '.settings-navigation button')
  await minimize(true)
  assert.equal(await background(), '#15202b')
  assert.deepEqual(await saved(), original)
  await openFile(page, 'Long.md')
  await capture(page, 'settings-minimized-dirty')
  // The native close request must be cancellable without losing the minimized draft.
  await requestClose()
  await waitText(page, '关闭窗口前要保存当前的设置修改吗？')
  await pause(270)
  await capture(page, 'settings-exit-confirmation')
  await pressKey(page, 'Escape', 27)
  await redraw(false, true)
  await open()
  await until('same settings category restored', () => page.evaluate(
    'document.querySelector(".settings-fields").getAttribute("aria-label") === "区域与配色"',
  ))
  await clickSelector(page, '[aria-label="关闭设置"]')
  await waitText(page, '关闭设置前要保存当前的设置修改吗？')
  await click(page, '丢弃', '.n-dialog button')
  await redraw(false, false)
  assert.equal(await background(), originalBackground)

  // Save via the close control and verify a subsequent crash forgets only the in-memory draft.
  await open()
  await preset('深色')
  await clickSelector(page, '[aria-label="关闭设置"]')
  await click(page, '保存', '.n-dialog button')
  await redraw(false, false)
  assert.equal((await saved()).book.behavior.defaultTheme, 'dark')
  await open()
  await preset('暖色')
  await minimize(true)
  assert.equal(await background(), '#f4eee4')
  const terminated = round.app
  assert.ok(terminated.kill(), 'terminate just the isolated release process')
  await until('abnormal isolated exit', () => terminated.exitCode !== null || terminated.signalCode !== null, 12000)
  page.close()
  tracked.delete(terminated)

  await reopen()
  assert.equal(await background(), '#15202b')
  assert.equal((await saved()).book.behavior.defaultTheme, 'dark')
  await open()
  await preset('浅色')
  await minimize(true)
  await requestClose()
  await click(page, '保存', '.n-dialog button')
  await expectExit()

  await reopen()
  assert.equal((await saved()).book.behavior.defaultTheme, 'light')
  await open()
  await preset('暖色')
  await minimize(true)
  await requestClose()
  await click(page, '丢弃', '.n-dialog button')
  await expectExit()

  await reopen()
  assert.equal((await saved()).book.behavior.defaultTheme, 'light')
  assert.equal(await background(), originalBackground)
  await open()
  await preset('暖色')
  await minimize(true)
  // Commit a different revision through the native service to reproduce a concurrent settings write.
  const latest = await saved()
  latest.book.behavior.previewImages = !latest.book.behavior.previewImages
  const concurrent = await invoke(page, 'appearance_update', { revision: latest.revision, book: latest.book })
  await requestClose()
  await click(page, '保存', '.n-dialog button')
  await waitText(page, '外观已在其他窗口更新，请关闭设置后重新打开。')
  await redraw(true, false)
  assert.equal(await background(), '#f4eee4')
  assert.deepEqual(await saved(), concurrent)
  await clickSelector(page, '[aria-label="关闭设置"]')
  await click(page, '丢弃', '.n-dialog button')
  await redraw(false, false)
  await close(round)

  // Check the welcome surface in the same isolated profile after the project window exits.
  const welcome = await launch(null, 'ui-settings-welcome', { profile })
  await waitText(welcome.page, '最近项目')
  await until('the hummingbird image is loaded', () => welcome.page.evaluate('document.querySelector(".caption-brand")?.naturalWidth > 0'))
  assert.deepEqual(await welcome.page.evaluate(`({
    title: document.title,
    label: document.querySelector('.app-brand').textContent.trim(),
    duplicateLogo: !!document.querySelector('.welcome-product img'),
  })`), { title: '工作台', label: '', duplicateLogo: false })
  await capture(welcome.page, 'welcome-hummingbird')
  await close(welcome)
  console.log('PASS welcome branding, settings layout, live draft, close and exit decisions, save conflict, and crash recovery')
}

/**
 * Inspects the supplied fixture window's native caption and verifies its toolbar actions.
 * Saves an HWND screenshot and waits until the fixture closes through its toolbar button.
 */
async function verifyCaption(round, name) {
  const { page, app } = round
  const points = await until('three workbench caption buttons', () => page.evaluate(`(() => {
    const buttons = [...document.querySelectorAll('.caption-controls button')]
    if (buttons.length !== 3) return false
    return buttons.map(button => {
      const rect = button.getBoundingClientRect()
      return { x: Math.round((rect.left + rect.width / 2) * devicePixelRatio),
        y: Math.round((rect.top + rect.height / 2) * devicePixelRatio) }
    })
  })()`))
  const frame = JSON.parse(await native('frame', ['-AppId', String(app.pid),
    '-Screenshot', resolve(output, name + '.png'), '-ClientPoints', points.map(point => [point.x, point.y].join(',')).join(';')]))
  assert.equal(await invoke(page, 'workbench_frame'), true)
  assert.equal(frame.HasCaption, !clientCaption)
  assert.ok(frame.ClientTop <= Math.ceil(frame.Dpi / 8), JSON.stringify(frame))
  if (clientCaption) assert.deepEqual(frame.ClientHits, [1, 1, 1], JSON.stringify(frame))
  else assert.deepEqual([frame.Minimize, frame.Maximize, frame.Close], [8, 9, 20], JSON.stringify(frame))

  /** Activates the labeled caption button. The client caption receives pointer events at its current center. */
  const pressCaption = async label => {
    const selector = '.caption-controls [aria-label="' + label + '"]'
    if (!clientCaption) return clickSelector(page, selector)
    const { x, y } = await page.evaluate(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
    await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, x, y })
  }
  const restoredWidth = await page.evaluate('innerWidth')
  await pressCaption('最大化或还原窗口')
  await until('maximized from the toolbar', () => page.evaluate('innerWidth > ' + restoredWidth))
  await pressCaption('最大化或还原窗口')
  await until('restored from the toolbar', () => page.evaluate('Math.abs(innerWidth - ' + restoredWidth + ') <= 2'))
  if (clientCaption) {
    const restored = JSON.parse(await native('frame', ['-AppId', String(app.pid)]))
    assert.equal(restored.HasCaption, false, 'restoring must not recreate the stock caption')
  }
  await pressCaption('关闭窗口')
  await until('closed from the toolbar', () => app.exitCode !== null, 12000)
  assert.equal(app.exitCode, 0)
  page.close()
  tracked.delete(app)
  console.log(JSON.stringify({ window: name, frame }))
}

/** Runs the requested desktop workflow and closes only its isolated test window. */
async function main() {
  const { root, profile, parents } = await fixture()
  assert.equal(parents.length, 2)
  const round = await launch(root, 'ui', { profile })
  const { page } = round
  await waitText(page, 'Long.md')
  if (captionOnly) {
    await verifyCaption(round, 'project-caption')
    const welcome = await launch(null, 'ui-caption-welcome', { profile })
    await waitText(welcome.page, '最近项目')
    await verifyCaption(welcome, 'welcome-caption')
    return
  }
  if (settingsOnly) { await verifySettingsLifecycle(round, root, profile); return }
  if (selectionOnly) {
    await verifyTextSelection(page)
    await close(round)
    return
  }
  if (gutterOnly) {
    await verifyEditorGutter(page)
    await close(round)
    return
  }
  if (verify) await verifyFolderClicks(page)
  if (workflow) await initialWorkflow(page, root)
  await clickSelector(page, '[aria-label="Git 历史"]')
  await waitText(page, 'Merge feature')
  await clickSelector(page, '[aria-label="Git 变更"]')
  await until('Long.md 在变更列表中', () => page.evaluate(`(() => {
    const file = [...document.querySelectorAll('.git-file')].find(node => node.textContent.includes('Long.md'))
    if (!file) return false
    file.click()
    return true
  })()`))
  await until('并排 Diff', () => page.evaluate('!!document.querySelector(".git-diff-host .cm-mergeView")'))
  const frame = JSON.parse(await native('frame', ['-AppId', String(round.app.pid), '-Screenshot', resolve(output, 'native-frame.png')]))
  console.log(JSON.stringify(frame))
  const measurements = { frame, webview: await page.send('Browser.getVersion') }
  if (verify) {
    assert.equal(await invoke(page, 'workbench_frame'), true)
    assert.ok(frame.ClientTop <= Math.ceil(frame.Dpi / 8), JSON.stringify(frame))
    if (frame.HasCaption) {
      assert.deepEqual([frame.Minimize, frame.Maximize, frame.Close, frame.TopBorder], [8, 9, 20, 12])
    }
  }
  for (const [width, height] of [[1920, 1032], [1122, 692], [880, 786], [650, 480]]) {
    await viewport(page, width, height)
    if (verify && width === 880) await verifyOverview(page, '.git-diff-host', false)
    measurements['diff-' + width] = await capture(page, 'diff-history-' + width)
  }
  if (idleSample) measurements.idle = await idle(round)
  if (workflow) {
    await gitWorkflow(page, root)
    for (const fraction of [1.25, 1.5]) {
      await viewport(page, 880, 786, fraction)
      measurements['scaled-' + fraction] = await capture(page, 'scaled-' + fraction)
    }
    await viewport(page, 650, 480)
  }
  await clickSelector(page, '[aria-label="工作台设置"]')
  await waitText(page, '区域与配色')
  if (workflow) {
    await viewport(page, 1672, 941)
    await until('wide settings form', () => page.evaluate('!!document.querySelector(".settings-fields").getClientRects().length'))
    await capture(page, 'D03-settings')
    await viewport(page, 650, 480)
    await clickSelector(page, '[aria-label="最小化设置"]')
    await until('narrow settings return to the workbench', () => page.evaluate(
      '!document.querySelector(".appearance-dialog")?.getClientRects().length && !!document.querySelector(".workbench-split").getClientRects().length',
    ))
    await clickSelector(page, '.rail-settings')
  }
  await click(page, '区域与配色', '.settings-navigation button')
  await until('category selection returns to its editable settings', () => page.evaluate(
    '!!document.querySelector(\'.settings-fields[aria-label="区域与配色"]\')?.getClientRects().length',
  ))
  // Region controls are editable once the built-in theme has been copied into the draft.
  await click(page, '复制主题并编辑区域')
  await pause(200)
  measurements.settings = await capture(page, 'settings-650')
  if (verify) {
    // Scroll only the editable settings column and verify the final region action and the fixed footer.
    const regionBottom = await page.evaluate(`(() => {
      const column = document.querySelector('.settings-fields')
      const last = [...column.querySelectorAll('button')].find(button => button.textContent.trim() === '恢复区域继承')
      last?.scrollIntoView({ block: 'end' })
      return { scrolled: column.scrollTop, last: last?.getBoundingClientRect().bottom, footer: document.querySelector('.appearance-footer').getBoundingClientRect().top }
    })()`)
    assert.ok(regionBottom.scrolled > 0 && regionBottom.last <= regionBottom.footer, JSON.stringify(regionBottom))
  }
  if (workflow) {
    await click(page, '应用')
    await waitText(page, '已应用设置')
    await click(page, '保存设置')
    await viewport(page, 1672, 941)
    await until('settings closed', () => page.evaluate('!document.querySelector(".appearance-dialog")'))
    await clickSelector(page, '[aria-label="项目菜单"]')
    await menu(page, '深色主题')
    await until('dark theme', () => page.evaluate('document.querySelector(".workbench").style.getPropertyValue("--background") === "#15202b"'))
    await capture(page, 'dark-workbench')
    await clickSelector(page, '[aria-label="项目菜单"]')
    await menu(page, '暖色主题')
    await until('warm theme', () => page.evaluate('document.querySelector(".workbench").style.getPropertyValue("--background") === "#f4eee4"'))
    await capture(page, 'warm-workbench')
  }
  measurements.processes = await sample(round)
  await writeFile(join(output, 'measurements.json'), JSON.stringify({ parents, measurements }, null, 2) + '\n')
  console.log(JSON.stringify(Object.fromEntries(Object.entries(measurements)
    .filter(([, value]) => value.root).map(([key, value]) => [key, value.root]))))
  if (!workflow && await page.evaluate('!!document.querySelector(".settings-navigation")')) {
    await click(page, '取消', '.appearance-footer button')
    await click(page, '丢弃', '.n-dialog button')
  }
  await close(round)
  if (workflow) await verifyWelcome(profile, root)
}

try { await main() } finally { await cleanup() }
