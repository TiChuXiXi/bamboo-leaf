// Verify Canvas coordinates, uniform commit nodes, and clipping with a native-shaped graph.
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_GRAPH_WIDTH, drawGraph, graphArrowTargets, GRAPH_LANES, GRAPH_LANE_WIDTH, requiredGraphWidth, ROW_HEIGHT } from './history-graph'
import type { GraphRow } from './git-history'

/** Returns a render row with visible defaults and overrides its supplied projection. Has no side effects. */
function row(lane: number, projection: Partial<GraphRow> = {}): GraphRow {
  return { lane, color: 0, incoming: [], outgoingLane: lane, straightExit: false, omittedParent: false, ...projection }
}

describe('Git history canvas', () => {
  it('reserves three lanes and clips the actual incoming and outgoing width to the drawing limit', () => {
    expect(requiredGraphWidth(row(0))).toBe(DEFAULT_GRAPH_WIDTH)
    expect(requiredGraphWidth(row(0, { outgoingLane: 4 }))).toBe(GRAPH_LANE_WIDTH * 5)
    expect(requiredGraphWidth(row(1, { incoming: [{ from: 40, to: 1, color: 0 }] })))
      .toBe(GRAPH_LANES * GRAPH_LANE_WIDTH)
  })

  it('exposes hit targets only for visible arrows, including the up arrow stored in the page tail', () => {
    const older = { direction: 'down' as const, offset: 188, oid: 'older' }
    const newer = { direction: 'up' as const, offset: 4, oid: 'newer' }
    const current = row(0, { incoming: [
      { from: 0, to: 0, color: 0, arrow: older },
      { from: 0, to: 0, color: 0, arrow: newer },
      { from: 0, to: 4, color: 0, arrow: older },
    ] })
    const tail = [{ from: 1, to: 0, color: 0, arrow: newer }, { from: 0, to: 0, color: 0, arrow: older }]

    expect(graphArrowTargets([current], tail, DEFAULT_GRAPH_WIDTH)).toEqual([
      { x: GRAPH_LANE_WIDTH / 2, y: ROW_HEIGHT / 2 + 5, target: older },
      { x: GRAPH_LANE_WIDTH * 1.5, y: ROW_HEIGHT / 2 - 5, target: newer },
    ])
  })

  it('draws equal-sized nodes and connects each straight diagonal to native row centers', () => {
    const rows = [
      row(0, { outgoingLane: 1 }),
      row(1, { incoming: [{ from: 0, to: 0, color: 0 }, { from: 0, to: 1, color: 1 }] }),
      row(0, { incoming: [{ from: 0, to: 0, color: 0 }, { from: 1, to: 1, color: 1 }] }),
    ]
    // The last real edge belongs to the next page. Its diagonal begins at the previous center.
    const tail = [{ from: 0, to: 0, color: 0 }, { from: 1, to: 0, color: 1 }]
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), setLineDash: vi.fn(), beginPath: vi.fn(),
      moveTo: vi.fn<(x: number, y: number) => void>(), lineTo: vi.fn<(x: number, y: number) => void>(),
      stroke: vi.fn(), arc: vi.fn<CanvasRenderingContext2D['arc']>(), fill: vi.fn(),
    }
    // This Canvas substitute records the renderer's coordinates without creating a browser window.
    const canvas = { width: 0, height: 0, getContext: () => context } as unknown as HTMLCanvasElement
    vi.stubGlobal('window', { devicePixelRatio: 1 })
    try {
      drawGraph(canvas, rows, tail, DEFAULT_GRAPH_WIDTH, rows.length * ROW_HEIGHT, ['#000', '#fff'])
    } finally {
      vi.unstubAllGlobals()
    }

    expect(context.arc.mock.calls.map(([, , radius]) => radius)).toEqual([3.5, 3.5, 3.5])
    const segments = context.moveTo.mock.calls.map(([x, y], index) => [x, y, ...context.lineTo.mock.calls[index]!])
    const mainX = GRAPH_LANE_WIDTH / 2
    const sideX = GRAPH_LANE_WIDTH * 1.5
    const diagonals = segments.filter(([fromX, , toX]) => fromX !== toX)
    expect(diagonals).toEqual([
      [mainX, ROW_HEIGHT / 2, sideX, ROW_HEIGHT * 1.5],
      [sideX, ROW_HEIGHT * 2.5, mainX, ROW_HEIGHT * 3.5],
    ])
  })
})
