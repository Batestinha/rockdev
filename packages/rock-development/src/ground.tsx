// An outline drawn on the map is a selection like any other. For the ground inside it: which datasets and detectors
// apply, how far their work has come, a way to have it analysed first, and a way to make it a search area.
// Prioritising only reorders work that is waiting; it starts nothing new and repeats nothing that is finished.
import {useEffect, useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {ArrowUpToLine, Database, Map as MapIcon, Search} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, json, root, Row, useSave} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {DrawingStatus, Refusal} from './geometry.js'
import {Choice} from './lead-actions.js'
import {mapPoint, segment} from './records.js'
import {centre, formatArea, metresBetween, type Outline} from './shapes.js'
import {detectorName, duration, stateText, type Overview} from './detection-texts.js'

/** A square of the given half-side around a point: about one processing cell, with four corners to drag. */
function squareAround(point:[number, number], halfSideMetres:number): Outline {
  const lat = halfSideMetres / 111_320, lon = lat / Math.cos(point[1] * Math.PI / 180), fix = (value:number) => Math.round(value * 1e7) / 1e7
  const [x, y] = point, ring:[number, number][] = [[x - lon, y - lat], [x + lon, y - lat], [x + lon, y + lat], [x - lon, y + lat]].map(([a, b]) => [fix(a!), fix(b!)])
  return {type:'Polygon', coordinates:[[...ring, ring[0]!]]}
}
type Raised = {raised:number; alreadyAhead:number; running:number; completed:number; waiting:number; replayed:boolean}
type Created = {place:{placeId:string; aggregateRevision:number; geometryRevision:number}}
export function Ground({ctx}: {ctx:Context}) {
  const {t, lang, navigate, params, request} = ctx
  const [round] = useState(() => crypto.randomUUID())
  const at = mapPoint(params.get('at'))
  // Opened from a point on the map, the outline starts as a square around it, ready to be dragged into shape.
  const {canvas, drawing} = useDrawing({id:'ground:' + round, shape:'polygon', initial:at ? squareAround(at, 250) : null, label:t('Area', 'Área')})
  const outline = drawing?.geometry?.type === 'Polygon' && !drawing.issues.length ? drawing.geometry as Outline : null
  const key = outline ? JSON.stringify(outline.coordinates) : ''
  const [read, setRead] = useState<{key:string; overview?:Overview; failed?:boolean}>({key:''})
  const [again, retry] = useState(0)
  useEffect(() => {
    if (!key) return
    const controller = new AbortController()
    // The outline is still being dragged: ask once it rests.
    const timer = window.setTimeout(() => {
      void request<Overview>(root + '/v1/rockdev/detection/overview', {...json({geometry:JSON.parse('{"type":"Polygon","coordinates":' + key + '}')}), signal:controller.signal}).then(
        overview => { if (!controller.signal.aborted) setRead({key, overview}) }, () => { if (!controller.signal.aborted) setRead({key, failed:true}) })
    }, 600)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [key, request, again])
  const overview = read.key === key ? read.overview : undefined
  const prioritise = useSave(ctx), create = useSave(ctx)
  const [raised, setRaised] = useState<{key:string; result:Raised}>()
  const [name, setName] = useState('')
  const [target, setTarget] = useState<'BOULDERS'|'CLIFFS'>('BOULDERS')
  // What was made of the outline: a search area with its exact boundary, or the circle its owner keeps for it.
  const [made, setMade] = useState<{id:string; exact:boolean}>()
  const circular = made && !made.exact ? made.id : undefined
  useEffect(() => { if (made?.exact) navigate('area', {selected:made.id, at:null, draw:null}, true) }, [made])
  function putFirst() {
    if (!outline) return
    const body = {geometry:outline, note:''}
    void prioritise.send<Raised>('/v1/rockdev/detection/priorities', body, mutationId => ({...body, mutationId}), result => { setRaised({key, result}); retry(n => n + 1) })
  }
  const middle = outline ? centre(outline) : null
  const reach = outline && middle ? Math.max(...outline.coordinates[0]!.map(point => metresBetween(middle, point))) : 0
  function createArea() {
    if (!outline || !middle || !name.trim()) return
    // The owner of search areas takes a centre and a radius; the outline itself is its boundary, which curators draw.
    const body = {kind:'SEARCH_AREA', name:name.trim(), location:{type:'Point', coordinates:middle}, radiusMetres:Math.min(500, Math.max(5, Math.round(reach))), searchTarget:target}
    void create.send<Created>('/v4/rockdev/places/point-proposals', body, mutationId => ({...body, mutationId}), result => {
      const id = result.place.placeId
      if (!can(ctx, 'curate')) { setMade({id, exact:false}); return }
      const boundary = {expectedAggregateRevision:result.place.aggregateRevision, expectedGeometryRevision:result.place.geometryRevision,
        labelPoint:{type:'Point', coordinates:middle}, footprint:outline, reason:'Search area drawn in Explore'}
      void request(root + '/v4/rockdev/places/' + segment(id) + '/geometry', json({...boundary, mutationId:crypto.randomUUID()}, 'PATCH')).then(() => setMade({id, exact:true}), () => setMade({id, exact:false}))
    })
  }
  const remaining = overview?.remaining
  const analysable = overview?.detectors.filter(detector => !['UNAVAILABLE_DATA'].includes(detector.state)) ?? []
  const nothing = overview?.detectors.filter(detector => detector.state === 'UNAVAILABLE_DATA') ?? []
  const done = raised?.key === key ? raised.result : undefined
  return <>
    <header><h2>{t('Area', 'Área')}</h2>
      <small>{t('Draw an outline to see what is known about the ground inside it.', 'Desenhe um contorno para ver o que se sabe do terreno no seu interior.')}</small></header>
    <div className="rd-stack" data-ground data-unsaved={!!name.trim() && !made}>
      <Group>
        <Row icon={<MapIcon/>} title={drawing?.areaSquareMetres ? formatArea(drawing.areaSquareMetres, lang) : t('No outline drawn yet', 'Ainda sem contorno desenhado')}
          subtitle={!canvas.available ? t('Open the map to draw.', 'Abra o mapa para desenhar.') : t('Tap the map to add corners; drag them to adjust.', 'Toque no mapa para adicionar cantos; arraste-os para ajustar.')}
          end={<Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map', 'Ver mapa')}</Button>}/>
      </Group>
      <DrawingStatus ctx={ctx} drawing={drawing}/>
      {outline && read.key === key && read.failed && <AdwaitaBanner>{t('The state of analysis could not be read. It needs a connection.', 'Não foi possível ler o estado da análise. Requer ligação.')}
        {' '}<Button size="small" onClick={() => { setRead({key:''}); retry(n => n + 1) }}>{t('Try again', 'Tentar novamente')}</Button></AdwaitaBanner>}
      {outline && !overview && !(read.key === key && read.failed) && <p role="status">{t('Reading coverage…', 'A ler a cobertura…')}</p>}
      {overview && <section data-coverage aria-label={t('Coverage', 'Cobertura')}>
        {!overview.regions.length ? <AdwaitaBanner>{t('No configured region covers this ground. Datasets for it are added in Administration.',
          'Nenhuma região configurada cobre este terreno. Os conjuntos de dados são adicionados na Administração.')}</AdwaitaBanner> : <>
          {overview.controls.paused && <AdwaitaBanner>{t('Analysis is paused by an administrator. Waiting work keeps its place.', 'A análise foi suspensa por um administrador. O trabalho em espera mantém o lugar.')}</AdwaitaBanner>}
          <Group title={t('Datasets and detectors', 'Dados e detetores')} description={overview.regions.map(region => region.title).join(' · ')}>
            {analysable.map(detector => <div key={detector.regionId + detector.key} data-detector={detector.key} data-state={detector.state}>
              <Row icon={<Database/>} title={detectorName(detector.key, detector.title, t)}
                subtitle={<>{detector.datasets.filter(dataset => dataset.eligible).map(dataset => dataset.title).join(' · ')}
                  {detector.datasets.some(dataset => dataset.eligible) && ' — '}{stateText(detector, t, lang)}</>}/></div>)}
            {!!nothing.length && <div className="rd-pad"><small data-no-data>{t('No data here for', 'Sem dados aqui para')}: {nothing.map(detector => detectorName(detector.key, detector.title, t)).join(', ')}</small></div>}
          </Group>
          <Group title={t('Analysis of this area', 'Análise desta área')}>
            <Row title={t('Analysed', 'Analisado')} end={<output data-completed>{remaining!.completed.toLocaleString(lang)}</output>}
              subtitle={t('Pieces of work finished for this ground, one per cell and detector.', 'Trabalhos concluídos para este terreno, um por célula e detetor.')}/>
            <Row title={t('Still to do', 'Por fazer')} end={<output data-remaining>{remaining!.cells.toLocaleString(lang)}</output>}
              subtitle={remaining!.cells ? duration(remaining!.seconds, t, lang) + ' ' + t('of processing, an estimate', 'de processamento, uma estimativa') : t('Nothing is waiting here.', 'Nada em espera aqui.')}/>
            {!!remaining!.failed && <Row title={t('Failed', 'Falharam')} end={<output>{remaining!.failed.toLocaleString(lang)}</output>}
              subtitle={t('An administrator can run these again.', 'Um administrador pode repeti-los.')}/>}
            <Row title={t('Queue', 'Fila')} end={<output data-queue>{(overview.queue.waiting + overview.queue.running).toLocaleString(lang)}</output>}
              subtitle={t('Waiting or running in the whole installation', 'Em espera ou em curso em toda a instalação') + ' · ' + overview.controls.cellsPerHour.toLocaleString(lang) + ' ' + t('an hour at most', 'por hora no máximo')
                + (overview.queue.prioritisedElsewhere ? ' · ' + overview.queue.prioritisedElsewhere.toLocaleString(lang) + ' ' + t('put first elsewhere', 'com prioridade noutros locais') : '')}/>
          </Group>
          {prioritise.alert}<Refusal failure={prioritise.failure}/>
          {done && <p role="status" data-raised={done.raised}>{done.raised
            ? done.raised.toLocaleString(lang) + ' ' + t('waiting pieces of work were moved to the front.', 'trabalhos em espera passaram para a frente.')
            : done.alreadyAhead ? t('This ground is already at the front.', 'Este terreno já está à frente.') : t('Nothing here was waiting.', 'Nada aqui estava em espera.')}</p>}
          <div className="rd-actions">
            <Button variant="primary" icon={<ArrowUpToLine/>} busy={prioritise.busy} disabled={!remaining!.cells} onClick={putFirst}>{t('Prioritise analysis', 'Dar prioridade à análise')}</Button>
          </div>
          <small>{t('Prioritising reorders work that is waiting. It starts nothing new and repeats nothing that is finished.',
            'Dar prioridade reordena o trabalho em espera. Não inicia nada de novo nem repete o que está concluído.')}</small>
        </>}
      </section>}
      {outline && can(ctx, 'location.create') && <Group title={t('Search area', 'Área de procura')}
        description={t('Ground you intend to search. Places found inside it are counted, and it stays open until you complete or bust it.',
          'Terreno que pretende percorrer. Os locais encontrados no interior são contados e a área fica aberta até a concluir ou marcar sem interesse.')}>
        {circular ? <div className="rd-pad" data-created={circular}>
          <p role="status">{t('The search area was created as a circle around the middle of your outline. Its exact boundary is drawn by a curator.',
            'A área de procura foi criada como um círculo em torno do centro do contorno. O limite exato é desenhado por um curador.')}</p>
          <Button variant="primary" onClick={() => navigate('area', {selected:circular, at:null, draw:null}, true)}>{t('Open search area', 'Abrir área de procura')}</Button>
        </div> : <form className="rd-pad rd-stack" data-search-area-form onSubmit={event => { event.preventDefault(); createArea() }}>
          <label>{t('Name', 'Nome')}<Input value={name} maxLength={240} disabled={create.busy} onChange={event => setName(event.target.value)}/></label>
          <Choice label={t('Looking for', 'À procura de')} value={target} disabled={create.busy} choose={setTarget} options={[['BOULDERS', t('Boulders', 'Blocos')], ['CLIFFS', t('Cliffs', 'Falésias')]]}/>
          {reach > 500 && <small>{t('A search area reaches 500 m from its centre at most; a larger outline is kept as its boundary only when a curator saves it.',
            'Uma área de procura alcança no máximo 500 m a partir do centro; um contorno maior só fica como limite quando guardado por um curador.')}</small>}
          {create.alert}<Refusal failure={create.failure}/>
          <div className="rd-actions"><Button type="submit" icon={<Search/>} busy={create.busy} disabled={!name.trim()}>{t('Create search area', 'Criar área de procura')}</Button></div>
        </form>}
      </Group>}
      {!outline && <small>{t('With an outline you can inspect coverage, prioritise analysis and create a search area.', 'Com um contorno pode ver a cobertura, dar prioridade à análise e criar uma área de procura.')}</small>}
    </div>
  </>
}
