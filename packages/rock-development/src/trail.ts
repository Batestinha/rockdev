export type Coordinate = [number, number]
export type Shape = {type:'LineString';coordinates:Coordinate[]} | {type:'MultiLineString';coordinates:Coordinate[][]}

// The form accepts latitude first. GeoJSON stores longitude first.
export function parseTrail(text: string): Shape | null {
  const lines = text.trim().split(/\n/)
  if (lines.length < 2 || lines.length > 16384) return null
  const coordinates: Coordinate[] = []
  for (const line of lines) {
    const pair = line.trim().split(/\s+/)
    if (pair.length !== 2 || !pair.every(n=>/^[+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(n))) return null
    const lat = Number(pair[0]!.replace(',','.'))
    const lon = Number(pair[1]!.replace(',','.'))
    if (Math.abs(lat)>85 || Math.abs(lon)>180) return null
    coordinates.push([lon,lat])
  }
  const [x,y] = coordinates[0]!
  if (!coordinates.some(([lon,lat]) => x!==lon || y!==lat)) return null
  return {type:'LineString',coordinates}
}

// Local equirectangular sketch. All branch runs share the same scale.
export function outline(geometry:Shape) {
  const runs = geometry.type==='LineString' ? [geometry.coordinates] : geometry.coordinates
  const all = runs.flat()
  const xs = all.map(([x])=>x), ys = all.map(([,y])=>y)
  const west = Math.min(...xs), south = Math.min(...ys)
  const east = Math.max(...xs), north = Math.max(...ys)
  const adjustment = Math.cos((north+south)*Math.PI/360)
  const scale = Math.min(290/((east-west)*adjustment),130/(north-south))
  if (!Number.isFinite(scale)) return []
  return runs.map(run=>run.map(([lon,lat])=>{
    const x = 160 + (lon - (west+east)/2) * adjustment * scale
    const y = 80 - (lat - (north+south)/2) * scale
    return x.toFixed(2)+','+y.toFixed(2)
  }).join(' '))
}
