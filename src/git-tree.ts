// Build compact, searchable Git reference and file trees from full repository paths.
import type { TreeOption } from 'naive-ui'

/** Inserts a leaf under the given directory path. Only the supplied tree changes. */
export function insertTreeLeaf(children: TreeOption[], parentKey: string, directories: string[], leaf: TreeOption): void {
  let level = children
  let key = parentKey
  for (const directory of directories) {
    key += '/' + directory
    let folder = level.find(item => item.key === key && item.children)
    if (!folder) {
      folder = { key, label: directory, children: [] }
      level.push(folder)
    }
    level = folder.children!
  }
  level.push(leaf)
}

/** Creates a tree group with a count derived from its selectable descendants. */
export function treeGroup(key: string, label: string, children: TreeOption[], count: number): TreeOption {
  return { key, label: label + ' (' + count + ')', children }
}

/** Matches a displayed label, full ref or path during navigation. Does not mutate the tree. */
export function filterTree(pattern: string, node: TreeOption): boolean {
  const query = pattern.trim().toLowerCase()
  return [node.label, node.fullName].some(value => typeof value === 'string' && value.toLowerCase().includes(query))
}
