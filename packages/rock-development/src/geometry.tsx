import {useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {Check, LocateFixed, Map as MapIcon, Undo2} from 'lucide-react'
import type {CanvasDrawing, CanvasGeometry, Context} from '@rock/contract'
import {can, kindName, Read, Row, useSave} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {segment} from './records.js'
import {centre, circle, formatArea, metresBetween, outerRing, type Outline, type Pair} from './shapes.js'

type Footprint = {type:'Polygon'; coordinates:number[][][]} | {type:'MultiPolygon'; coordinates:number[][][][]}
interface PointGeometry {type:'Point'; coordinates:Pair}
/** The owner's presentation of one place, as RockDev transports it. Revisions are the owner's. */
export interface Place {
  placeId:string; name:string; kind:string; lifecycle:string; aggregateRevision:number; geometryRevision:number
  location?:PointGeometry|null; labelPoint?:PointGeometry|null; footprint?:Footprint|null
  record:{spatial:{measurement?:{method:string}}; searchArea?:{target:string}}
}
export interface PlaceDetail {place:Place; capabilities?:{position:{transport:string}; geometry:{transport:string}}}
export const placePath = (id:string) => { const key = segment(id); return key ? '/v4/rockdev/places/' + key : null }

const issueText = (issue:CanvasDrawing['issues'][number], shape:CanvasDrawing['shape'], t:Context['t']) => ({
  TOO_FEW_POINTS:shape === 'polygon' ? t('Mark at least three corners on the map.', 'Marque pelo menos três cantos no mapa.')
    : shape === 'line' ? t('Mark at least two points on the map.', 'Marque pelo menos dois pontos no mapa.')
    : t('Tap the map to set the position.', 'Toque no mapa para definir a posição.'),
  SELF_INTERSECTION:t('The outline crosses itself. Move a corner so it does not.', 'O contorno cruza-se. Mova um canto para o evitar.'),
  TOO_MANY_POINTS:t('Too many points. Remove some.', 'Demasiados pontos. Remova alguns.'),
  OUT_OF_RANGE:t('A point lies outside the map.', 'Um ponto está fora do mapa.')
}[issue])

/** What the drawing still needs, in words; nothing once it can be saved. */
export function DrawingStatus({ctx, drawing}: {ctx:Context; drawing:CanvasDrawing|null}) {
  if (!drawing || !drawing.issues.length) return null
  return <small role="status">{drawing.issues.map(issue => issueText(issue, drawing.shape, ctx.t)).join(' ')}</small>
}

/** Explains a refused save in the owner's own words when it gave any, under the translated lead from useSave. */
export function Refusal({failure}: {failure:{status:number|null; detail?:string|undefined}|undefined}) {
  return failure?.status === 409 && failure.detail ? <small role="note">{failure.detail}</small> : null
}

const coordinate = (value:string, limit:number) => {
  const number = Number(value.trim().replace(',', '.'))
  return value.trim() && Number.isFinite(number) && Math.abs(number) <= limit ? number : null
}
const shown = ([lon, lat]:Pair) => lat.toFixed(6) + ', ' + lon.toFixed(6)

/**
 * One position chosen on Explore's map: tap to place it, drag to adjust, or take it from the device's GPS. Typed
 * coordinates stay available below, and are the only way while the map is not shown.
 */
export function usePoint(ctx:Context, id:string|null, label:string, initial:Pair|null, reference?:readonly CanvasGeometry[]) {
  const {t} = ctx
  const {canvas, drawing} = useDrawing(id ? {id, shape:'point', label, initial:initial ? {type:'Point', coordinates:initial} : null, reference} : null)
  const [manual, setManual] = useState<Pair|null>(null)
  const [fix, setFix] = useState<{point:Pair; accuracy:number; at:string}|null>(null)
  const [locating, locate] = useState<'busy'|'failed'|null>(null)
  const drawn = drawing?.geometry?.type === 'Point' ? drawing.geometry.coordinates : null
  // Until the canvas has taken the drawing over, the position is the one the tool was opened with.
  const point = canvas.available ? (drawing ? drawn : initial) : manual ?? initial
  // A GPS fix describes the point only while the point is still where the fix put it.
  const measured = fix && point && metresBetween(fix.point, point) < 0.05 ? fix : null
  function place(next:Pair) {
    setManual(next)
    if (canvas.available) canvas.replace({type:'Point', coordinates:next})
  }
  function useGps() {
    if (!('geolocation' in navigator)) return locate('failed')
    locate('busy')
    navigator.geolocation.getCurrentPosition(position => {
      const next:Pair = [Math.round(position.coords.longitude * 1e7) / 1e7, Math.round(position.coords.latitude * 1e7) / 1e7]
      setFix({point:next, accuracy:position.coords.accuracy, at:new Date(position.timestamp).toISOString()})
      place(next); locate(null)
    }, () => locate('failed'), {enableHighAccuracy:true, timeout:20000, maximumAge:5000})
  }
  const element = <div className="rd-stack" data-point={point ? shown(point) : ''}>
    <Row icon={<MapIcon/>} title={point ? shown(point) : t('No position yet', 'Ainda sem posição')}
      subtitle={measured ? t('From GPS', 'Do GPS') + ' · ±' + Math.round(measured.accuracy) + ' m'
        : canvas.available ? t('Tap the map to place it. Drag the point to adjust.', 'Toque no mapa para a marcar. Arraste o ponto para ajustar.')
        : t('Open the map to place it, or enter coordinates.', 'Abra o mapa para a marcar ou introduza coordenadas.')}/>
    <div className="rd-actions">
      <Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map', 'Ver mapa')}</Button>
      <Button icon={<LocateFixed/>} busy={locating === 'busy'} onClick={useGps}>{t('Use my position', 'Usar a minha posição')}</Button>
    </div>
    {locating === 'failed' && <small role="status">{t('The device did not give a position.', 'O dispositivo não indicou uma posição.')}</small>}
    <details><summary>{t('Enter coordinates', 'Introduzir coordenadas')}</summary>
      <Coordinates key={point ? shown(point) : ''} ctx={ctx} point={point} apply={place}/>
    </details>
  </div>
  const dirty = canvas.available ? !!drawing?.dirty : !!manual
  return {point, measured, dirty, element, reset:() => { setManual(null); setFix(null) }}
}
/** Typed coordinates, applied on request: the secondary way to place a point. */
function Coordinates({ctx, point, apply}: {ctx:Context; point:Pair|null; apply:(point:Pair) => void}) {
  const {t} = ctx
  const [lat, setLat] = useState(point ? String(point[1]) : '')
  const [lon, setLon] = useState(point ? String(point[0]) : '')
  const a = coordinate(lat, 85), o = coordinate(lon, 180)
  return <div className="rd-grid">
    <label>{t('Latitude', 'Latitude')}<Input inputMode="decimal" value={lat} onChange={e => setLat(e.target.value)}/></label>
    <label>{t('Longitude', 'Longitude')}<Input inputMode="decimal" value={lon} onChange={e => setLon(e.target.value)}/></label>
    <div className="rd-actions"><Button disabled={a === null || o === null} onClick={() => apply([o!, a!])}>{t('Use these coordinates', 'Usar estas coordenadas')}</Button></div>
  </div>
}

/** Move a boulder or cliff by dragging its point on the map. */
export function Reposition({ctx, id}: {ctx:Context; id:string}) {
  return <Read<PlaceDetail> ctx={ctx} path={placePath(id)}>{detail => <RepositionForm ctx={ctx} original={detail.place}/>}</Read>
}
function RepositionForm({ctx, original}: {ctx:Context; original:Place}) {
  const {t} = ctx
  const [place, update] = useState(original)
  const [saved, mark] = useState(false)
  const {send, busy, alert, failure} = useSave(ctx)
  const current = (place.kind === 'BOULDER' ? place.location : place.labelPoint)?.coordinates ?? null
  // The owner's rule: the first position of a boulder needs the right to add boulders; moving a placed boulder, or any
  // cliff, is a curator's step. Nothing is offered that the owner would refuse.
  const locked = !can(ctx, 'curate') && !saved && (place.kind !== 'BOULDER' || !!current)
  const picker = usePoint(ctx, locked ? null : 'position:' + place.placeId + ':' + place.aggregateRevision,
    t('Position of', 'Posição de') + ' ' + (place.name || kindName(place.kind, t)), current)
  const moved = !!picker.point && (!current || metresBetween(current, picker.point) >= 0.05)
  const distance = picker.point && current ? metresBetween(current, picker.point) : null
  if (!['BOULDER', 'CLIFF'].includes(place.kind))
    return <AdwaitaBanner>{t('Only a boulder or cliff has a position of its own.', 'Só um bloco ou falésia tem posição própria.')}</AdwaitaBanner>
  if (locked)
    return <AdwaitaBanner>{t('This place already has a position. Moving it is a curator’s step.', 'Este local já tem posição. Movê-lo cabe a um curador.')}</AdwaitaBanner>
  function save() {
    if (!picker.point || !moved) return
    const body = {expectedAggregateRevision:place.aggregateRevision, expectedGeometryRevision:place.geometryRevision,
      location:{type:'Point', coordinates:picker.point}, positionSource:picker.measured ? 'GPS' : 'MANUAL',
      ...(picker.measured ? {accuracyMetres:Math.round(picker.measured.accuracy * 10) / 10, observedAt:picker.measured.at} : {})}
    const point = body.location as Place['location']
    void send<{place:Place}>(placePath(place.placeId)! + '/position', body, mutationId => ({...body, mutationId}),
      result => { update(result.place); picker.reset(); mark(true) }, 'POST', {title:t('Reposition', 'Reposicionar'), target:{id:place.placeId, name:place.name},
        // The form shows the position that was kept; the revisions stay the ones that were on screen.
        kept:() => { update(place.kind === 'BOULDER' ? {...place, location:point} : {...place, labelPoint:point}); picker.reset() }})
  }
  return <>
    <header><h2>{place.name || kindName(place.kind, t)}</h2><small>{kindName(place.kind, t)} · {t('Reposition', 'Reposicionar')}</small></header>
    <Group>
      <form className="rd-pad" data-unsaved={moved} onSubmit={e => { e.preventDefault(); save() }}>
        {picker.element}
        {moved && distance !== null && <small role="status">{t('Moved', 'Movido')} {distance < 10 ? distance.toFixed(1) : Math.round(distance)} m</small>}
        {alert}<Refusal failure={failure}/>
        <div className="rd-actions">
          {saved && !moved && <span role="status">{t('Saved', 'Guardado')}</span>}
          <Button type="submit" variant="primary" icon={<Check/>} busy={busy} disabled={!moved}>{t('Save position', 'Guardar posição')}</Button>
        </div>
      </form>
    </Group>
  </>
}

const containers = ['REGION', 'AREA', 'SECTOR']
/** Draw the outline of a region, area, sector or search area on the map. */
export function Boundary({ctx, id}: {ctx:Context; id:string}) {
  return <Read<PlaceDetail> ctx={ctx} path={placePath(id)}>{detail => <BoundaryForm ctx={ctx} original={detail.place}/>}</Read>
}
function BoundaryForm({ctx, original}: {ctx:Context; original:Place}) {
  const {t, lang} = ctx
  const [place, update] = useState(original)
  const [saved, mark] = useState<'drawn'|'automatic'|null>(null)
  const [radius, setRadius] = useState('50')
  const {send, busy, alert, failure} = useSave(ctx)
  // A boundary kept on this device becomes the drawing's new starting point.
  const [keptTimes, restart] = useState(0)
  const container = containers.includes(place.kind)
  const existing = outerRing(place.footprint)
  const {canvas, drawing} = useDrawing(['SEARCH_AREA', ...containers].includes(place.kind) ? {
    id:'boundary:' + place.placeId + ':' + place.aggregateRevision + ':' + keptTimes, shape:'polygon', initial:existing,
    label:t('Boundary of', 'Limite de') + ' ' + (place.name || kindName(place.kind, t)),
    reference:existing ? [existing] : undefined, snap:existing ? [existing.coordinates[0]!] : undefined
  } : null)
  const outline = drawing?.geometry?.type === 'Polygon' ? drawing.geometry as Outline : null
  const dirty = !!drawing?.dirty
  const drawnByHand = container && place.record.spatial.measurement?.method === 'MANUAL'
  const path = placePath(place.placeId)! + '/geometry'
  const revisions = {expectedAggregateRevision:place.aggregateRevision, expectedGeometryRevision:place.geometryRevision}
  if (!['SEARCH_AREA', ...containers].includes(place.kind))
    return <AdwaitaBanner>{t('This record has no boundary to draw.', 'Este registo não tem limite para desenhar.')}</AdwaitaBanner>
  function save() {
    if (!outline || !dirty) return
    const body = {...revisions, labelPoint:{type:'Point', coordinates:centre(outline)}, footprint:outline, reason:'Boundary drawn in Explore'}
    void send<{place:Place}>(path, body, mutationId => ({...body, mutationId}), result => { update(result.place); mark('drawn') }, 'PATCH',
      {title:t('Draw boundary', 'Desenhar limite'), target:{id:place.placeId, name:place.name}, kept:() => { update({...place, footprint:outline}); restart(n => n + 1) }})
  }
  function automatic() {
    const body = {...revisions, automatic:true, reason:'Boundary returned to its members in Explore'}
    void send<{place:Place}>(path, body, mutationId => ({...body, mutationId}), result => { update(result.place); mark('automatic') }, 'PATCH')
  }
  const centreNow = outline ? centre(outline) : place.labelPoint?.coordinates ?? null
  const metres = coordinate(radius, 500)
  return <>
    <header><h2>{place.name || kindName(place.kind, t)}</h2><small>{kindName(place.kind, t)} · {t('Boundary', 'Limite')}</small></header>
    <Group description={container
      ? t('Drag the corners on the map. The boundary must enclose every located boulder and cliff of this place.',
        'Arraste os cantos no mapa. O limite tem de incluir todos os blocos e falésias localizados deste local.')
      : t('Drag the corners on the map, or tap a midpoint to add one.', 'Arraste os cantos no mapa ou toque num ponto intermédio para adicionar um.')}>
      <form className="rd-pad" data-unsaved={dirty} onSubmit={e => { e.preventDefault(); save() }}>
        <Row icon={<MapIcon/>} title={drawing?.areaSquareMetres ? formatArea(drawing.areaSquareMetres, lang) : t('No outline yet', 'Ainda sem contorno')}
          subtitle={drawing ? drawing.points + ' ' + t('corners', 'cantos') : !canvas.available ? t('Open the map to draw.', 'Abra o mapa para desenhar.') : undefined}
          end={<Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map', 'Ver mapa')}</Button>}/>
        {place.kind === 'SEARCH_AREA' && centreNow && <div className="rd-actions">
          <label>{t('Radius (m)', 'Raio (m)')}<Input type="number" min={5} max={500} value={radius} onChange={e => setRadius(e.target.value)}/></label>
          <Button disabled={metres === null || metres < 5} onClick={() => canvas.replace(circle(centreNow, metres!))}>{t('Make it a circle', 'Tornar círculo')}</Button>
        </div>}
        <DrawingStatus ctx={ctx} drawing={drawing}/>
        {alert}<Refusal failure={failure}/>
        <div className="rd-actions">
          {saved && !dirty && <span role="status">{saved === 'automatic'
            ? t('The boundary follows its members again.', 'O limite volta a seguir os seus membros.') : t('Saved', 'Guardado')}</span>}
          {drawnByHand && !dirty && <Button icon={<Undo2/>} disabled={busy} onClick={automatic}>{t('Use automatic boundary', 'Usar limite automático')}</Button>}
          <Button type="submit" variant="primary" icon={<Check/>} busy={busy} disabled={!dirty || !outline}>{t('Save boundary', 'Guardar limite')}</Button>
        </div>
      </form>
    </Group>
  </>
}
