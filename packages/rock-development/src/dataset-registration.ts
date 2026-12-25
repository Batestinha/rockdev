// What the dataset registration wizard knows without asking anyone: file names a proxy will pass unchanged, how a file
// is cut into parts, how a draft becomes a declaration, and where a feature falls on a small sketch of its region.
// The catalogue (RockExplorer Geography) decides everything else.

export type DatasetKind = 'POINT_CLOUD'|'ELEVATION'|'IMAGERY'|'GEOLOGY'|'FEATURES'|'LEADS'
export const datasetKinds: readonly DatasetKind[] = ['POINT_CLOUD','ELEVATION','IMAGERY','GEOLOGY','FEATURES','LEADS']
/** File endings a person may choose for each kind. The catalogue checks the content, not the ending. */
export const kindFiles: Record<DatasetKind,string> = {
  POINT_CLOUD:'.las,.laz', ELEVATION:'.tif,.tiff,.asc', IMAGERY:'.tif,.tiff',
  GEOLOGY:'.gpkg,.shp,.shx,.dbf,.prj,.cpg,.geojson,.json', FEATURES:'.geojson,.json,.kml,.gpkg,.pbf', LEADS:'.csv,.gpx,.geojson,.json'
}
/** Services a kind can be read from instead of files. */
export const kindServices: Record<DatasetKind,readonly string[]> = {
  POINT_CLOUD:['COPC'], ELEVATION:['COG'], IMAGERY:['COG','XYZ','WMTS'], GEOLOGY:['WFS'], FEATURES:[], LEADS:[]
}
export const featureClasses = ['BOULDER','CLIFF','ROCK_OUTCROP','SCREE','CAVE','QUARRY','ROCK_AREA','GEOLOGY_UNIT','BARRIER','ACCESS','CONTEXT'] as const
export const UPLOAD_PART_BYTES = 4 * 1024 * 1024

/** The name a file is sent under: the same before and after URL encoding. The name the person chose stays the title. */
export function uploadName(name: string, taken: ReadonlySet<string> = new Set()): string {
  const dot = /\.[A-Za-z0-9]{1,12}$/.test(name) ? name.lastIndexOf('.') : -1
  const clean = (text: string) => text.normalize('NFKD').replace(/\p{M}+/gu,'').replace(/[^A-Za-z0-9._-]+/g,'-').replace(/\.{2,}/g,'.').replace(/^[^A-Za-z0-9]+|[-.]+$/g,'')
  const ending = dot > 0 ? clean(name.slice(dot + 1)).toLowerCase().slice(0,12) : ''
  const stem = clean(dot > 0 ? name.slice(0,dot) : name).slice(0,160) || 'file'
  let candidate = ending ? `${stem}.${ending}` : stem
  for (let n = 2; taken.has(candidate); n++) candidate = ending ? `${stem}-${n}.${ending}` : `${stem}-${n}`
  return candidate
}
/** A shapefile's parts must keep one stem, so its files are renamed together. */
export function uploadNames(names: readonly string[]): string[] {
  const taken = new Set<string>(), stems = new Map<string,string>()
  return names.map(name => {
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0,dot) : name, ending = dot > 0 ? name.slice(dot) : ''
    const sidecar = /^\.(shp|shx|dbf|prj|cpg)$/i.test(ending)
    let sent: string
    if (sidecar && stems.has(stem.toLowerCase())) sent = uploadName(stems.get(stem.toLowerCase())! + ending)
    else { sent = uploadName(name,taken); if (sidecar) stems.set(stem.toLowerCase(),sent.slice(0,sent.lastIndexOf('.'))) }
    taken.add(sent)
    return sent
  })
}
/** The byte ranges of a file's parts, from the offset the catalogue already holds. An empty file is one empty part. */
export function fileParts(size: number, held = 0, part = UPLOAD_PART_BYTES): {offset:number; end:number; final:boolean}[] {
  if (!Number.isSafeInteger(size) || size < 0 || held < 0 || held > size) throw Error('Invalid upload range')
  const parts = []
  for (let offset = held; offset < size || (size === 0 && !parts.length); offset += part) {
    const end = Math.min(size,offset + part)
    parts.push({offset,end,final:end === size})
    if (size === 0) break
  }
  return parts
}

export interface Rule {field:string; values:string; class:string; suitability:string}
export interface Draft {
  key:string; title:string; crs:string; verticalUnit:string; verticalDatum:string; resolution:string; acquired:string
  layer:string; idField:string; nameField:string; longitudeField:string; latitudeField:string; rules:Rule[]; defaultClass:string
  ground:string; ignore:string; band:string; scale:string; offset:string; noData:string
  licence:string; attribution:string; sourceUrl:string; processing:boolean; offline:boolean; redistribution:boolean
}
export const emptyDraft = (): Draft => ({key:'',title:'',crs:'',verticalUnit:'UNKNOWN',verticalDatum:'',resolution:'',acquired:'',
  layer:'',idField:'',nameField:'',longitudeField:'',latitudeField:'',rules:[],defaultClass:'',ground:'2',ignore:'7, 18',band:'1',scale:'1',offset:'0',noData:'',
  licence:'',attribution:'',sourceUrl:'',processing:false,offline:false,redistribution:false})
