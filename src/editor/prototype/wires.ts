// Bezier wire geometry and hit-testing for Prototype mode (spec 54).

export interface WirePoint {
  x: number
  y: number
}

export interface WireCurve {
  p0: WirePoint
  p1: WirePoint
  p2: WirePoint
  p3: WirePoint
}

/** Leaves source horizontally right and enters target horizontally left. */
export function computeWireCurve(from: WirePoint, to: WirePoint): WireCurve {
  const dx = to.x - from.x
  const offset = Math.max(48, Math.min(220, Math.abs(dx) * 0.5))
  return {
    p0: from,
    p1: { x: from.x + offset, y: from.y },
    p2: { x: to.x - offset, y: to.y },
    p3: to,
  }
}

export function wireSvgPath(curve: WireCurve): string {
  const { p0, p1, p2, p3 } = curve
  return `M ${p0.x} ${p0.y} C ${p1.x} ${p1.y}, ${p2.x} ${p2.y}, ${p3.x} ${p3.y}`
}

export function evalCubicBezier(curve: WireCurve, t: number): WirePoint {
  const u = 1 - t
  const tt = t * t
  const uu = u * u
  const uuu = uu * u
  const ttt = tt * t
  return {
    x: uuu * curve.p0.x + 3 * uu * t * curve.p1.x + 3 * u * tt * curve.p2.x + ttt * curve.p3.x,
    y: uuu * curve.p0.y + 3 * uu * t * curve.p1.y + 3 * u * tt * curve.p2.y + ttt * curve.p3.y,
  }
}

export function distanceToWire(point: WirePoint, curve: WireCurve, samples = 24): number {
  let best = Infinity
  for (let i = 0; i <= samples; i++) {
    const p = evalCubicBezier(curve, i / samples)
    const d = Math.hypot(point.x - p.x, point.y - p.y)
    if (d < best) best = d
  }
  return best
}
