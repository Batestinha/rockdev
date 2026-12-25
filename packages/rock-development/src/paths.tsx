import {useEffect,useMemo,useRef,useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input, TextArea} from '@topomare/ui'
import {ArrowLeft, Footprints, Map as MapIcon, Plus, Radio, Square, Upload} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, Query, Read, Row, useSave} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {DrawingStatus, Refusal} from './geometry.js'
import {formatLength, metresBetween, parseGpx, thin, type Pair} from './shapes.js'

import {parseTrail, outline, type Shape} from './trail.js'
interface Trail {
  trailId:string;name:string|null;revision:number;difficulty:string|null;notes:string;distanceMetres:number
  sections?: unknown[]
  geometry:Shape
  osm?:{missing:{issues:string[]}[]}
}
const path='/v3/rockdev/trails'

/** A recorded or imported GPS track, kept on this device only: it is drawing material for a path, nothing else. */
function TrackSource({ctx, use}: {ctx:Context; use:(points:Pair[]|null) => void}) {
  const {t, lang} = ctx
  const [track, setTrack] = useState<Pair[]>([])
  const [range, setRange] = useState<[number, number]>([0, 0])
  const [recording, record] = useState(false)
  const [note, say] = useState('')
  const fixes = useRef<Pair[]>([])
  const [count, setCount] = useState(0)
  function load(points:Pair[]) {
    setTrack(points); setRange([0, Math.max(0, points.length - 1)])
    use(points.length >= 2 ? points : null)
    say(points.length >= 2 ? '' : t('No track with at least two points was found.', 'Não foi encontrado um trajeto com pelo menos dois pontos.'))
  }
  useEffect(() => {
    if (!recording) return
    if (!('geolocation' in navigator)) { record(false); say(t('The device did not give a position.', 'O dispositivo não indicou uma posição.')); return }
    fixes.current = []; setCount(0)
    const watch = navigator.geolocation.watchPosition(position => {
      // A fix worse than 30 m is noise for a footpath.
      if (position.coords.accuracy > 30) return
      const next:Pair = [Math.round(position.coords.longitude * 1e7) / 1e7, Math.round(position.coords.latitude * 1e7) / 1e7]
      const last = fixes.current.at(-1)
      if (!last || metresBetween(last, next) >= 3) { fixes.current.push(next); setCount(fixes.current.length) }
    }, () => say(t('The device did not give a position.', 'O dispositivo não indicou uma posição.')), {enableHighAccuracy:true, maximumAge:2000})
    return () => navigator.geolocation.clearWatch(watch)
  }, [recording])
  function select(from:number, to:number) {
    const next:[number, number] = [Math.min(from, to), Math.max(from, to)]
    setRange(next)
    use(next[1] > next[0] ? track.slice(next[0], next[1] + 1) : null)
  }
  const selected = track.slice(range[0], range[1] + 1)
  const length = selected.reduce((sum, point, i) => i ? sum + metresBetween(selected[i - 1]!, point) : 0, 0)
  return <details className="rd-stack" data-track={track.length}>
    <summary>{t('Use a GPS track', 'Usar um trajeto GPS')}</summary>
    <small>{t('A track only helps to draw this path. It is not uploaded and does not create leads or searched ground.',
      'Um trajeto serve apenas para desenhar este trilho. Não é enviado e não cria pistas nem terreno percorrido.')}</small>
    <div className="rd-actions">
      <label className="rd-file"><Upload size={16}/>{t('Import GPX', 'Importar GPX')}
        <input type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" hidden onChange={e => {
          const file = e.target.files?.[0]; e.target.value = ''
          if (!file) return
          if (file.size > 20_000_000) return say(t('The file is too large.', 'O ficheiro é demasiado grande.'))
          void file.text().then(text => load(thin(parseGpx(text), 2)), () => say(t('The file could not be read.', 'Não foi possível ler o ficheiro.')))
        }}/></label>
      {recording
        ? <Button icon={<Square/>} onClick={() => { record(false); load(thin(fixes.current, 3)) }}>{t('Stop recording', 'Parar gravação')} · {count}</Button>
        : <Button icon={<Radio/>} onClick={() => { say(''); record(true) }}>{t('Record my track', 'Gravar o meu trajeto')}</Button>}
    </div>
    {note && <small role="status">{note}</small>}
    {track.length >= 2 && <>
      <small role="status">{selected.length} {t('points', 'pontos')} · {formatLength(length, lang)}</small>
      <label>{t('Start of the part to use', 'Início da parte a usar')}
        <input type="range" min={0} max={track.length - 1} value={range[0]} onChange={e => select(Number(e.target.value), range[1])}/></label>
      <label>{t('End of the part to use', 'Fim da parte a usar')}
        <input type="range" min={0} max={track.length - 1} value={range[1]} onChange={e => select(range[0], Number(e.target.value))}/></label>
    </>}
  </details>
}

