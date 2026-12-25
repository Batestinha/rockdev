// Pure geometry helpers for the Explore tools. Longitude first, as in GeoJSON.
export type Pair = [number, number]
export type Outline = {type:'Polygon'; coordinates:Pair[][]}
export type Shape = {type:'Point'; coordinates:Pair} | {type:'LineString'; coordinates:Pair[]} | Outline
/** A label point for an outline: the area centroid of its outer ring, or the mean of its vertices if it has no area. */
export function centre(geometry: Shape): Pair {
  if (geometry.type === 'Point') return geometry.coordinates
  const ring = geometry.type === 'Polygon' ? geometry.coordinates[0] ?? [] : geometry.coordinates
  let area = 0, x = 0, y = 0
  if (geometry.type === 'Polygon') for (let i = 0; i + 1 < ring.length; i++) {
    const [ax, ay] = ring[i]!, [bx, by] = ring[i + 1]!, cross = ax * by - bx * ay
    area += cross; x += (ax + bx) * cross; y += (ay + by) * cross
  }
  if (Math.abs(area) > 1e-14) return [round(x / (3 * area)), round(y / (3 * area))]
  const points = geometry.type === 'Polygon' ? ring.slice(0, -1) : ring
  return [round(points.reduce((sum, p) => sum + p[0], 0) / points.length), round(points.reduce((sum, p) => sum + p[1], 0) / points.length)]
}
const round = (value: number) => Math.round(value * 1e7) / 1e7

/** Track points of a GPX file, in order: every trkpt, or else every rtept. Waypoints are not a path. */
export function parseGpx(text: string): Pair[] {
  if (text.length > 20_000_000) return []
  const read = (tag: string) => {
    const points: Pair[] = []
    const pattern = new RegExp('<' + tag + '\\b([^>]*)>', 'g')
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const lat = /\blat\s*=\s*["']([-+0-9.eE]+)["']/.exec(match[1]!), lon = /\blon\s*=\s*["']([-+0-9.eE]+)["']/.exec(match[1]!)
      const point: Pair = [Number(lon?.[1]), Number(lat?.[1])]
      if (lat && lon && Number.isFinite(point[0]) && Number.isFinite(point[1]) && Math.abs(point[0]) <= 180 && Math.abs(point[1]) <= 85) points.push([round(point[0]), round(point[1])])
      if (points.length >= 200_000) break
    }
    return points
  }
  const track = read('trkpt')
  return track.length ? track : read('rtept')
}

const EARTH = 6371008.8
export function metresBetween(a: Pair, b: Pair) {
  const rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(h)))
}
/** A circle of the given radius as a closed, counter-clockwise ring: how a search radius is shown before it is saved. */
export function circle(center: Pair, radiusMetres: number, steps = 48): Outline {
  const rad = Math.PI / 180, lat = center[1] * rad, ring: Pair[] = []
  for (let i = 0; i < steps; i++) {
    const bearing = 2 * Math.PI * i / steps
    const dLat = radiusMetres * Math.sin(bearing) / EARTH, dLon = radiusMetres * Math.cos(bearing) / (EARTH * Math.cos(lat))
    ring.push([round(center[0] + dLon / rad), round(center[1] + dLat / rad)])
  }
  ring.push(ring[0]!)
  return {type:'Polygon', coordinates:[ring]}
}
/** The largest outer ring of a footprint, for editing one outline at a time. */
export function outerRing(footprint: {type:'Polygon'; coordinates:number[][][]} | {type:'MultiPolygon'; coordinates:number[][][][]} | null | undefined): Outline | null {
  if (!footprint) return null
  const rings = footprint.type === 'Polygon' ? [footprint.coordinates[0]] : footprint.coordinates.map(polygon => polygon[0])
  let best: Pair[] | null = null, size = -1
  for (const ring of rings) {
    if (!ring || ring.length < 4) continue
    let area = 0
    for (let i = 0; i + 1 < ring.length; i++) area += ring[i]![0]! * ring[i + 1]![1]! - ring[i + 1]![0]! * ring[i]![1]!
    if (Math.abs(area) > size) { size = Math.abs(area); best = ring.map(p => [p[0]!, p[1]!] as Pair) }
  }
  return best ? {type:'Polygon', coordinates:[best]} : null
}
/** Keep every point that moved at least `metres` from the last kept one: a recorded track without its standing noise. */
export function thin(points: readonly Pair[], metres: number): Pair[] {
  const kept: Pair[] = []
  for (const point of points) if (!kept.length || metresBetween(kept.at(-1)!, point) >= metres) kept.push(point)
  const last = points.at(-1)
  if (last && kept.length && kept.at(-1) !== last && metresBetween(kept.at(-1)!, last) > 0) kept.push(last)
  return kept
}
export function formatArea(squareMetres: number, lang: string) {
  return squareMetres >= 10_000 ? (squareMetres / 10_000).toLocaleString(lang, {maximumFractionDigits:2}) + ' ha'
    : Math.round(squareMetres).toLocaleString(lang) + ' m²'
}
export function formatLength(metres: number, lang: string) {
  return metres >= 1000 ? (metres / 1000).toLocaleString(lang, {maximumFractionDigits:2}) + ' km' : Math.round(metres).toLocaleString(lang) + ' m'
}
