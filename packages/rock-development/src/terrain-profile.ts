// The terrain canvas, as arithmetic: a section line through elevation tiles becomes a profile that can be measured.
// Everything here says what the elevation data says and nothing more: where it has no value, the profile has a gap.
export type Pair = [number, number]
/** Ground distance between two positions, in metres. Kept here so this file stands alone. */
export function metresBetween(a:Pair, b:Pair) {
  const rad = Math.PI / 180, dLat = (b[1] - a[1]) * rad, dLon = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)))
}

export interface ElevationSource { id:string; revision:string; title:string; attribution:string; minzoom:number; maxzoom:number }
/** One decoded tile: RGBA pixels of a square image. */
export interface ElevationTile { size:number; data:Uint8ClampedArray | Uint8Array }
export interface Sample { distance:number; point:Pair; elevation:number|null }
const EARTH = 40075016.686
const radians = (degrees:number) => degrees * Math.PI / 180

/** Height in metres of a Terrarium pixel, or null where the tile holds nothing (transparent, or the all-zero "no data"). */
export function terrarium(r:number, g:number, b:number, a = 255):number|null {
  const height = r * 256 + g + b / 256 - 32768
  return a === 0 || height < -11000 || height > 9000 ? null : height
}
/** Position in tile units at a zoom: the whole world is 2^z tiles across. */
export function tilePoint([lon, lat]:Pair, zoom:number):Pair {
  const n = 2 ** zoom, latitude = radians(Math.max(-85.0511, Math.min(85.0511, lat)))
  return [(lon + 180) / 360 * n, (1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2 * n]
}
/** Ground metres covered by one pixel of a tile image at this latitude. */
export const groundResolution = (latitude:number, zoom:number, pixels:number) => EARTH * Math.cos(radians(latitude)) / (2 ** zoom * pixels)
/** The point a distance away along a compass bearing. Sections are short, so the ground is taken as flat. */
export function destination([lon, lat]:Pair, bearing:number, metres:number):Pair {
  const north = Math.cos(radians(bearing)) * metres, east = Math.sin(radians(bearing)) * metres, degree = 2 * Math.PI * 6371008.8 / 360
  return [lon + east / (degree * Math.cos(radians(lat))), lat + north / degree]
}
/** A straight section of a given length, centred on a point, along a compass bearing. */
export const sectionThrough = (point:Pair, bearing:number, metres:number):Pair[] =>
  [destination(point, bearing + 180, metres / 2), destination(point, bearing, metres / 2)].map(([x, y]) => [Math.round(x * 1e7) / 1e7, Math.round(y * 1e7) / 1e7] as Pair)
export const lineLength = (line:readonly Pair[]) => line.slice(1).reduce((sum, point, index) => sum + metresBetween(line[index]!, point), 0)

/** Evenly spaced stations along a line, both ends included. */
export function stations(line:readonly Pair[], count:number):{distance:number; point:Pair}[] {
  const total = lineLength(line)
  if (line.length < 2 || !(total > 0) || count < 2) return []
  const out:{distance:number; point:Pair}[] = []
  let leg = 0, before = 0, span = metresBetween(line[0]!, line[1]!)
  for (let index = 0; index < count; index++) {
    const distance = total * index / (count - 1)
    while (leg < line.length - 2 && distance > before + span) { before += span; leg++; span = metresBetween(line[leg]!, line[leg + 1]!) }
    const share = span > 0 ? Math.min(1, Math.max(0, (distance - before) / span)) : 0, [ax, ay] = line[leg]!, [bx, by] = line[leg + 1]!
    out.push({distance, point:[ax + (bx - ax) * share, ay + (by - ay) * share]})
  }
  return out
}
export const tileKey = (zoom:number, x:number, y:number) => zoom + '/' + x + '/' + y
/** The finest zoom the source has at which the stations fall on at most `limit` tiles. */
export function sectionZoom(line:readonly Pair[], source:Pick<ElevationSource, 'minzoom'|'maxzoom'>, limit = 12) {
  for (let zoom = Math.min(source.maxzoom, 22); zoom > source.minzoom; zoom--) if (tilesFor(line, zoom).length <= limit) return zoom
  return source.minzoom
}
export function tilesFor(line:readonly Pair[], zoom:number):{x:number; y:number}[] {
  const seen = new Map<string, {x:number; y:number}>(), world = 2 ** zoom
  // Closely enough spaced that no tile the line crosses is stepped over.
  const steps = Math.max(2, Math.min(4000, Math.ceil(line.slice(1).reduce((sum, point, index) => {
    const [ax, ay] = tilePoint(line[index]!, zoom), [bx, by] = tilePoint(point, zoom)
    return sum + Math.hypot(bx - ax, by - ay)
  }, 0) * 4) + 1))
  for (const {point} of stations(line, steps)) {
    const [x, y] = tilePoint(point, zoom), tile = {x:((Math.floor(x) % world) + world) % world, y:Math.floor(y)}
    if (tile.y >= 0 && tile.y < world) seen.set(tileKey(zoom, tile.x, tile.y), tile)
  }
  return [...seen.values()]
}
/** Elevation at a point from the tile that holds it: the mean of the four pixels around it, weighted by nearness. */
export function elevationAt(point:Pair, zoom:number, read:(x:number, y:number) => ElevationTile|null|undefined):number|null {
  const [tx, ty] = tilePoint(point, zoom), world = 2 ** zoom, x = Math.floor(tx), y = Math.floor(ty)
  const tile = read(((x % world) + world) % world, y)
  if (!tile || tile.size < 1 || tile.data.length < tile.size * tile.size * 4) return null
  const px = Math.min(tile.size - 1, Math.max(0, (tx - x) * tile.size - .5)), py = Math.min(tile.size - 1, Math.max(0, (ty - y) * tile.size - .5))
  const x0 = Math.floor(px), y0 = Math.floor(py), x1 = Math.min(tile.size - 1, x0 + 1), y1 = Math.min(tile.size - 1, y0 + 1), fx = px - x0, fy = py - y0
  let sum = 0, weight = 0
  for (const [column, row, share] of [[x0, y0, (1 - fx) * (1 - fy)], [x1, y0, fx * (1 - fy)], [x0, y1, (1 - fx) * fy], [x1, y1, fx * fy]] as const) {
    const at = (row * tile.size + column) * 4, height = terrarium(tile.data[at]!, tile.data[at + 1]!, tile.data[at + 2]!, tile.data[at + 3]!)
    if (height !== null && share > 0) { sum += height * share; weight += share }
  }
  // Mostly missing ground is not ground: a value is given only where at least half of it was measured.
  return weight >= .5 ? sum / weight : null
}
/** How many stations a section deserves: one per pixel of the elevation data, never more than `most`. */
export const stationCount = (lengthMetres:number, pixelMetres:number, most = 400) =>
  Math.max(2, Math.min(most, Math.floor(lengthMetres / Math.max(pixelMetres, .01)) + 1))
export function sampleProfile(line:readonly Pair[], zoom:number, count:number, read:(x:number, y:number) => ElevationTile|null|undefined):Sample[] {
  return stations(line, count).map(station => ({...station, elevation:elevationAt(station.point, zoom, read)}))
}

export interface Measures {
  lengthMetres:number
  /** Share of the line that has elevation data, 0 to 1. */
  known:number
  lowest:number|null; highest:number|null
  /** End minus start, when both ends are known. */
  endToEnd:number|null
  /** The steepest stretch between neighbouring stations, and the ground distance it was measured over. */
  steepest:{degrees:number; at:number; overMetres:number}|null
  /** The greatest height change found within `stepWindowMetres` of ground: the nearest this data comes to a face height. */
  step:{heightMetres:number; from:number; to:number}|null
  stepWindowMetres:number
}
export function measures(samples:readonly Sample[], stepWindowMetres = 10):Measures {
  const known = samples.filter(sample => sample.elevation !== null), heights = known.map(sample => sample.elevation!)
  const first = samples[0], last = samples.at(-1)
  let steepest:Measures['steepest'] = null, step:Measures['step'] = null
  for (let index = 1; index < samples.length; index++) {
    const a = samples[index - 1]!, b = samples[index]!
    if (a.elevation === null || b.elevation === null || !(b.distance > a.distance)) continue
    const degrees = Math.atan2(Math.abs(b.elevation - a.elevation), b.distance - a.distance) * 180 / Math.PI
    if (!steepest || degrees > steepest.degrees) steepest = {degrees, at:(a.distance + b.distance) / 2, overMetres:b.distance - a.distance}
  }
  for (let from = 0; from < samples.length; from++) {
    const a = samples[from]!
    if (a.elevation === null) continue
    for (let to = from + 1; to < samples.length && samples[to]!.distance - a.distance <= stepWindowMetres + 1e-9; to++) {
      const b = samples[to]!
      if (b.elevation === null) continue
      const height = Math.abs(b.elevation - a.elevation)
      if (!step || height > step.heightMetres) step = {heightMetres:height, from:a.distance, to:b.distance}
    }
  }
  return {lengthMetres:last?.distance ?? 0, known:samples.length ? known.length / samples.length : 0,
    lowest:heights.length ? Math.min(...heights) : null, highest:heights.length ? Math.max(...heights) : null,
    endToEnd:first && last && first.elevation !== null && last.elevation !== null ? last.elevation - first.elevation : null,
    steepest, step, stepWindowMetres}
}
/** Between two stations: ground distance, height difference and the angle of the straight line joining them. Null where either is unknown. */
export function between(a:Sample|undefined, b:Sample|undefined) {
  if (!a || !b || a.elevation === null || b.elevation === null) return null
  const distance = Math.abs(b.distance - a.distance), height = b.elevation - a.elevation
  return {distanceMetres:distance, heightMetres:height, directMetres:Math.hypot(distance, height), degrees:distance > 0 ? Math.atan2(Math.abs(height), distance) * 180 / Math.PI : null}
}
/** The compass bearing the ground falls towards at a point, from elevations a step away on four sides. Null on flat or unknown ground. */
export function fallBearing(point:Pair, stepMetres:number, elevation:(point:Pair) => number|null):number|null {
  const [north, east, south, west] = [0, 90, 180, 270].map(bearing => elevation(destination(point, bearing, stepMetres)))
  if (north == null || east == null || south == null || west == null) return null
  const dNorth = (north - south) / (2 * stepMetres), dEast = (east - west) / (2 * stepMetres)
  if (Math.hypot(dNorth, dEast) < .02) return null
  return (Math.atan2(-dEast, -dNorth) * 180 / Math.PI + 360) % 360
}
/** The station nearest a point, and how far the point lies from the line there. */
export function nearestStation(samples:readonly Sample[], point:Pair) {
  let best:{index:number; offsetMetres:number}|null = null
  samples.forEach((sample, index) => { const offset = metresBetween(sample.point, point); if (!best || offset < best.offsetMetres) best = {index, offsetMetres:offset} })
  return best as {index:number; offsetMetres:number}|null
}
export interface Chart {
  /** One polyline per unbroken stretch of known ground, in chart units. */
  runs:[number, number][][]
  x:(distance:number) => number; y:(elevation:number) => number
  /** How many times taller the drawing is than the ground it shows. */
  exaggeration:number
  floor:number; ceiling:number
}
/** Lays a profile out in a box. Height is drawn true to length where that leaves it readable, and stretched (and said so) where it would be flat. */
export function chart(samples:readonly Sample[], width:number, height:number, pad = {left:44, right:10, top:10, bottom:22}):Chart|null {
  const summary = measures(samples)
  if (summary.lowest === null || summary.highest === null || !(summary.lengthMetres > 0)) return null
  const w = width - pad.left - pad.right, h = height - pad.top - pad.bottom
  const relief = Math.max(summary.highest - summary.lowest, 1), margin = relief * .08
  const floor = summary.lowest - margin, ceiling = summary.highest + margin
  const xScale = w / summary.lengthMetres, yScale = h / (ceiling - floor)
  const x = (distance:number) => pad.left + distance * xScale, y = (elevation:number) => pad.top + (ceiling - elevation) * yScale
  const runs:[number, number][][] = []
  let run:[number, number][] = []
  for (const sample of samples) {
    if (sample.elevation === null) { if (run.length) runs.push(run); run = []; continue }
    run.push([x(sample.distance), y(sample.elevation)])
  }
  if (run.length) runs.push(run)
  return {runs, x, y, exaggeration:yScale / xScale, floor, ceiling}
}