function TrailForm({ctx,trail,close}: {ctx:Context;trail:Trail|null; close:()=>void}) {
  const {t, lang}=ctx
  const [name,set] = useState(trail?.name ?? '')
  const [notes,describe] = useState(trail?.notes ?? '')
  const [difficulty,rate] = useState(trail?.difficulty ?? '')
  const [points,draw] = useState('')
  const [track,setTrack] = useState<Pair[]|null>(null)
  const {send,busy,alert,failure}=useSave(ctx)
  const curate = can(ctx,'curate')
  // One continuous line is drawn on the map. A branching trail keeps its geometry here until its sections are edited.
  const single = !trail || trail.geometry.type==='LineString'
  const {canvas, drawing} = useDrawing(curate && single ? {
    id:'trail:'+(trail?.trailId ?? 'new')+':'+(trail?.revision ?? 0), shape:'line',
    initial:trail?.geometry.type==='LineString' ? trail.geometry : null,
    label:trail?.name || t('New trail','Novo trilho'),
    reference:track ? [{type:'LineString',coordinates:track}] : undefined, snap:track ? [track] : undefined
  } : null)
  const typed = useMemo(()=>parseTrail(points), [points])
  const drawn = drawing?.geometry?.type==='LineString' ? drawing.geometry : null
  const redrawn = !!drawing?.dirty
  const geometry:Shape|null = canvas.available && single ? (redrawn || !trail ? drawn : trail.geometry) : trail?.geometry ?? typed
  const sketch = useMemo(()=>!canvas.available && geometry ? outline(geometry) : [], [geometry, canvas.available])
  const fields = trail ? name!==(trail.name ?? '') || notes!==trail.notes || difficulty!==(trail.difficulty ?? '') : !!(points||name||notes||difficulty)
  const dirty = fields || redrawn
  const sections = trail?.sections?.length ?? 0
  function save() {
    if (!dirty || !geometry || !curate) return
    // Redrawing the line replaces what its old sections described; untouched geometry keeps them.
    const values={notes,difficulty:difficulty||null,...(name!==trail?.name ? {name:name.trim()||null} : {}),
      geometry,...(redrawn ? {} : {sections:trail?.sections}),
      expectedRevision:trail?.revision}
    void send(path+(trail?'/'+encodeURIComponent(trail.trailId):''),values,mutationId=>({
      ...values,mutationId,observedAt:new Date().toISOString(),...(!trail?{trailId:crypto.randomUUID()}:{})
    }),close,trail?'PATCH':'POST',{title:trail?t('Edit trail','Editar trilho'):t('New trail','Novo trilho'),
      ...(trail?{target:{id:trail.trailId,...(trail.name?{name:trail.name}:{})}}:{}),kept:close})
  }
  return <Group title={trail ? trail.name ?? t('Trail','Trilho') : t('New trail','Novo trilho')}>
    <form className="rd-pad" data-unsaved={dirty} onSubmit={e=>{e.preventDefault();save()}}>
      <fieldset disabled={busy || !curate}>
        {single && curate && <>
          <Row icon={<Footprints/>} title={drawing?.lengthMetres ? formatLength(drawing.lengthMetres, lang) : t('No line yet','Ainda sem linha')}
            subtitle={canvas.available ? t('Tap the map to add points. Drag a point to move it.','Toque no mapa para adicionar pontos. Arraste um ponto para o mover.')
              : t('Open the map to draw the line.','Abra o mapa para desenhar a linha.')}
            end={<Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map','Ver mapa')}</Button>}/>
          <TrackSource ctx={ctx} use={selected=>{ setTrack(selected); if (selected) canvas.replace({type:'LineString',coordinates:selected}) }}/>
          <DrawingStatus ctx={ctx} drawing={redrawn || !trail ? drawing : null}/>
          {redrawn && sections>0 && <small role="note">{t('Saving the redrawn line replaces the section details of this trail.',
            'Guardar a linha redesenhada substitui os detalhes das secções deste trilho.')}</small>}
        </>}
        {!single && <small role="note">{t('This trail branches. Its line is edited section by section.','Este trilho ramifica-se. A linha é editada secção a secção.')}</small>}
        <label>{t('Name','Nome')}<Input value={name} maxLength={240} onChange={e=>set(e.target.value)}/></label>
        <label>{t('Difficulty','Dificuldade')}<select disabled={!!trail?.sections?.length && !redrawn} value={difficulty} onChange={e=>rate(e.target.value)}>
          {['','T1','T2','T3','T4','T5','T6'].map(d=><option key={d} value={d}>{d||'—'}</option>)}
        </select></label>
        <label>{t('Notes','Notas')}<TextArea rows={4} value={notes} onChange={e=>describe(e.target.value)} maxLength={10000}/></label>
        {!trail && <details open={!canvas.available}><summary>{t('Enter coordinates','Introduzir coordenadas')}</summary>
          <label>{t('Latitude and longitude, separated by a space. One point per line.','Latitude e longitude separadas por um espaço. Um ponto por linha.')}
          <TextArea maxLength={700000} rows={6} value={points} onChange={e=>{
            draw(e.target.value)
            const parsed=parseTrail(e.target.value)
            if (parsed?.type==='LineString' && canvas.available) canvas.replace(parsed)
          }}/></label>
          {!typed && points && <small role="status">{t('Enter at least two distinct valid points.', 'Introduza pelo menos dois pontos válidos e distintos.')}</small>}
        </details>}
      </fieldset>
      {sketch.length>0 && <svg viewBox="0 0 320 160" className="rd-trail" role="img"
        aria-label={t('Trail outline, north up','Traçado do trilho, norte para cima')}>
        {sketch.map((line,i)=><polyline key={i} points={line} fill="none" stroke="currentColor"
          strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>)}
      </svg>}
      {trail?.osm?.missing.map((issue,i)=><small key={i}>{issue.issues.join(' · ')}</small>)}
      {alert}<Refusal failure={failure}/>
      <div className="rd-actions">
        <Button icon={<ArrowLeft/>} disabled={busy} onClick={()=>{
          if (!dirty || window.confirm(t('Discard changes?', 'Descartar alterações?'))) close()
        }}>{t('Back','Voltar')}</Button>
        {curate && <Button variant="primary" type="submit" disabled={!dirty||!geometry} busy={busy}>{t('Save','Guardar')}</Button>}
      </div>
    </form>
  </Group>
}

export function Paths({ctx}: {ctx:Context}) {
  const {t}=ctx
  const [q,set] = useState('')
  const [cursor,page] = useState('')
  const [open,edit] = useState<Trail|null>()
  const query = new URLSearchParams({search:q,limit:'40',...(cursor?{cursor}:{})})
  return open!==undefined ? <TrailForm ctx={ctx} trail={open} close={()=>edit(undefined)}/> : <>
    <Query ctx={ctx} text={q} search={text=>{set(text);page('')}}/>
    {can(ctx,'curate') && <div><Button icon={<Plus/>} onClick={()=>edit(null)}>{t('New trail','Novo trilho')}</Button></div>}
    <Read<{records:Trail[]; nextCursor:string|null}> ctx={ctx} path={path+'?'+query}>{({records,nextCursor})=><>
      <Group title={t('Trails','Trilhos')}>
        {records.map(trail=><Row key={trail.trailId} title={trail.name || t('Unnamed trail','Trilho sem nome')} icon={<Footprints/>}
          subtitle={Math.round(trail.distanceMetres)+' m'} end={trail.difficulty} open={()=>edit(trail)}/>)}
        {!records.length && <div className="rd-pad">{t('No trails','Sem trilhos')}</div>}
      </Group>
      <div className="rd-actions">
        {cursor && <Button onClick={()=>page('')}>{t('First page','Primeira página')}</Button>}
        {nextCursor && <Button onClick={()=>page(nextCursor)}>{t('Next','Seguinte')}</Button>}
        {/* A trail's way into OpenStreetMap starts from the trail. */}
        <Button icon={<MapIcon/>} onClick={()=>ctx.navigate('osm')}>{t('Map contributions','Contribuições para o mapa')}</Button>
      </div>
    </>}</Read>
  </>
}
