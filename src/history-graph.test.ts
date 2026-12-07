// Protect the graph frontier and filtered parent boundaries across loaded pages.
import { describe, expect, it } from 'vitest'
import { createGraph, DEFAULT_GRAPH_WIDTH, GRAPH_LANE_WIDTH, requiredGraphWidth } from './history-graph'
import type { GraphLinks } from './git-history'

/** Builds a row's expected visual links from the exact fixture IDs. */
function links(following: string[] = [], omittedParent = false): GraphLinks {
  return { following, omittedParent }
}

describe('Git history graph', () => {
  it('reserves three lanes and grows only while the node or an edge occupies a farther lane', () => {
    const graph = createGraph()
    const linear = graph.append('linear', links(['merge']))
    const merge = graph.append('merge', links(['one', 'two', 'three', 'four']))
    const first = graph.append('one', links())
    const fourth = graph.append('four', links())
    const second = graph.append('two', links())

    expect(requiredGraphWidth(linear)).toBe(DEFAULT_GRAPH_WIDTH)
    expect(requiredGraphWidth(merge)).toBe(DEFAULT_GRAPH_WIDTH + GRAPH_LANE_WIDTH)
    expect(first.lane).toBe(0)
    expect(requiredGraphWidth(first)).toBe(DEFAULT_GRAPH_WIDTH + GRAPH_LANE_WIDTH)
    expect(requiredGraphWidth(fourth)).toBe(DEFAULT_GRAPH_WIDTH + GRAPH_LANE_WIDTH)
    expect(requiredGraphWidth(second)).toBe(DEFAULT_GRAPH_WIDTH)
  })

  it('continues all octopus parents across pages and joins their common parent', () => {
    const graph = createGraph()
    const merge = graph.append('merge', links(['one', 'two', 'three']))
    expect(merge.edges.filter(edge => edge.mode === 'after').map(edge => edge.to)).toEqual([0, 1, 2])

    const two = graph.append('two', links(['root']))
    const three = graph.append('three', links(['root']))
    const one = graph.append('one', links(['root']))
    const root = graph.append('root', links())

    expect([two.lane, three.lane, one.lane, root.lane]).toEqual([1, 2, 0, 1])
    expect(one.edges).toContainEqual(expect.objectContaining({ from: 0, to: 1, mode: 'after' }))
    expect(root.edges.map(edge => edge.mode)).toEqual(['before'])
  })

  it('continues an explicitly advertised sparse page boundary without changing preceding rows', () => {
    const graph = createGraph()
    const first = graph.append('child', links(['next'], true))
    const second = graph.append('next', links())
    expect(first.edges.map(edge => edge.mode)).toEqual(['boundary', 'after'])
    expect(second.edges.map(edge => edge.mode)).toEqual(['before'])
    expect(first.edges.find(edge => edge.mode === 'after')?.to).toBe(second.lane)
  })

  it('reaches the actual child when its parent is displayed above an unrelated row', () => {
    const graph = createGraph()
    const parent = graph.append('parent-with-newer-time', links(['actual-child']))
    const unrelated = graph.append('unrelated', links())
    const child = graph.append('actual-child', links())
    expect(parent.edges[0]?.to).toBe(child.lane)
    expect(unrelated.lane).not.toBe(child.lane)
    expect(unrelated.edges.map(edge => edge.mode)).toEqual(['through'])
    expect(child.edges.map(edge => edge.mode)).toEqual(['before'])
  })

  it('ends an excluded parent at the boundary without joining an unrelated next row', () => {
    const graph = createGraph()
    const child = graph.append('child', links([], true))
    const next = graph.append('unrelated', links())

    expect(child.edges.map(edge => edge.mode)).toEqual(['boundary'])
    expect(next.edges).toEqual([])
  })
})