/** An identifier made from a title: lower case, hyphens, starting with a letter. */
export function keyOf(title: string): string {
  const key = title.toLowerCase().normalize('NFKD').replace(/\p{M}+/gu,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').replace(/^([^a-z])/, 'd-$1').slice(0,60).replace(/-+$/,'')
  return key.length < 2 ? (key || 'dataset') + '-1' : key
}
const numbers = (text: string) => text.split(/[\s,;]+/).filter(Boolean).map(Number).filter(value => Number.isInteger(value) && value >= 0 && value <= 255)
const number = (text: string) => text.trim() === '' || !Number.isFinite(Number(text.replace(',','.'))) ? null : Number(text.replace(',','.'))
const VECTOR: ReadonlySet<string> = new Set(['GEOJSON','KML','GEOPACKAGE','SHAPEFILE','OSM_PBF','CSV','GPX','WFS'])
/** The declaration the catalogue receives. Empty answers are sent as unknown, never as a guess. */
export function declarationOf(draft: Draft, format: string, detectors: readonly string[] = []): Record<string,unknown> {
  const vector = VECTOR.has(format), points = ['LAS','LAZ','COPC'].includes(format), raster = ['GEOTIFF','COG','ASCII_GRID'].includes(format)
  const text = (value: string) => value.trim() || null
  return {
    key:draft.key.trim(), title:draft.title.trim(), crs:text(draft.crs)?.toUpperCase() ?? null,
    vertical:{unit:draft.verticalUnit, datum:text(draft.verticalDatum), system:null},
    resolutionMetres:number(draft.resolution), acquired:text(draft.acquired),
    mapping:{
      layer:vector ? text(draft.layer) : null,
      fields:vector ? {id:text(draft.idField), name:text(draft.nameField), longitude:text(draft.longitudeField), latitude:text(draft.latitudeField)} : {},
      rules:vector ? draft.rules.filter(rule => rule.field.trim() && rule.values.trim() && rule.class).map(rule => ({field:rule.field.trim(),
        equals:rule.values.split(/[,;\n]+/).map(value => value.trim()).filter(Boolean), class:rule.class,
        ...(rule.suitability ? {suitability:rule.suitability} : {})})) : [],
      ...(vector && draft.defaultClass ? {defaultClass:draft.defaultClass} : {}),
      ...(points ? {points:{ground:numbers(draft.ground), ignore:numbers(draft.ignore)}} : {}),
      ...(raster ? {raster:{band:number(draft.band) ?? 1, scale:number(draft.scale) ?? 1, offset:number(draft.offset) ?? 0, noData:number(draft.noData)}} : {})
    },
    rights:{licence:draft.licence.trim(), attribution:draft.attribution.trim(), sourceUrl:text(draft.sourceUrl),
      processingAllowed:draft.processing, offlineAllowed:draft.offline, redistributionAllowed:draft.redistribution},
    detectors:[...detectors]
  }
}
type Stored = {key?:string; title?:string; crs?:string|null; vertical?:{unit?:string; datum?:string|null}|null; resolutionMetres?:number|null; acquired?:string|null
  mapping?:{layer?:string|null; fields?:Record<string,string|null>; rules?:{field:string; equals?:string[]; matches?:string; class:string; suitability?:string}[]; defaultClass?:string|null
    points?:{ground?:number[]; ignore?:number[]}|null; raster?:{band?:number; scale?:number; offset?:number; noData?:number|null}|null}
  rights?:{licence?:string; attribution?:string; sourceUrl?:string|null; processingAllowed?:boolean; offlineAllowed?:boolean; redistributionAllowed?:boolean}}
/** A draft from what the catalogue holds: the stored declaration where one exists, otherwise what the inspection suggests. */
export function draftOf(stored: Stored|null, suggestion: Stored, identity: Partial<Draft> = {}): Draft {
  const from = stored ?? suggestion, mapping = from.mapping ?? {}, fields = mapping.fields ?? {}, raster = mapping.raster ?? {}, points = mapping.points
  const base = emptyDraft()
  const show = (value: number|null|undefined, fallback: string) => value === null || value === undefined ? fallback : String(value)
  return {...base,
    key:from.key ?? '', title:from.title ?? '', crs:from.crs ?? '', verticalUnit:from.vertical?.unit ?? 'UNKNOWN', verticalDatum:from.vertical?.datum ?? '',
    resolution:show(from.resolutionMetres,''), acquired:from.acquired ?? '',
    layer:mapping.layer ?? '', idField:fields.id ?? '', nameField:fields.name ?? '', longitudeField:fields.longitude ?? '', latitudeField:fields.latitude ?? '',
    rules:(mapping.rules ?? []).filter(rule => rule.equals).map(rule => ({field:rule.field, values:rule.equals!.join(', '), class:rule.class, suitability:rule.suitability ?? ''})),
    defaultClass:mapping.defaultClass ?? '',
    ground:points?.ground ? points.ground.join(', ') : base.ground, ignore:points?.ignore ? points.ignore.join(', ') : base.ignore,
    band:show(raster.band,'1'), scale:show(raster.scale,'1'), offset:show(raster.offset,'0'), noData:show(raster.noData,''),
    licence:stored?.rights?.licence ?? '', attribution:stored?.rights?.attribution ?? '', sourceUrl:stored?.rights?.sourceUrl ?? '',
    processing:stored?.rights?.processingAllowed ?? false, offline:stored?.rights?.offlineAllowed ?? false, redistribution:stored?.rights?.redistributionAllowed ?? false,
    ...identity}
}
/** What the source itself states and what was typed at the start: kept at once, so a registration can be resumed. */
export function statedDraft(identity: Partial<Draft>, inspection: {crs:{declared:string|null}; vertical:{unit:string; datum:string|null}|null}): Draft {
  return {...emptyDraft(), ...identity, crs:inspection.crs.declared ?? '', verticalUnit:inspection.vertical?.unit ?? 'UNKNOWN', verticalDatum:inspection.vertical?.datum ?? ''}
}
/** A registration opened again: what the inspection suggests fills only what the stored draft leaves open. */
export function resumedDraft(stored: Stored|null, suggestion: Stored): Draft {
  const draft = draftOf(stored,suggestion), suggested = draftOf(null,suggestion)
  for (const field of ['idField','nameField','longitudeField','latitudeField','resolution','noData'] as const) if (!draft[field]) draft[field] = suggested[field]
  return draft
}

export function bytes(value: number, lang: string): string {
  const units = ['B','kB','MB','GB','TB']
  let size = value, unit = 0
  while (size >= 1000 && unit < units.length - 1) { size /= 1000; unit++ }
  return size.toLocaleString(lang,{maximumFractionDigits:size < 10 && unit ? 1 : 0}) + ' ' + units[unit]
}
export function duration(seconds: number, t: (english: string, portuguese: string) => string): string {
  if (seconds < 90) return t(`${Math.max(1,Math.round(seconds))} s`,`${Math.max(1,Math.round(seconds))} s`)
  if (seconds < 5400) return t(`${Math.round(seconds / 60)} min`,`${Math.round(seconds / 60)} min`)
  if (seconds < 172800) return t(`${Math.round(seconds / 3600)} h`,`${Math.round(seconds / 3600)} h`)
  return t(`${Math.round(seconds / 86400)} days`,`${Math.round(seconds / 86400)} dias`)
}

type Position = readonly [number,number]
export type SketchGeometry = {type:string; coordinates?:unknown; geometries?:SketchGeometry[]}
/** Places longitude and latitude in a box of the given width, keeping the ground's proportions at the box's latitude. */
export function sketch(bounds: readonly [number,number,number,number], width = 320, maximumHeight = 320) {
  const [west,south,east,north] = bounds, stretch = Math.max(.05,Math.cos((south + north) / 2 * Math.PI / 180))
  const spanX = Math.max(1e-9,(east - west) * stretch), spanY = Math.max(1e-9,north - south)
  const scale = Math.min(width / spanX,maximumHeight / spanY), w = spanX * scale, h = spanY * scale
  const point = ([lon,lat]: Position): [number,number] => [Math.round((lon - west) * stretch * scale * 10) / 10, Math.round((north - lat) * scale * 10) / 10]
  const ring = (positions: readonly Position[]) => positions.map((position,index) => (index ? 'L' : 'M') + point(position).join(' ')).join('')
  /** SVG path data of a geometry's lines and outlines, and its points apart. */
  function draw(geometry: SketchGeometry): {path:string; points:[number,number][]} {
    const c = geometry.coordinates as never
    switch (geometry.type) {
      case 'Point': return {path:'', points:[point(c)]}
      case 'MultiPoint': return {path:'', points:(c as Position[]).map(point)}
      case 'LineString': return {path:ring(c), points:[]}
      case 'MultiLineString': return {path:(c as Position[][]).map(ring).join(''), points:[]}
      case 'Polygon': return {path:(c as Position[][]).map(part => ring(part) + 'Z').join(''), points:[]}
      case 'MultiPolygon': return {path:(c as Position[][][]).flat().map(part => ring(part) + 'Z').join(''), points:[]}
      case 'GeometryCollection': {
        const parts = (geometry.geometries ?? []).map(draw)
        return {path:parts.map(part => part.path).join(''), points:parts.flatMap(part => part.points)}
      }
      default: return {path:'', points:[]}
    }
  }
  return {width:Math.round(w), height:Math.round(h), point, draw}
}
/** The box around two boxes; either may be missing. */
export function around(a: readonly number[]|null|undefined, b: readonly number[]|null|undefined): [number,number,number,number]|null {
  const boxes = [a,b].filter((box): box is readonly number[] => !!box && box.length === 4 && box.every(Number.isFinite))
  if (!boxes.length) return null
  return [Math.min(...boxes.map(box => box[0]!)),Math.min(...boxes.map(box => box[1]!)),Math.max(...boxes.map(box => box[2]!)),Math.max(...boxes.map(box => box[3]!))]
}
