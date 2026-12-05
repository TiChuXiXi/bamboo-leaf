// Protect the graph frontier and filtered parent boundaries across loaded pages.
import { describe, expect, it } from 'vitest'
import { createGraph } from './history-graph'
import type { Commit } from './git-history'

/** Builds one graph-only commit record; these IDs represent distinct parents in the fixture. */
function node(oid: string, parents: string[] = []): Commit {
  return { oid, parents, author: '', date: '', refs: '', subject: oid, filePath: null }
}

describe('Git history graph', () => {
  it('continues all octopus parents across pages and joins their common parent', () => {
    const graph = createGraph()
    const merge = graph.append(node('merge', ['one', 'two', 'three']))
    expect(merge.edges.filter(edge => edge.mode === 'after').map(edge => edge.to)).toEqual([0, 1, 2])

    const two = graph.append(node('two', ['root']))
    const three = graph.append(node('three', ['root']))
    const one = graph.append(node('one', ['root']))
    const root = graph.append(node('root'))

    expect([two.lane, three.lane, one.lane, root.lane]).toEqual([1, 2, 0, 1])
    expect(one.edges).toContainEqual(expect.objectContaining({ from: 0, to: 1, mode: 'after' }))
    expect(root.edges.map(edge => edge.mode)).toEqual(['before'])
  })

  it('continues an explicitly advertised sparse page boundary without changing preceding rows', () => {
    const graph = createGraph()
    const first = graph.append(node('child', ['next', 'hidden']), new Set(['child', 'next']))
    const second = graph.append(node('next'), new Set(['next']))
    expect(first.edges.map(edge => edge.mode)).toEqual(['after', 'boundary'])
    expect(second.edges.map(edge => edge.mode)).toEqual(['before'])
    expect(first.edges[0]?.to).toBe(second.lane)
  })

  it('ends an excluded parent at the boundary without joining an unrelated next row', () => {
    const graph = createGraph()
    const visible = new Set(['child', 'unrelated'])
    const child = graph.append(node('child', ['excluded']), visible)
    const next = graph.append(node('unrelated'), visible)

    expect(child.edges.map(edge => edge.mode)).toEqual(['boundary'])
    expect(next.edges).toEqual([])
  })
})
