export interface Grade {system: string; value: string}
export interface Rock {
  id: string
  kind: string
  name: string
  description: string
  parentId: string | null
  revision: number
  grade: Grade | null
  stage: string
  review?: string
  ratings?: {grade: {editableInRockDev: boolean; baseline: Grade | null}}
  presentation?: {photoId: string | null}
  spatial: {point: Point | null}
}
export interface Point {type: 'Point'; coordinates: [number, number]}
export const recordPath = '/v1/rockdev/climbing/records'
export const browsePath = '/v7/rockdev/browse'
export const physical = ['BOULDER','CLIFF']
export const climbs = ['PROBLEM', 'ROUTE', 'PITCH']

export function segment(id: string) {
  // A record ID is opaque. Never let a user-controlled value select another API.
  if (!id || id.length > 512 || /^[.]{1,2}$|[\s\x00-\x1f\x7f/\\%?#]/u.test(id)) return null
  try {return encodeURIComponent(id)} catch {return null}
}

export function link(url: string | null) {
  if (!url) return undefined
  try {
    const target = new URL(url)
    return target.protocol === 'https:' && !target.username && !target.password ? target.href : undefined
  } catch {return undefined}
}

export interface Values {name: string; description: string; grade: string}
export function initial(record: Rock): Values {
  const grade = record.ratings?.grade ?? null
  return {name: record.name, description: record.description,
    grade: (grade?.editableInRockDev ? grade.baseline : record.grade)?.value ?? ''}
}

export function fields(kind: string, value: Values, existing?: Rock) {
  const from = existing ? initial(existing) : null
  const canRate = climbs.includes(kind) && (!existing || existing.ratings?.grade.editableInRockDev !== false)
  const system = existing?.ratings?.grade.baseline?.system ?? existing?.grade?.system ?? (kind === 'PROBLEM' ? 'Font' : 'French')
  const grade = value.grade.trim()
  const name = value.name.trim()
  return {
    ...(name === from?.name ? {} : {name}),
    ...(value.description === from?.description ? {} : {description:value.description}),
    ...(canRate && grade !== from?.grade ? {grade:grade ? {value:grade,system} : null} : {})
  }
}

export function createRecord(id: string, kind: string, value: Values, parent: Rock | null, point: Point | null) {
  return {
    id, kind, revision:1, visibility:'PUBLIC', generated:false, stage:'DEVELOPMENT_STARTED',
    parentId:parent?.id ?? null, grade:null, ...fields(kind,value),
    spatial:{point, footprint:null, horizontalUncertaintyMetres:null, precision:'UNKNOWN', evidenceIds:[],
      ...(point ? {measurement:{method:'MANUAL', observedAt:null}} : {})},
    ...(kind === 'CLIFF' ? {cliff:{schemaVersion:1,heightMetres:null,aspectDegrees:null,notes:''}} : {}),
    ...(['ROUTE','PITCH'].includes(kind) ? {roped:{schemaVersion:1,protectionStyle:'UNKNOWN',lengthMetres:null,
      boltCount:null,gearNotes:'',firstAscent:'',obligatoryGrade:null,aidGrade:null,seriousness:null,equipmentObservations:[]}} : {}),
    ...(kind === 'ROUTE' ? {route:{schemaVersion:1,pitchIds:[],pitchSequenceComplete:false,statedPitchCount:null,
      variantOfId:null,belays:[],startDirections:'',startSegmentIds:[],descents:[]}} : {}),
    ...(kind === 'PITCH' ? {pitch:{schemaVersion:1,startBelayId:null,endBelayId:null}} : {}),
    establishment:[], media:[], sources:[], characteristics:[], sectorIds:[], sectorId:null,
    parkingId:null, segmentIds:[], line:null
  }
}

export function hasParent(kind: string, parent: string) {
  if (physical.includes(kind)) return parent === 'SECTOR'
  if (kind === 'PITCH') return parent === 'ROUTE'
  return climbs.includes(kind) && (physical.includes(parent) || parent === 'SECTOR')
}

/** A map location handed over in the URL as "<longitude>,<latitude>", rounded to about a centimetre. */
export function mapPoint(value: string | null): [number, number] | null {
  const match = /^(-?\d{1,3}(?:\.\d{1,7})?),(-?\d{1,2}(?:\.\d{1,7})?)$/.exec(value ?? '')
  if (!match) return null
  const lon = Number(match[1]), lat = Number(match[2])
  return Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null
}
export function formatMapPoint([lon, lat]: readonly [number, number]) {
  return lon.toFixed(7).replace(/\.?0+$/, '') + ',' + lat.toFixed(7).replace(/\.?0+$/, '')
}
