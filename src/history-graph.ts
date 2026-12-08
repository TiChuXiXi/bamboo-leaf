// Draw the native Git graph projection between row centers at the current device scale.
import type { GraphArrow, GraphLine, GraphRow } from './git-history'

export const GRAPH_LANES = 32
export const ROW_HEIGHT = 27
export const GRAPH_LANE_WIDTH = 17
export const DEFAULT_GRAPH_WIDTH = 3 * GRAPH_LANE_WIDTH
const NODE_RADIUS = 3.5
const ARROW_STEM = 10

/** Returns the row width for the node and both adjoining segments. Has no side effects. */
export function requiredGraphWidth(row: GraphRow): number {
  const last = row.incoming.reduce((lane, edge) => Math.max(lane, edge.from, edge.to), Math.max(row.lane, row.outgoingLane))
  return Math.min(GRAPH_LANES, Math.max(3, last + 1)) * GRAPH_LANE_WIDTH
}

/** Draws an optionally dashed line between two pixel coordinates. Updates the supplied Canvas context. */
function drawEdge(
  context: CanvasRenderingContext2D, color: string, fromX: number, fromY: number, toX: number, toY: number, dashed = false,
) {
  context.strokeStyle = color
  context.setLineDash(dashed ? [2, 2] : [])
  context.beginPath()
  context.moveTo(fromX, fromY)
  context.lineTo(toX, toY)
  context.stroke()
}

/** Draws a short terminal stem and chevron at one cut end of a long route. Updates the context. */
function drawArrow(context: CanvasRenderingContext2D, color: string, x: number, center: number, direction: -1 | 1) {
  const tip = center + direction * ARROW_STEM
  const arms = tip - direction * 6
  drawEdge(context, color, x, center, x, tip)
  context.beginPath()
  context.moveTo(x - 3.5, arms)
  context.lineTo(x, tip)
  context.lineTo(x + 3.5, arms)
  context.stroke()
}

/** Returns the center where the cut-end arrow's stem begins, or no coordinate for a solid route. */
function arrowAnchor(edge: GraphLine, center: number) {
  const target = edge.arrow
  if (!target) return undefined
  return target.direction === 'up'
    ? { x: laneX(edge.from), y: center - ROW_HEIGHT, direction: -1 as const, target }
    : { x: laneX(edge.to), y: center, direction: 1 as const, target }
}

/** Draws a route between the given row center and the preceding row. Updates the supplied context. */
function drawRoute(context: CanvasRenderingContext2D, edge: GraphLine, color: string, center: number) {
  drawEdge(context, color, laneX(edge.from), center - ROW_HEIGHT, laneX(edge.to), center)
  const anchor = arrowAnchor(edge, center)
  if (anchor) drawArrow(context, color, anchor.x, anchor.y, anchor.direction)
}

/**
 * Returns the clickable arrow centers for the supplied clipped frame, using the Canvas coordinates.
 * The tail may contain an up arrow inside the last row. This function has no side effects.
 */
export function graphArrowTargets(rows: readonly GraphRow[], tail: readonly GraphLine[], width: number) {
  const height = rows.length * ROW_HEIGHT
  const targets: { x: number; y: number; target: GraphArrow }[] = []

  /** Adds visible arrows from the given incoming edges. Updates only this frame's target list. */
  function collect(edges: readonly GraphLine[], center: number) {
    for (const edge of edges) {
      const anchor = arrowAnchor(edge, center)
      if (!anchor) continue
      const y = anchor.y + anchor.direction * ARROW_STEM / 2
      if (anchor.x >= width || y < 0 || y >= height) continue
      targets.push({ x: anchor.x, y, target: anchor.target })
    }
  }

  for (const [index, row] of rows.entries()) collect(row.incoming, (index + 0.5) * ROW_HEIGHT)
  if (rows.length) collect(tail, height + ROW_HEIGHT / 2)
  return targets
}

/** Returns the pixel center of a lane. Has no side effects. */
function laneX(lane: number): number {
  return (lane + 0.5) * GRAPH_LANE_WIDTH
}

/**
 * Paints rows and their outgoing continuation with CSS-pixel dimensions and a theme palette.
 * Returns nothing. Updates backing resolution and replaces the Canvas frame.
 */
export function drawGraph(
  canvas: HTMLCanvasElement, rows: readonly GraphRow[], tail: readonly GraphLine[], width: number, height: number,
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
  context.lineWidth = 1.25
  const visible = Math.min(GRAPH_LANES, Math.max(1, Math.floor(width / GRAPH_LANE_WIDTH)))

  /** Returns a stable theme color for an ancestry rank. Has no side effects. */
  const ink = (color: number) => {
    // Rotate each palette cycle to avoid assigning the same ink to branches a cycle apart.
    const shifted = color + Math.floor(color / palette.length)
    return palette[shifted % palette.length] ?? palette[0]!
  }
  for (const [index, row] of rows.entries()) {
    const center = (index + 0.5) * ROW_HEIGHT
    // Use actual endpoints from adjacent rows. The Canvas clips the first row's offscreen half.
    for (const edge of row.incoming) {
      if (edge.from >= visible && edge.to >= visible) continue
      drawRoute(context, edge, ink(edge.color), center)
    }
    if (row.omittedParent && row.lane < visible) {
      const x = laneX(row.lane)
      drawEdge(context, ink(row.color), x, center, x + (row.straightExit ? GRAPH_LANE_WIDTH / 2 : 0), center + ROW_HEIGHT / 3, true)
    }
  }

  if (rows.length) {
    const center = (rows.length - 0.5) * ROW_HEIGHT
    // The native projection supplies the real next-row lanes even at a page boundary.
    for (const edge of tail) {
      if (edge.from >= visible && edge.to >= visible) continue
      drawRoute(context, edge, ink(edge.color), center + ROW_HEIGHT)
    }
  }

  // Paint nodes above the line endpoints so both branch colors meet under the corresponding dot.
  for (const [index, row] of rows.entries()) {
    if (row.lane >= visible) continue
    context.fillStyle = ink(row.color)
    context.beginPath()
    context.arc(laneX(row.lane), (index + 0.5) * ROW_HEIGHT, NODE_RADIUS, 0, Math.PI * 2)
    context.fill()
  }
}
