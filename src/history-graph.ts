// Lay out real parent IDs in stable lanes, retaining the frontier across page appends.
import type { Commit } from './git-history'

export const GRAPH_LANES = 32
export const ROW_HEIGHT = 27
const pitch = 12

interface Lane { oid: string; color: number }
interface Edge { from: number; to: number; color: number; mode: 'before' | 'after' | 'through' | 'boundary' }
export interface GraphRow { lane: number; color: number; edges: Edge[] }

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

  /** Consumes one commit in child-before-parent order. A filtered-out parent becomes a stub. */
  function append(commit: Commit, eligible?: ReadonlySet<string>): GraphRow {
    const incoming = frontier.findIndex(lane => lane?.oid === commit.oid)
    const lane = incoming === -1 ? allocate(commit.oid, nextColor++) : incoming
    const color = frontier[lane]?.color ?? 0
    const edges: Edge[] = []
    for (let index = 0; index < Math.min(GRAPH_LANES, frontier.length); index++) {
      const passing = frontier[index]
      if (passing && index !== lane) edges.push({ from: index, to: index, color: passing.color, mode: 'through' })
    }
    if (incoming !== -1) edges.push({ from: lane, to: lane, color, mode: 'before' })
    frontier[lane] = undefined
    let first = true
    for (const parent of new Set(commit.parents)) {
      if (eligible && !eligible.has(parent)) {
        edges.push({ from: lane, to: lane, color, mode: 'boundary' })
        continue
      }
      const existing = frontier.findIndex(item => item?.oid === parent)
      const channel = existing === -1 ? allocate(parent, first ? color : nextColor++, first ? lane : undefined) : existing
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
  const visible = Math.min(GRAPH_LANES, Math.max(1, Math.floor(width / pitch)))
  for (const [index, row] of rows.entries()) {
    const y = index * ROW_HEIGHT
    const center = y + ROW_HEIGHT / 2
    for (const edge of row.edges) {
      if (edge.from >= visible && edge.to >= visible) continue
      const start = (edge.from + 0.5) * pitch
      const end = (edge.to + 0.5) * pitch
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
    context.arc((row.lane + 0.5) * pitch, center, 3.8, 0, Math.PI * 2)
    context.fill()
  }
}
