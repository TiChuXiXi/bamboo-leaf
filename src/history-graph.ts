// Lay out actual commit relationships in chronological rows and keep open lanes across page appends.
import type { GraphLinks } from './git-history'

export const GRAPH_LANES = 32
export const ROW_HEIGHT = 27
export const GRAPH_LANE_WIDTH = 12
export const DEFAULT_GRAPH_WIDTH = 3 * GRAPH_LANE_WIDTH

interface Lane { oid: string; color: number }
interface Edge { from: number; to: number; color: number; mode: 'before' | 'after' | 'through' | 'boundary' }
export interface GraphRow { lane: number; color: number; edges: Edge[] }

/** Returns the pixel width occupied by this row's node and real edges, with three lanes reserved. */
export function requiredGraphWidth(row: GraphRow): number {
  const last = row.edges.reduce((lane, edge) => Math.max(lane, edge.from, edge.to), row.lane)
  return Math.min(GRAPH_LANES, Math.max(3, last + 1)) * GRAPH_LANE_WIDTH
}

/** Creates an empty lane frontier. A fresh instance begins a new filter or scroll segment. */
export function createGraph() {
  const frontier: (Lane | undefined)[] = []
  let nextColor = 0

  /** Places a commit or parent in the first unused slot and returns that stable lane index. */
  function allocate(oid: string, color: number, preferred?: number) {
    const firstFree = frontier.findIndex(lane => lane === undefined)
    const slot = preferred ?? (firstFree === -1 ? frontier.length : firstFree)
    frontier[slot] = { oid, color }
    return slot
  }

  /** Appends the given commit and its exact forward neighbors. A hidden parent ends with a stub. */
  function append(oid: string, links: GraphLinks): GraphRow {
    const incoming = frontier.findIndex(lane => lane?.oid === oid)
    const lane = incoming === -1 ? allocate(oid, nextColor++) : incoming
    const color = frontier[lane]?.color ?? 0
    const edges: Edge[] = []
    for (let index = 0; index < Math.min(GRAPH_LANES, frontier.length); index++) {
      const passing = frontier[index]
      if (passing && index !== lane) edges.push({ from: index, to: index, color: passing.color, mode: 'through' })
    }
    if (incoming !== -1) edges.push({ from: lane, to: lane, color, mode: 'before' })
    frontier[lane] = undefined
    if (links.omittedParent) edges.push({ from: lane, to: lane, color, mode: 'boundary' })
    let first = true
    for (const neighbor of new Set(links.following)) {
      const existing = frontier.findIndex(item => item?.oid === neighbor)
      const channel = existing === -1 ? allocate(neighbor, first ? color : nextColor++, first ? lane : undefined) : existing
      edges.push({ from: lane, to: channel, color: frontier[channel]?.color ?? color, mode: 'after' })
      first = false
    }
    while (frontier.length && frontier.at(-1) === undefined) frontier.pop()
    return { lane, color, edges }
  }

  return { append }
}

/** Paints only visible graph rows at device resolution; the caller owns canvas and semantic colors. */
export function drawGraph(
  canvas: HTMLCanvasElement, rows: readonly GraphRow[], width: number, height: number,
  palette: string[],
) {
  const ratio = window.devicePixelRatio || 1
  const pixelsWide = Math.round(width * ratio)
  const pixelsHigh = Math.round(height * ratio)
  if (canvas.width !== pixelsWide) canvas.width = pixelsWide
  if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh
  const context = canvas.getContext('2d')
  if (!context || !palette.length) return
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.lineWidth = 1.5
  const visible = Math.min(GRAPH_LANES, Math.max(1, Math.floor(width / GRAPH_LANE_WIDTH)))
  for (const [index, row] of rows.entries()) {
    const y = index * ROW_HEIGHT
    const center = y + ROW_HEIGHT / 2
    for (const edge of row.edges) {
      if (edge.from >= visible && edge.to >= visible) continue
      const start = (edge.from + 0.5) * GRAPH_LANE_WIDTH
      const end = (edge.to + 0.5) * GRAPH_LANE_WIDTH
      context.strokeStyle = palette[edge.color % palette.length] ?? palette[0]!
      context.setLineDash(edge.mode === 'boundary' ? [2, 2] : [])
      context.beginPath()
      context.moveTo(start, edge.mode === 'after' || edge.mode === 'boundary' ? center : y)
      context.lineTo(end, edge.mode === 'before' ? center
        : edge.mode === 'boundary' ? center + ROW_HEIGHT / 3 : y + ROW_HEIGHT)
      context.stroke()
    }
    if (row.lane >= visible) continue
    context.fillStyle = palette[row.color % palette.length] ?? palette[0]!
    context.beginPath()
    context.arc((row.lane + 0.5) * GRAPH_LANE_WIDTH, center, 3.8, 0, Math.PI * 2)
    context.fill()
  }
}
