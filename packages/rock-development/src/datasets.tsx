// Administration: the geographical datasets of this installation. Regions come from configuration; a dataset is
// registered step by step from files, a mounted directory or a remote service. Everything shown here is what the
// catalogue (RockExplorer Geography) found or decided; this screen only asks and shows.
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button, Input} from '@topomare/ui'
import {ArrowLeft, Check, CircleAlert, Cloud, Database, FileUp, FolderOpen, Globe, Image, Layers, MapPin, Mountain, Pause, Play, Plus, Trash2, TriangleAlert} from 'lucide-react'
import type {Context} from '@rock/contract'
import {failureOf, json, Read, root, Row} from './common.js'
import {around, bytes, datasetKinds, declarationOf, draftOf, duration, emptyDraft, featureClasses, fileParts, keyOf, kindFiles, kindServices, resumedDraft, sketch,
  statedDraft, uploadNames, type DatasetKind, type Draft, type SketchGeometry} from './dataset-registration.js'

const base = '/v1/rockdev/geography/catalogue'
type T = Context['t']
type Box = [number,number,number,number]
interface Detector {key:string; title:string; requires:string[][]; maximumResolutionMetres:number|null}
interface Region {
  id:string; revision:string; state:string; title:string; countryCodes:string[]; bounds:Box; coverage:SketchGeometry
  grid:{crs:string; cellSizeMetres:number}; coordinateSystems:{id:string; name:string}[]; detectors:{key:string; enabled:boolean}[]; datasets:number
}
interface Catalogue {regions:Region[]; detectors:Detector[]; mounts:string[]; limits:{uploadBytes:number}}
interface Processing {eligible:boolean; reasons:string[]}
interface Listed {
  id:string; key:string; kind:DatasetKind; title:string; state:string; revision:number; detectors:string[]; editions:number
  edition:{sequence:number; format:string; crs:string|null; resolutionMetres:number|null; features:number|null; processing:Processing; byteSize:number; createdAt:string}|null
}
interface Edition {
  editionId:string; sequence:number; contentSha256:string; createdAt:string; features:number|null; capabilities:string[]; processing:Processing
  declaration:{format:string; crs:string|null; resolutionMetres:number|null; rights:{licence:string; attribution:string}}
  source:{identity:string; files:{name:string; byteSize:number}[]}; transformations:{step:string; detail:string}[]; warnings?:{code:string; detail:string}[]
}
interface Detail {id:string; regionId:string; key:string; kind:DatasetKind; title:string; state:string; revision:number; detectors:string[]; activeEditionId:string|null; eligibility:Eligibility[]
  editions:Edition[]; events:{action:string; at:string; detectors:string[]}[]}
interface Field {name:string; type:string; samples:string[]}
interface Inspection {
  format:string; byteSize:number|null; files:{name:string; byteSize:number}[]
  crs:{declared:string|null; origin:string; resolved:boolean; description:string|null}; vertical:{unit:string; datum:string|null}|null
  extent:{native:Box|null; geographic:Box|null}
  structure:{layers:{name:string; geometry:string[]; features:number|null; fields:Field[]}[]
    raster:{width:number; height:number; bands:number; pixelSize:[number,number]|null; noData:number|null; sampleType:string}|null
    points:{count:number; classes:{code:number; count:number}[]; densityPerSquareMetre:number|null}|null
    tiles:{minZoom:number; maxZoom:number; formats:string[]}|null}
  warnings:{code:string; detail:string}[]
}
interface Issue {severity:'ERROR'|'WARNING'; code:string; detail:string}
interface Eligibility {key:string; title:string; eligible:boolean; reason:string|null; selected:boolean}
interface Registration {
  id:string; regionId:string; state:string; kind:DatasetKind; format:string; revision:number; inspection:Inspection
  declaration:Record<string,unknown>|null; suggestion:Record<string,unknown>; editionId:string|null
  validation:{issues:Issue[]; capabilities:string[]; processing:Processing; detectors:Eligibility[]; canActivate:boolean}|null
}
interface Preview {extent:Box|null; footprints:{name:string; geographic:Box|null}[]
  features:{sourceKey:string; name:string|null; class:string; suitability:string|null; properties?:Record<string,unknown>; geometry:SketchGeometry}[]
  summary:{read:number; kept:number; unusable:number; outside:number; duplicates:number; classes:Record<string,number>; sampled:boolean}|null}
interface Estimate {cells:number; approximate:boolean; storageBytes:number; grid:{crs:string; cellSizeMetres:number}
  detectors:{key:string; title:string; eligible:boolean; reason:string|null; units:number; seconds:number; days:number}[]}

const kinds: Record<DatasetKind,[string,string,string,string]> = {
  POINT_CLOUD:['Point cloud','Nuvem de pontos','LiDAR points: LAS, LAZ, COPC','Pontos LiDAR: LAS, LAZ, COPC'],
  ELEVATION:['Elevation','Elevação','A height model: GeoTIFF, COG, ASCII Grid','Modelo de alturas: GeoTIFF, COG, ASCII Grid'],
  IMAGERY:['Imagery','Imagens','Aerial or satellite pictures: GeoTIFF, COG, XYZ, WMTS','Imagens aéreas ou de satélite: GeoTIFF, COG, XYZ, WMTS'],
  GEOLOGY:['Geology','Geologia','Rock units: GeoPackage, Shapefile, GeoJSON, WFS','Unidades de rocha: GeoPackage, Shapefile, GeoJSON, WFS'],
  FEATURES:['Mapped features','Elementos cartografados','Caves, cliffs, mapped rock: GeoJSON, KML, GeoPackage, OSM PBF','Grutas, falésias, rocha cartografada: GeoJSON, KML, GeoPackage, OSM PBF'],
  LEADS:['Leads','Pistas','Places someone reported: CSV, GPX, GeoJSON','Locais comunicados por alguém: CSV, GPX, GeoJSON']
}
const label = (map:Record<string,[string,string]>, key:string, t:T) => map[key] ? t(...map[key]!) : key.replaceAll('_',' ').toLowerCase()
const kindIcon = (kind:DatasetKind) => kind==='POINT_CLOUD' ? <Cloud/> : kind==='ELEVATION' ? <Mountain/> : kind==='IMAGERY' ? <Image/> : kind==='GEOLOGY' ? <Layers/> : <MapPin/>
const reasons: Record<string,[string,string]> = {
  UNRESOLVED_CRS:['its coordinate system is not confirmed','o sistema de coordenadas não está confirmado'],
  UNKNOWN_VERTICAL_UNIT:['its height unit is not confirmed','a unidade de altura não está confirmada'],
  PROCESSING_NOT_LICENSED:['its licence does not allow processing','a licença não permite o processamento'],
  VISUAL_ONLY:['it is for looking at, not for detection','serve para consulta visual, não para deteção'],
  OUTSIDE_REGION:['it does not cover the region','não cobre a região'], INVALID_CONTENT:['its content cannot be read','o conteúdo não pode ser lido'],
  NO_RESOLUTION:['its resolution is not stated','a resolução não está indicada'],
  NOT_PROCESSABLE:['the dataset is not eligible for processing','o conjunto não é elegível para processamento'],
  MISSING_CAPABILITY:['it needs another kind of data','precisa de outro tipo de dados'], TOO_COARSE:['the data is too coarse','os dados são demasiado grosseiros'],
  UNKNOWN_RESOLUTION:['the resolution is not stated','a resolução não está indicada'], NO_DATASET_NEEDED:['it does not read datasets','não lê conjuntos de dados'],
  NOT_CONFIGURED_FOR_REGION:['it is not switched on for this region','não está ativo nesta região']
}
// The catalogue words its findings in English. The ones an administrator meets most are also said in Portuguese.
const findings: Record<string,string> = {
  UNKNOWN_CRS:'Confirme o sistema de coordenadas desta origem. Não é adivinhado.',
  UNRESOLVED_CRS:'Esta região não sabe transformar esse sistema de coordenadas. Acrescente a sua definição à configuração regional.',
  CRS_OVERRIDDEN:'A origem indica outro sistema de coordenadas; está a ser lida com o que escolheu.',
  OUTSIDE_REGION:'Lida com este sistema de coordenadas, a origem não fica dentro da região.',
  PARTLY_OUTSIDE_REGION:'Parte desta origem fica fora da região. Só é usada a parte interior.',
  EMPTY:'A origem não tem nada que possa ser usado.', MISSING_COORDINATES:'Escolha as colunas que contêm as duas coordenadas.',
  NO_RULES:'Associe pelo menos uma etiqueta a uma classe. Um extrato do OpenStreetMap nunca é importado inteiro.',
  LAYER_MISSING:'A origem não tem a camada escolhida.', RULE_FIELD_MISSING:'Uma regra usa um campo que nenhum elemento tem, por isso não corresponde a nada.',
  UNKNOWN_VERTICAL_UNIT:'Confirme a unidade das alturas. Até lá o conjunto é listado mas não é processado.',
  NO_RESOLUTION:'Indique a resolução no terreno. Os detetores precisam dela para saber se os dados são suficientemente finos.',
  NO_NODATA:'Nenhum valor está marcado como ausência de dados. Se a origem usar um, indique-o; caso contrário as falhas são lidas como terreno.',
  PROCESSING_NOT_LICENSED:'Os direitos indicados não permitem o processamento. O conjunto fica listado apenas para referência.',
  DETECTOR_INELIGIBLE:'Um dos detetores escolhidos não pode correr neste conjunto.', DETECTOR_UNKNOWN:'Um dos detetores escolhidos não existe nesta versão.'
}
const detectorTitles: Record<string,[string,string]> = {
  'lidar-objects':['LiDAR object detection','Deteção de objetos em LiDAR'], 'elevation-escarpments':['Elevation analysis','Análise de elevação'],
  'terrain-morphology':['Terrain morphology','Morfologia do terreno'], 'exposed-rock':['Exposed-rock analysis','Análise de rocha exposta'],
  'geology-interpretation':['Geology interpretation','Interpretação geológica'], 'feature-import':['Geographic feature import','Importação de elementos geográficos'],
  'manual-reports':['Manual reporting','Comunicação manual']
}
const detectorTitle = (entry:{key:string; title:string}, t:T) => detectorTitles[entry.key] ? t(...detectorTitles[entry.key]!) : entry.title
const capabilityNames: Record<string,[string,string]> = {
  POINT_CLOUD:['point cloud','nuvem de pontos'], GROUND_CLASSIFICATION:['classified ground','solo classificado'], ELEVATION:['elevation model','modelo de elevação'],
  IMAGERY:['imagery','imagens'], GEOLOGY_UNITS:['geology units','unidades geológicas'], AREA_FEATURES:['area features','elementos de área'],
  LINE_FEATURES:['line features','elementos lineares'], POINT_FEATURES:['point features','elementos pontuais'], LEAD_IMPORT:['reported leads','pistas comunicadas']
}
/** What a detector needs, in words: "point cloud with classified ground, or elevation model; 2 m or finer". */
const needs = (detector:Detector, t:T, lang:string) => [
  detector.requires.map(set => set.map(capability => label(capabilityNames,capability,t)).join(t(' with ',' com '))).join(t(', or ',', ou ')) || t('no dataset','nenhum conjunto de dados'),
  detector.maximumResolutionMetres !== null ? t(`${detector.maximumResolutionMetres.toLocaleString(lang)} m or finer`,`${detector.maximumResolutionMetres.toLocaleString(lang)} m ou mais fino`) : null
].filter(Boolean).join('; ')
const suitabilities: Record<string,[string,string]> = {FAVOURABLE:['favourable for climbing','favorável para escalada'], NEUTRAL:['neutral','neutro'],
  UNFAVOURABLE:['unfavourable for climbing','desfavorável para escalada'], UNKNOWN:['suitability unknown','aptidão desconhecida']}
const shapes: Record<string,[string,string]> = {POINT:['points','pontos'], LINE:['lines','linhas'], AREA:['areas','áreas']}
const states: Record<string,[string,string]> = {ACTIVE:['Active','Ativo'], PAUSED:['Paused','Em pausa'], RETIRED:['Retired','Retirado']}
const why = (list:string[], t:T) => list.map(reason => label(reasons,reason,t)).join('; ')
const refusal = (error:unknown, t:T) => {
  const failure = failureOf(error)
  if (failure.status === 401 || failure.status === 403) return t('You don’t have access to this action.','Não tem acesso a esta ação.')
  if (failure.status === 503 || failure.status === null) return t('The dataset catalogue is not reachable. Try again.','O catálogo de dados não está acessível. Tente novamente.')
  // The catalogue explains its refusals in English; a translated lead says what kind of refusal it is.
  const lead = failure.status === 409 ? t('This changed in the meantime.','Isto mudou entretanto.') : t('The catalogue did not accept this.','O catálogo não aceitou isto.')
  return failure.detail ? `${lead} ${failure.detail}` : lead
}

function useCatalogue(ctx:Context) {
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState<string>()
  const running = useRef(false)
  async function run<R>(work:() => Promise<R>): Promise<R|undefined> {
    if (running.current) return
    running.current = true; setBusy(true); setError(undefined)
    try { return await work() } catch (e) { setError(refusal(e,ctx.t)) } finally { running.current = false; setBusy(false) }
  }
  const operation = <R,>(body:object) => ctx.request<R>(root + base + '/operations',json(body))
  return {busy, run, operation, alert:error ? <AdwaitaBanner>{error}</AdwaitaBanner> : null, fail:setError}
}

/**
 * A small drawing of where data lies. Seen against the whole region, a small source is marked where it is; seen
 * close, the frame is the data's own extent and the region's outline is whatever part of it passes through.
 */
function Sketch({region,extent,close,children,title}: {
  region:Region; extent?:Box|null|undefined; close?:boolean; children?:(s:ReturnType<typeof sketch>) => ReactNode; title:string
}) {
  const margin = extent ? Math.max(extent[2] - extent[0],extent[3] - extent[1],1e-4) * 0.15 : 0
  const bounds: Box = close && extent ? [extent[0] - margin,extent[1] - margin,extent[2] + margin,extent[3] + margin] : around(region.bounds,extent) ?? region.bounds
  const s = sketch(bounds,320,240)
  const box = extent && [s.point([extent[0],extent[3]]),s.point([extent[2],extent[1]])] as const
  const small = box && !close && box[1][0] - box[0][0] < 8 && box[1][1] - box[0][1] < 8
  return <svg className="rd-sketch" viewBox={`-4 -4 ${s.width + 8} ${s.height + 8}`} role="img" aria-label={title}>
    <path className="rd-sketch-region" d={s.draw(region.coverage).path}/>
    {box && (small ? <circle className="rd-sketch-extent" cx={(box[0][0] + box[1][0]) / 2} cy={(box[0][1] + box[1][1]) / 2} r={7}/>
      : <rect className="rd-sketch-extent" x={box[0][0]} y={box[0][1]} width={Math.max(2,box[1][0] - box[0][0])} height={Math.max(2,box[1][1] - box[0][1])}/>)}
    {children?.(s)}
  </svg>
}

interface Installed {regionId:string; text:string}
function Overview({ctx,catalogue,region,reload,installed,setInstalled}: {
  ctx:Context; catalogue:Catalogue; region:Region|undefined; reload:() => void; installed:Installed|undefined; setInstalled:(value:Installed) => void
}) {
  const {t,navigate,lang} = ctx
  const {busy,run,operation,alert} = useCatalogue(ctx)
  const go = (changes:Record<string,string|null>) => navigate('admin',{admin:'datasets',...changes})
  async function install(file:File) {
    await run(async () => {
      if (file.size > 6 * 1024 * 1024) throw Object.assign(Error('too large'),{status:422,detail:'A regional configuration is at most 6 MB.'})
      let configuration: unknown
      try { configuration = JSON.parse(await file.text()) } catch { throw Object.assign(Error('not json'),{status:422,detail:'The file is not JSON.'}) }
      const result = await operation<{regionId:string; activated:boolean; datasets:{status:string}[]}>({operation:'region.install',configuration,mutationId:crypto.randomUUID()})
      setInstalled({regionId:result.regionId,text:result.activated ? t(`Installed ${result.regionId}: ${result.datasets.filter(d => d.status === 'CREATED').length} datasets registered.`,
        `${result.regionId} instalada: ${result.datasets.filter(d => d.status === 'CREATED').length} conjuntos registados.`) : t('This configuration is already installed.','Esta configuração já está instalada.')})
      reload(); go({region:result.regionId})
    })
  }
  const regions = <Group title={t('Regions','Regiões')}>
    {catalogue.regions.map(entry => <Row key={entry.id} title={entry.title} icon={<Globe/>}
      subtitle={[entry.countryCodes.join(', '),entry.grid.crs,t(`${entry.grid.cellSizeMetres} m cells`,`células de ${entry.grid.cellSizeMetres} m`),entry.datasets === 1 ? t('1 dataset','1 conjunto') : t(`${entry.datasets} datasets`,`${entry.datasets} conjuntos`)].filter(Boolean).join(' · ')}
      end={entry.id === region?.id ? <Check aria-label={t('Shown','Apresentada')}/> : entry.state === 'RETIRED' ? t('Retired','Retirada') : undefined}
      {...(entry.id !== region?.id && entry.state !== 'RETIRED' ? {open:() => go({region:entry.id})} : {})}/>)}
    <div className="rd-pad">
      <small>{t('A region is installed from its configuration file: coverage, coordinate systems, processing grid, providers and detectors.',
        'Uma região é instalada a partir do seu ficheiro de configuração: cobertura, sistemas de coordenadas, grelha de processamento, fornecedores e detetores.')}</small>
      <label className="rd-file"><FileUp size={16}/>{t('Install a regional configuration','Instalar uma configuração regional')}
        <input type="file" accept="application/json,.json" hidden disabled={busy} onChange={e => {const file = e.target.files?.[0]; e.target.value = ''; if (file) void install(file)}}/></label>
    </div>
  </Group>
  if (!region) return <>{alert}<AdwaitaStatusPage icon={<Globe/>} title={t('No region is configured','Nenhuma região configurada')}
    description={t('Install a regional configuration to register datasets.','Instale uma configuração regional para registar conjuntos de dados.')}/>{regions}</>
  return <>
    <div className="rd-actions"><h2>{region.title}</h2>
      <Button variant="primary" icon={<Plus/>} onClick={() => go({region:region.id,registration:'new'})}>{t('Add dataset','Adicionar conjunto')}</Button></div>
    {alert}{installed?.regionId === region.id && <AdwaitaBanner>{installed.text}</AdwaitaBanner>}
    <Unfinished ctx={ctx} region={region}/>
    <Read<{datasets:Listed[]}> ctx={ctx} path={`${base}/regions/${region.id}/datasets`}>{({datasets}) =>
      <Group title={t('Datasets','Conjuntos de dados')}>
        {datasets.map(dataset => <Row key={dataset.id} icon={kindIcon(dataset.kind)} title={dataset.title}
          subtitle={<>{[t(kinds[dataset.kind][0],kinds[dataset.kind][1]),dataset.edition?.format.replaceAll('_',' '),
            dataset.edition && t(`edition ${dataset.edition.sequence}`,`edição ${dataset.edition.sequence}`),
            dataset.edition?.resolutionMetres ? `${dataset.edition.resolutionMetres.toLocaleString(lang)} m` : null,
            dataset.edition?.features ? t(`${dataset.edition.features.toLocaleString(lang)} features`,`${dataset.edition.features.toLocaleString(lang)} elementos`) : null].filter(Boolean).join(' · ')}
            {dataset.edition && !dataset.edition.processing.eligible && <span className="rd-note">{t('Not processed: ','Não processado: ')}{why(dataset.edition.processing.reasons,t)}</span>}</>}
          end={dataset.state !== 'ACTIVE' ? label(states,dataset.state,t) : dataset.detectors.length === 1 ? t('1 detector','1 detetor')
            : dataset.detectors.length ? t(`${dataset.detectors.length} detectors`,`${dataset.detectors.length} detetores`) : undefined}
          open={() => go({region:region.id,dataset:dataset.id})}/>)}
        {!datasets.length && <p className="rd-pad">{t('No datasets yet. Add files, a mounted directory or a remote service.','Ainda sem conjuntos. Adicione ficheiros, um diretório montado ou um serviço remoto.')}</p>}
      </Group>}
    </Read>
    <Group title={t('Detectors in this region','Detetores nesta região')}>
      {catalogue.detectors.map(detector => {
        const configured = region.detectors.find(entry => entry.key === detector.key)
        return <Row key={detector.key} title={detectorTitle(detector,t)} subtitle={needs(detector,t,lang)}
          end={!configured ? t('Not configured','Não configurado') : configured.enabled ? t('On','Ativo') : t('Off','Inativo')}/>
      })}
    </Group>
    {regions}
  </>
}

function Unfinished({ctx,region}: {ctx:Context; region:Region}) {
  const {t,navigate,lang} = ctx
  const {operation} = useCatalogue(ctx)
  const [rows,setRows] = useState<{id:string; kind:DatasetKind; format:string; title:string; updatedAt:string}[]>([])
  useEffect(() => {
    let current = true
    void operation<{registrations:typeof rows}>({operation:'registrations',regionId:region.id}).then(result => {if (current) setRows(result.registrations)},() => {})
    return () => {current = false}
  }, [region.id])
  if (!rows.length) return null
  return <Group title={t('Unfinished registrations','Registos por terminar')}>
    {rows.map(row => <Row key={row.id} icon={kindIcon(row.kind)} title={row.title} subtitle={[t(kinds[row.kind][0],kinds[row.kind][1]),row.format.replaceAll('_',' ')].join(' · ')}
      end={<small>{new Date(row.updatedAt).toLocaleDateString(lang)}</small>} open={() => navigate('admin',{admin:'datasets',region:region.id,registration:row.id})}/>)}
  </Group>
}

function Dataset({ctx,id}: {ctx:Context; id:string}) {
  const {t,navigate,lang} = ctx
  const {busy,run,operation,alert} = useCatalogue(ctx)
  const [confirming,confirm] = useState(false)
  return <Read<Detail> ctx={ctx} path={`${base}/datasets/${id}`}>{(dataset,reload) => {
    const active = dataset.editions.find(edition => edition.editionId === dataset.activeEditionId)
    const change = (changed:object) => run(async () => {
      await operation({operation:'dataset.change',id:dataset.id,expectedRevision:dataset.revision,mutationId:crypto.randomUUID(),change:changed}); confirm(false); reload()
    })
    return <>
      <div className="rd-actions">
        <Button icon={<ArrowLeft/>} onClick={() => navigate('admin',{admin:'datasets',region:dataset.regionId,dataset:null})}>{t('Datasets','Conjuntos de dados')}</Button>
        <h2>{dataset.title}</h2>
      </div>
      {alert}
      <Group title={t(kinds[dataset.kind][0],kinds[dataset.kind][1])}>
        <Row title={label(states,dataset.state,t)} subtitle={dataset.key} icon={<Database/>}/>
        {active && <>
          <Row title={t('Source','Origem')} subtitle={active.source.identity.startsWith('upload:') ? t('Uploaded files','Ficheiros enviados') : active.source.identity} end={active.declaration.format.replaceAll('_',' ')}/>
          <Row title={t('Coordinate system','Sistema de coordenadas')} end={active.declaration.crs ?? t('Unknown','Desconhecido')}/>
          {active.declaration.resolutionMetres !== null && <Row title={t('Resolution','Resolução')} end={`${active.declaration.resolutionMetres.toLocaleString(lang)} m`}/>}
          <Row title={t('Licence','Licença')} subtitle={active.declaration.rights.attribution} end={active.declaration.rights.licence}/>
          <Row title={active.processing.eligible ? t('Eligible for detection','Elegível para deteção') : t('Not processed','Não processado')}
            subtitle={active.processing.eligible ? active.capabilities.map(entry => label(capabilityNames,entry,t)).join(', ') : why(active.processing.reasons,t)}
            icon={active.processing.eligible ? <Check/> : <TriangleAlert/>}/>
        </>}
      </Group>
      {active && <DetectorChoice ctx={ctx} chosen={dataset.detectors} eligibility={dataset.eligibility} disabled={busy || dataset.state !== 'ACTIVE'}
        save={detectors => void change({action:'DETECTORS',detectors})}/>}
      <Group title={t('Editions','Edições')}>
        {dataset.editions.map(edition => <Row key={edition.editionId}
          title={t(`Edition ${edition.sequence}`,`Edição ${edition.sequence}`) + (edition.editionId === dataset.activeEditionId ? ' · ' + t('in use','em uso') : '')}
          subtitle={[new Date(edition.createdAt).toLocaleDateString(lang),edition.source.files.length === 1 ? t('1 file','1 ficheiro') : t(`${edition.source.files.length} files`,`${edition.source.files.length} ficheiros`),
            bytes(edition.source.files.reduce((sum,file) => sum + file.byteSize,0),lang),
            edition.features !== null ? t(`${edition.features.toLocaleString(lang)} features`,`${edition.features.toLocaleString(lang)} elementos`) : null,
            edition.transformations.map(step => step.step.replaceAll('_',' ').toLowerCase()).join(' → ')].filter(Boolean).join(' · ')}
          end={<small><code>{edition.contentSha256.slice(0,12)}</code></small>}/>)}
      </Group>
      <div className="rd-actions">
        <Button icon={<Plus/>} onClick={() => navigate('admin',{admin:'datasets',region:dataset.regionId,dataset:null,registration:'new'})}>{t('Register a new edition','Registar uma nova edição')}</Button>
        {dataset.state === 'ACTIVE' && <Button icon={<Pause/>} disabled={busy} onClick={() => void change({action:'PAUSE'})}>{t('Pause','Pausar')}</Button>}
        {dataset.state !== 'ACTIVE' && <Button icon={<Play/>} disabled={busy} onClick={() => void change({action:'RESUME'})}>{t('Resume','Retomar')}</Button>}
        {dataset.state !== 'RETIRED' && !confirming && <Button icon={<Trash2/>} disabled={busy} onClick={() => confirm(true)}>{t('Retire','Retirar')}</Button>}
      </div>
      {confirming && <div className="rd-pad">
        <p>{t('Retire this dataset? It stops being used and shown. Its editions and everything found with it are kept.',
          'Retirar este conjunto? Deixa de ser usado e apresentado. As edições e tudo o que foi encontrado com ele são mantidos.')}</p>
        <div className="rd-actions"><Button disabled={busy} onClick={() => confirm(false)}>{t('Cancel','Cancelar')}</Button>
          <Button variant="primary" destructive busy={busy} onClick={() => void change({action:'RETIRE'})}>{t('Retire','Retirar')}</Button></div>
      </div>}
      <small>{t('A new edition under the same identifier replaces the one in use. Earlier editions are never changed.',
        'Uma nova edição com o mesmo identificador substitui a que está em uso. As edições anteriores nunca são alteradas.')}</small>
    </>
  }}</Read>
}

/** Which detectors read a dataset. In a registration the choice is part of the draft; on a dataset it is saved on its own. */
function DetectorChoice({ctx,chosen,eligibility,disabled,save,immediate}: {
  ctx:Context; chosen:string[]; eligibility:Eligibility[]; disabled:boolean; save:(detectors:string[]) => void; immediate?:boolean
}) {
  const {t} = ctx
  const [picked,pick] = useState(chosen)
  useEffect(() => pick(chosen), [chosen.join(',')])
  const changed = [...picked].sort().join(',') !== [...chosen].sort().join(',')
  return <Group title={t('Detectors','Detetores')}>
    <fieldset className="rd-pad" disabled={disabled}>
      {eligibility.map(entry => <label key={entry.key} className="rd-check">
        <input type="checkbox" checked={picked.includes(entry.key)} disabled={!entry.eligible && !picked.includes(entry.key)}
          onChange={e => {const next = e.target.checked ? [...picked,entry.key] : picked.filter(key => key !== entry.key); pick(next); if (immediate) save(next)}}/>
        <span>{detectorTitle(entry,t)}{!entry.eligible && <small>{t('Cannot run on this dataset: ','Não pode correr neste conjunto: ')}{label(reasons,entry.reason ?? '',t)}</small>}</span>
      </label>)}
      {changed && !immediate && <div className="rd-actions"><Button variant="primary" onClick={() => save(picked)}>{t('Save detectors','Guardar detetores')}</Button></div>}
    </fieldset>
  </Group>
}

const stepTitles: [string,string][] = [['Source','Origem'],['What was found','O que foi encontrado'],['Fields and classes','Campos e classes'],
  ['Units and reference','Unidades e referência'],['Preview','Pré-visualização'],['Quality and rights','Qualidade e direitos'],['Processing estimate','Estimativa de processamento'],['Activate','Ativar']]

function Wizard({ctx,catalogue,region,id,started}: {ctx:Context; catalogue:Catalogue; region:Region; id:string; started:(id:string) => void}) {
  const {t,navigate,lang} = ctx
  const {busy,run,operation,alert,fail} = useCatalogue(ctx)
  const [registration,setRegistration] = useState<Registration>()
  const [draft,setDraft] = useState<Draft>(emptyDraft)
  const [step,setStep] = useState(1)
  const [dirty,setDirty] = useState(false)
  const [kind,setKind] = useState<DatasetKind>('FEATURES')
  const [origin,setOrigin] = useState<'UPLOAD'|'MOUNT'|'REMOTE'>('UPLOAD')
  const [files,setFiles] = useState<File[]>([])
  const [progress,setProgress] = useState<{sent:number; total:number}>()
  const [mount,setMount] = useState({id:catalogue.mounts[0] ?? '',path:''})
  const [listing,setListing] = useState<{path:string; entries:{name:string; type:string; byteSize:number|null; supported:boolean}[]}>()
  const [remote,setRemote] = useState({url:'',format:'',layer:''})
  const [preview,setPreview] = useState<Preview>()
  const [estimate,setEstimate] = useState<Estimate>()
  const [detectors,setDetectors] = useState<string[]>([])
  const [done,setDone] = useState<{sequence:number; features:number|null; created:boolean; datasetId:string}>()
  const [running,setRunning] = useState(false)
  const [again,setAgain] = useState(0)
  /** The registration this screen started itself: it holds what it was answered and is not read a second time. */
  const own = useRef<string | undefined>(undefined)
  /** The preview or estimate already asked for, so a refusal is shown once instead of being asked for over and over. */
  const asked = useRef('')
  const change = (changes:Partial<Draft>) => {setDraft(current => ({...current,...changes})); setDirty(true)}
  const leave = () => navigate('admin',{admin:'datasets',region:region.id,registration:null})

  // A registration that already exists is read again: its draft is whatever the catalogue holds.
  useEffect(() => {
    if (id === 'new' || own.current === id) return
    let current = true
    void run(async () => {
      const read = await operation<Registration>({operation:'registration.read',id})
      if (!current) return
      // What the inspection suggests fills only what the stored draft leaves open; continuing past a step confirms it.
      setRegistration(read); setKind(read.kind); setDraft(resumedDraft(read.declaration,read.suggestion)); setDirty(read.state === 'INSPECTED')
      setDetectors((read.declaration?.detectors as string[]|undefined) ?? [])
      setStep(read.state !== 'INSPECTED' ? 8 : 2)
    })
    return () => {current = false}
  }, [id])

  async function upload(group:string) {
    const names = uploadNames(files.map(file => file.name)), total = files.reduce((sum,file) => sum + file.size,0)
    let sent = 0
    setProgress({sent,total})
    for (const [index,file] of files.entries()) {
      let held = 0
      for (let attempt = 0;;attempt++) {
        try {
          for (const part of fileParts(file.size,held)) {
            await ctx.request(`${root}${base}/uploads/${group}/${names[index]}?offset=${part.offset}&final=${part.final ? 1 : 0}`,
              {method:'PUT',headers:{'Content-Type':'application/octet-stream'},body:file.slice(part.offset,part.end)})
            held = part.end; setProgress({sent:sent + held,total})
          }
          break
        } catch (error) {
          // The catalogue says how much of the file it holds; continue from there instead of starting again.
          const failure = failureOf(error), body = error && typeof error === 'object' && 'body' in error && error.body && typeof error.body === 'object' ? error.body as {held?:unknown} : {}
          const resume = failure.code === 'upload_out_of_order' && typeof body.held === 'number' && body.held <= file.size ? body.held : null
          if ((resume === null && failure.status !== null) || attempt >= 3) throw error
          if (resume !== null) held = resume
          else await new Promise(wait => setTimeout(wait,1500 * (attempt + 1)))
        }
      }
      sent += file.size
    }
    return names
  }
  const start = () => run(async () => {
    const requestId = crypto.randomUUID()
    let access: Record<string,unknown>
    if (origin === 'UPLOAD') {
      if (!files.length) return
      if (files.some(file => file.size > catalogue.limits.uploadBytes)) throw Object.assign(Error('large'),{status:422,detail:`A file is larger than this installation accepts (${bytes(catalogue.limits.uploadBytes,'en')}). Use a mounted directory.`})
      await upload(requestId); access = {type:'UPLOAD',uploadId:requestId}
    } else if (origin === 'MOUNT') access = {type:'MOUNT',mountId:mount.id,path:mount.path}
    else access = {type:'REMOTE',url:remote.url.trim(),...(remote.layer.trim() ? {layer:remote.layer.trim()} : {})}
    setProgress(undefined)
    const begun = await operation<Registration>({operation:'registration.start',registration:{requestId,regionId:region.id,kind,access,...(origin === 'REMOTE' ? {format:remote.format} : {})}})
    const title = draft.title.trim() || String(begun.suggestion.title ?? ''), identity = {title,key:keyOf(title),licence:draft.licence,attribution:draft.attribution,sourceUrl:draft.sourceUrl}
    // The catalogue keeps what was typed and what the source itself states, so the registration can be resumed. What
    // the inspection only suggests is shown in the next steps and stored when they are confirmed.
    const kept = await operation<Registration>({operation:'registration.declare',id:begun.id,expectedRevision:begun.revision,
      declaration:declarationOf(statedDraft(identity,begun.inspection),begun.format)})
    own.current = begun.id; started(begun.id)
    setRegistration(kept); setDraft(draftOf(null,begun.suggestion,identity))
    setStep(2); setDirty(true)
    navigate('admin',{admin:'datasets',region:region.id,registration:begun.id},true)
  })
  /** Stores the draft with the catalogue, which answers with what stands between it and a usable dataset. */
  const declare = (next:number, chosen = detectors) => run(async () => {
    if (!registration) return
    if (dirty || !registration.declaration) {
      const declared = await operation<Registration>({operation:'registration.declare',id:registration.id,expectedRevision:registration.revision,declaration:declarationOf(draft,registration.format,chosen)})
      setRegistration(declared); setDirty(false); setPreview(undefined); setEstimate(undefined)
    }
    setStep(next)
  })
  useEffect(() => {
    if (!registration?.declaration || dirty || busy) return
    const wanted = step === 5 && !preview && !registration.validation?.issues.some(issue => issue.severity === 'ERROR') ? 'preview' : step === 7 && !estimate ? 'estimate' : null
    const request = `${wanted}:${registration.revision}:${again}`
    if (!wanted || asked.current === request) return
    asked.current = request
    if (wanted === 'preview') void run(async () => setPreview(await operation<Preview>({operation:'registration.preview',id:registration.id})))
    else void run(async () => setEstimate(await operation<Estimate>({operation:'registration.estimate',id:registration.id})))
  }, [step,registration?.revision,dirty,busy,again])
  const browse = (path:string) => run(async () => {
    setListing(await operation({operation:'mount.list',mountId:mount.id,...(path ? {path} : {})})); setMount(current => ({...current,path}))
  })
  async function activate() {
    if (!registration) return
    setRunning(true); fail(undefined)
    const mutationId = crypto.randomUUID()
    try {
      let current = registration
      if (dirty || detectors.join() !== ((registration.declaration?.detectors as string[]|undefined) ?? []).join()) {
        current = await operation<Registration>({operation:'registration.declare',id:registration.id,expectedRevision:registration.revision,declaration:declarationOf(draft,registration.format,detectors)})
        setRegistration(current); setDirty(false)
      }
      // Long imports answer "running": the same request is repeated until the catalogue hands over its result.
      for (let attempt = 0; attempt < 240; attempt++) {
        const result = await operation<{status?:string; created?:boolean; edition?:{sequence:number; features:number|null}; dataset?:{id:string}}>(
          {operation:'registration.activate',id:current.id,expectedRevision:current.revision,mutationId,detectors})
        if (result.status === 'RUNNING') { await new Promise(wait => setTimeout(wait,3000)); continue }
        setDone({sequence:result.edition!.sequence,features:result.edition!.features,created:result.created === true,datasetId:result.dataset!.id}); return
      }
      fail(t('The import is still running. Open this registration again later.','A importação ainda está a decorrer. Abra este registo mais tarde.'))
    } catch (error) { fail(refusal(error,t)) } finally { setRunning(false) }
  }
  const abandon = () => run(async () => {
    if (registration && registration.state === 'INSPECTED') await operation({operation:'registration.abandon',id:registration.id,expectedRevision:registration.revision})
    leave()
  })

  const inspection = registration?.inspection, validation = registration?.validation
  const vector = inspection?.structure.layers.length ? true : false, layer = inspection?.structure.layers.find(entry => !draft.layer || entry.name === draft.layer) ?? inspection?.structure.layers[0]
  const fields = layer?.fields ?? [], errors = validation?.issues.filter(issue => issue.severity === 'ERROR') ?? []
  const fieldSelect = (value:string, set:(value:string) => void, title:string) => <label>{title}
    <select value={value} onChange={e => set(e.target.value)}><option value="">{t('None','Nenhum')}</option>{fields.map(field => <option key={field.name}>{field.name}</option>)}</select></label>
  const issues = (list:Issue[]) => list.map((issue,index) => <Row key={index} icon={issue.severity === 'ERROR' ? <CircleAlert/> : <TriangleAlert/>}
    title={issue.severity === 'ERROR' ? t('Must be resolved','Tem de ser resolvido') : t('Note','Nota')} subtitle={t(issue.detail,findings[issue.code] ?? issue.detail)}/>)
  const next = (to:number, enabled = true, text = t('Continue','Continuar')) => <div className="rd-actions">
    {step > 2 && <Button disabled={busy} onClick={() => setStep(step - 1)}>{t('Back','Voltar')}</Button>}
    <Button variant="primary" busy={busy} disabled={!enabled} onClick={() => void declare(to)}>{text}</Button></div>

  return <div className="rd-stack" data-unsaved={dirty && !done}>
    <div className="rd-actions">
      <Button icon={<ArrowLeft/>} onClick={() => {if (!dirty || done || window.confirm(t('Leave this registration? It stays under “Unfinished registrations”.','Sair deste registo? Fica em “Registos por terminar”.'))) leave()}}>{t('Datasets','Conjuntos de dados')}</Button>
      <h2>{draft.title || t('New dataset','Novo conjunto')}</h2>
    </div>
    <ol className="rd-steps" aria-label={t('Registration steps','Passos do registo')}>
      {stepTitles.map((title,index) => <li key={index} aria-current={step === index + 1 ? 'step' : undefined} data-done={step > index + 1}>
        <span>{index + 1}</span>{t(...title)}</li>)}
    </ol>
    {alert}

    {step === 1 && <Group title={t('1. Source','1. Origem')}>
      <div className="rd-pad">
        <div className="rd-choice" role="radiogroup" aria-label={t('Kind of data','Tipo de dados')}>
          {datasetKinds.map(entry => <button key={entry} type="button" role="radio" aria-checked={kind === entry} onClick={() => {setKind(entry); setFiles([]); setRemote({url:'',format:kindServices[entry][0] ?? '',layer:''}); if (origin === 'REMOTE' && !kindServices[entry].length) setOrigin('UPLOAD')}}>
            {kindIcon(entry)}<span><strong>{t(kinds[entry][0],kinds[entry][1])}</strong><small>{t(kinds[entry][2],kinds[entry][3])}</small></span></button>)}
        </div>
        <div className="rd-actions" role="group" aria-label={t('Where the data is','Onde estão os dados')}>
          <Button aria-pressed={origin === 'UPLOAD'} variant={origin === 'UPLOAD' ? 'tonal' : 'text'} icon={<FileUp/>} onClick={() => setOrigin('UPLOAD')}>{t('Files from this device','Ficheiros deste dispositivo')}</Button>
          {catalogue.mounts.length > 0 && <Button aria-pressed={origin === 'MOUNT'} variant={origin === 'MOUNT' ? 'tonal' : 'text'} icon={<FolderOpen/>} onClick={() => {setOrigin('MOUNT'); if (!listing) void browse('')}}>{t('Directory on the server','Diretório no servidor')}</Button>}
          {kindServices[kind].length > 0 && <Button aria-pressed={origin === 'REMOTE'} variant={origin === 'REMOTE' ? 'tonal' : 'text'} icon={<Globe/>} onClick={() => {setOrigin('REMOTE'); setRemote(current => ({...current,format:current.format || kindServices[kind][0]!}))}}>{t('Remote service','Serviço remoto')}</Button>}
        </div>
        {origin === 'UPLOAD' && <>
          <label className="rd-file"><FileUp size={16}/>{t('Choose files','Escolher ficheiros')}
            <input type="file" multiple hidden accept={kindFiles[kind]} onChange={e => {const chosen = [...e.target.files ?? []]; e.target.value = ''; setFiles(chosen)
              if (chosen[0] && !draft.title) change({title:chosen[0].name.replace(/\.[A-Za-z0-9]+$/,'').replace(/[_-]+/g,' ')})}}/></label>
          {files.length > 0 && <ul className="rd-files">{files.map(file => <li key={file.name}><span>{file.name}</span><small>{bytes(file.size,lang)}</small></li>)}</ul>}
          <small>{t('A shapefile needs its .shp, .dbf and .prj together. Large point clouds are better read from a directory on the server.',
            'Um shapefile precisa dos ficheiros .shp, .dbf e .prj em conjunto. Nuvens de pontos grandes são melhor lidas de um diretório no servidor.')}</small>
        </>}
        {origin === 'MOUNT' && <>
          {catalogue.mounts.length > 1 && <label>{t('Mounted directory','Diretório montado')}<select value={mount.id} onChange={e => {setMount({id:e.target.value,path:''}); setListing(undefined)}}>
            {catalogue.mounts.map(entry => <option key={entry}>{entry}</option>)}</select></label>}
          <Row icon={<FolderOpen/>} title={mount.id + (mount.path ? '/' + mount.path : '')} subtitle={t('The selected file or directory is read where it is; nothing is copied.','O ficheiro ou diretório selecionado é lido onde está; nada é copiado.')}/>
          {listing && <div className="rd-list">
            {mount.path && listing.path === mount.path && <Row icon={<ArrowLeft/>} title=".." open={() => void browse(mount.path.split('/').slice(0,-1).join('/'))}/>}
            {listing.entries.map(entry => entry.type === 'DIRECTORY'
              ? <Row key={entry.name} icon={<FolderOpen/>} title={entry.name} open={() => void browse([listing.path,entry.name].filter(Boolean).join('/'))}/>
              : <Row key={entry.name} title={entry.name} subtitle={entry.byteSize !== null ? bytes(entry.byteSize,lang) : undefined}
                  end={mount.path === [listing.path,entry.name].filter(Boolean).join('/') ? <Check/> : undefined}
                  {...(entry.supported ? {open:() => {setMount(current => ({...current,path:[listing.path,entry.name].filter(Boolean).join('/')})); if (!draft.title) change({title:entry.name.replace(/\.[A-Za-z0-9]+$/,'').replace(/[_-]+/g,' ')})}} : {})}/>)}
            {!listing.entries.length && <p className="rd-pad">{t('This directory is empty.','Este diretório está vazio.')}</p>}
          </div>}
        </>}
        {origin === 'REMOTE' && <>
          <label>{t('Service','Serviço')}<select value={remote.format} onChange={e => setRemote({...remote,format:e.target.value})}>{kindServices[kind].map(format => <option key={format}>{format}</option>)}</select></label>
          <label>{t('Address (https)','Endereço (https)')}<Input type="url" required maxLength={2000} placeholder="https://" value={remote.url} onChange={e => setRemote({...remote,url:e.target.value})}/></label>
          {['WMTS','WFS'].includes(remote.format) && <label>{t('Layer','Camada')}<Input maxLength={240} value={remote.layer} onChange={e => setRemote({...remote,layer:e.target.value})}/></label>}
        </>}
        <label>{t('Title','Título')}<Input maxLength={240} value={draft.title} onChange={e => change({title:e.target.value})}/></label>
        <div className="rd-grid">
          <label>{t('Licence','Licença')}<Input maxLength={240} placeholder="CC BY 4.0" value={draft.licence} onChange={e => change({licence:e.target.value})}/></label>
          <label>{t('Attribution','Atribuição')}<Input maxLength={2000} value={draft.attribution} onChange={e => change({attribution:e.target.value})}/></label>
        </div>
        {progress && <div role="status"><progress max={progress.total || 1} value={progress.sent}/> <small>{bytes(progress.sent,lang)} / {bytes(progress.total,lang)}</small></div>}
        <div className="rd-actions"><Button variant="primary" busy={busy} disabled={!draft.licence.trim() || !draft.attribution.trim() ||
          (origin === 'UPLOAD' ? !files.length : origin === 'MOUNT' ? !mount.path : !/^https:\/\/\S+$/.test(remote.url.trim()))}
          onClick={() => void start()}>{t('Inspect','Inspecionar')}</Button></div>
      </div>
    </Group>}

    {step === 2 && inspection && <>
      <Group title={t('2. What was found','2. O que foi encontrado')}>
        <Row title={inspection.format.replaceAll('_',' ')} subtitle={inspection.files.map(file => file.name).slice(0,6).join(', ') + (inspection.files.length > 6 ? ` +${inspection.files.length - 6}` : '')}
          end={inspection.byteSize !== null ? bytes(inspection.byteSize,lang) : undefined} icon={<Database/>}/>
        <Row title={t('Coordinate system','Sistema de coordenadas')} icon={inspection.crs.declared ? <Check/> : <TriangleAlert/>}
          subtitle={inspection.crs.declared ? [inspection.crs.description,t('stated by the source','indicado pela origem'),!inspection.crs.resolved && t('not known to this region','desconhecido nesta região')].filter(Boolean).join(' · ')
            : t('The source does not say. You confirm it in step 4; it is never guessed.','A origem não indica. Confirma-o no passo 4; nunca é adivinhado.')}
          end={inspection.crs.declared ?? t('Unknown','Desconhecido')}/>
        {inspection.extent.geographic && <Row title={t('Extent','Extensão')} subtitle={inspection.extent.geographic.map(value => value.toFixed(4)).join(', ')}/>}
        {inspection.structure.raster && <Row title={t('Raster','Raster')} subtitle={[`${inspection.structure.raster.width} × ${inspection.structure.raster.height}`,
          t(`${inspection.structure.raster.bands} bands`,`${inspection.structure.raster.bands} bandas`),inspection.structure.raster.sampleType,
          inspection.structure.raster.noData !== null ? `NoData ${inspection.structure.raster.noData}` : t('no NoData value','sem valor NoData')].join(' · ')}/>}
        {inspection.structure.points && <Row title={t('Points','Pontos')} subtitle={[inspection.structure.points.count.toLocaleString(lang),
          inspection.structure.points.classes.length ? t('classes ','classes ') + inspection.structure.points.classes.map(entry => entry.code).join(', ') : t('unclassified','sem classificação')].join(' · ')}/>}
        {inspection.structure.tiles && <Row title={t('Tiles','Mosaicos')} subtitle={[`z${inspection.structure.tiles.minZoom}–${inspection.structure.tiles.maxZoom}`,...inspection.structure.tiles.formats].join(' · ')}/>}
        {inspection.structure.layers.map(entry => <Row key={entry.name} icon={<Layers/>} title={entry.name}
          subtitle={[entry.geometry.filter(shape => shape !== 'NONE').map(shape => label(shapes,shape,t)).join(', '),entry.features !== null ? t(`${entry.features.toLocaleString(lang)} features`,`${entry.features.toLocaleString(lang)} elementos`) : null,
            entry.fields.map(field => field.name).slice(0,12).join(', ')].filter(Boolean).join(' · ')}/>)}
        {inspection.warnings.map((warning,index) => <Row key={index} icon={<TriangleAlert/>} title={t('Note','Nota')} subtitle={t(warning.detail,findings[warning.code] ?? warning.detail)}/>)}
      </Group>
      <Sketch region={region} extent={inspection.extent.geographic} title={t('Where the data lies in the region','Onde os dados ficam na região')}/>
      <div className="rd-actions"><Button variant="primary" onClick={() => setStep(3)}>{t('Continue','Continuar')}</Button></div>
    </>}

    {step === 3 && inspection && <Group title={t('3. Fields and classes','3. Campos e classes')}>
      <form className="rd-pad" onSubmit={e => {e.preventDefault(); void declare(4)}}>
        {vector && <>
          {inspection.structure.layers.length > 1 && <label>{t('Layer','Camada')}<select value={draft.layer} onChange={e => change({layer:e.target.value})}>
            {inspection.structure.layers.map(entry => <option key={entry.name}>{entry.name}</option>)}</select></label>}
          <div className="rd-grid">
            {fieldSelect(draft.idField,idField => change({idField}),t('Identifier field','Campo identificador'))}
            {fieldSelect(draft.nameField,nameField => change({nameField}),t('Name field','Campo do nome'))}
            {inspection.format === 'CSV' && fieldSelect(draft.longitudeField,longitudeField => change({longitudeField}),t('Longitude or X column','Coluna de longitude ou X'))}
            {inspection.format === 'CSV' && fieldSelect(draft.latitudeField,latitudeField => change({latitudeField}),t('Latitude or Y column','Coluna de latitude ou Y'))}
          </div>
          <small>{t('A stable identifier lets a later edition recognise the same feature. Without one, features are recognised by their content.',
            'Um identificador estável permite que uma edição posterior reconheça o mesmo elemento. Sem ele, os elementos são reconhecidos pelo conteúdo.')}</small>
          <strong>{t('Classification rules','Regras de classificação')}</strong>
          {draft.rules.map((rule,index) => {
            const set = (changes:Partial<typeof rule>) => change({rules:draft.rules.map((entry,position) => position === index ? {...entry,...changes} : entry)})
            const samples = fields.find(field => field.name === rule.field)?.samples ?? []
            return <fieldset key={index} className="rd-rule">
              <label>{t('When field','Quando o campo')}<select value={rule.field} onChange={e => set({field:e.target.value})}><option value=""/>{fields.map(field => <option key={field.name}>{field.name}</option>)}</select></label>
              <label>{t('is one of','é um de')}<Input value={rule.values} maxLength={2000} placeholder={samples.slice(0,3).join(', ')} onChange={e => set({values:e.target.value})}/></label>
              <label>{t('it is a','é')}<select value={rule.class} onChange={e => set({class:e.target.value})}>{featureClasses.map(entry => <option key={entry} value={entry}>{entry.replaceAll('_',' ').toLowerCase()}</option>)}</select></label>
              {kind === 'GEOLOGY' && <label>{t('For climbing','Para escalada')}<select value={rule.suitability} onChange={e => set({suitability:e.target.value})}>
                <option value="">{t('Not stated','Não indicado')}</option><option value="FAVOURABLE">{t('Favourable','Favorável')}</option><option value="NEUTRAL">{t('Neutral','Neutro')}</option><option value="UNFAVOURABLE">{t('Unfavourable','Desfavorável')}</option></select></label>}
              <Button type="button" icon={<Trash2/>} aria-label={t('Remove rule','Remover regra')} onClick={() => change({rules:draft.rules.filter((_,position) => position !== index)})}/>
            </fieldset>
          })}
          <div className="rd-actions"><Button type="button" icon={<Plus/>} onClick={() => change({rules:[...draft.rules,{field:fields[0]?.name ?? '',values:'',class:kind === 'GEOLOGY' ? 'GEOLOGY_UNIT' : kind === 'LEADS' ? 'BOULDER' : 'CLIFF',suitability:''}]})}>{t('Add rule','Adicionar regra')}</Button></div>
          <label>{t('Everything else is','Tudo o resto é')}<select value={draft.defaultClass} onChange={e => change({defaultClass:e.target.value})}>
            <option value="">{t('The usual class for this kind of data','A classe habitual para este tipo de dados')}</option>{featureClasses.map(entry => <option key={entry} value={entry}>{entry.replaceAll('_',' ').toLowerCase()}</option>)}</select></label>
        </>}
        {inspection.structure.points && <div className="rd-grid">
          <label>{t('Ground classes','Classes de solo')}<Input value={draft.ground} onChange={e => change({ground:e.target.value})}/></label>
          <label>{t('Classes to ignore','Classes a ignorar')}<Input value={draft.ignore} onChange={e => change({ignore:e.target.value})}/></label>
        </div>}
        {inspection.structure.raster && kind === 'ELEVATION' && <div className="rd-grid">
          <label>{t('Band','Banda')}<Input type="number" min={1} max={inspection.structure.raster.bands} value={draft.band} onChange={e => change({band:e.target.value})}/></label>
          <label>{t('NoData value','Valor NoData')}<Input value={draft.noData} placeholder={t('none','nenhum')} onChange={e => change({noData:e.target.value})}/></label>
          <label>{t('Scale','Escala')}<Input value={draft.scale} onChange={e => change({scale:e.target.value})}/></label>
          <label>{t('Offset','Desvio')}<Input value={draft.offset} onChange={e => change({offset:e.target.value})}/></label>
        </div>}
        {!vector && !inspection.structure.points && !(inspection.structure.raster && kind === 'ELEVATION') && <p>{t('This source has no fields to map.','Esta origem não tem campos para mapear.')}</p>}
        <div className="rd-actions"><Button type="button" disabled={busy} onClick={() => setStep(2)}>{t('Back','Voltar')}</Button>
          <Button type="submit" variant="primary" busy={busy}>{t('Continue','Continuar')}</Button></div>
      </form>
    </Group>}

    {step === 4 && inspection && <Group title={t('4. Units and reference','4. Unidades e referência')}>
      <form className="rd-pad" onSubmit={e => {e.preventDefault(); void declare(5)}}>
        <label>{t('Coordinate system','Sistema de coordenadas')}
          <Input list="rd-crs" maxLength={64} placeholder="EPSG:4326" value={draft.crs} onChange={e => change({crs:e.target.value})}/>
          <datalist id="rd-crs">{[region.grid.crs,'EPSG:4326','EPSG:3857',...region.coordinateSystems.map(system => system.id)].filter((value,index,all) => all.indexOf(value) === index).map(value => <option key={value} value={value}/>)}</datalist>
          <small>{inspection.crs.declared ? t(`The source states ${inspection.crs.declared}. Change it only if that is wrong.`,`A origem indica ${inspection.crs.declared}. Altere apenas se estiver errado.`)
            : t('The source does not say. Leave it empty if you do not know: the dataset is then listed but not processed.','A origem não indica. Deixe vazio se não souber: o conjunto fica listado mas não é processado.')}</small></label>
        {(kind === 'ELEVATION' || kind === 'POINT_CLOUD') && <div className="rd-grid">
          <label>{t('Height unit','Unidade de altura')}<select value={draft.verticalUnit} onChange={e => change({verticalUnit:e.target.value})}>
            <option value="UNKNOWN">{t('Unknown','Desconhecida')}</option><option value="metre">{t('Metres','Metros')}</option><option value="foot">{t('Feet','Pés')}</option><option value="us-survey-foot">{t('US survey feet','Pés (US survey)')}</option></select></label>
          <label>{t('Height reference','Referência de altura')}<Input maxLength={120} placeholder={t('e.g. mean sea level datum','p. ex. datum do nível médio do mar')} value={draft.verticalDatum} onChange={e => change({verticalDatum:e.target.value})}/></label>
        </div>}
        <div className="rd-grid">
          {kind !== 'IMAGERY' || inspection.structure.raster ? <label>{t('Resolution (m)','Resolução (m)')}<Input inputMode="decimal" value={draft.resolution} onChange={e => change({resolution:e.target.value})}/>
            <small>{t('Ground distance between samples. Detectors that need fine data refuse coarse data.','Distância no terreno entre amostras. Os detetores que precisam de dados finos recusam dados grosseiros.')}</small></label> : null}
          <label>{t('Acquired','Aquisição')}<Input type="date" value={draft.acquired.slice(0,10)} onChange={e => change({acquired:e.target.value})}/></label>
        </div>
        <div className="rd-actions"><Button type="button" disabled={busy} onClick={() => setStep(3)}>{t('Back','Voltar')}</Button>
          <Button type="submit" variant="primary" busy={busy}>{t('Continue','Continuar')}</Button></div>
      </form>
    </Group>}

    {step === 5 && <>
      <Group title={t('5. Preview','5. Pré-visualização')}>
        {errors.length > 0 && issues(errors)}
        {errors.length > 0 && <p className="rd-pad">{t('Go back and resolve this to see the preview.','Volte atrás e resolva isto para ver a pré-visualização.')}</p>}
        {!preview && !errors.length && (busy ? <p className="rd-pad" role="status">{t('Reading the source…','A ler a origem…')}</p>
          : <div className="rd-pad"><Button onClick={() => setAgain(n => n + 1)}>{t('Try again','Tentar novamente')}</Button></div>)}
        {preview?.summary && <>
          <Row title={t('Features that will be imported','Elementos que serão importados')} end={preview.summary.kept.toLocaleString(lang)}
            subtitle={[preview.summary.outside ? t(`${preview.summary.outside} outside the region`,`${preview.summary.outside} fora da região`) : null,
              preview.summary.unusable ? t(`${preview.summary.unusable} without usable geometry`,`${preview.summary.unusable} sem geometria utilizável`) : null,
              preview.summary.duplicates ? t(`${preview.summary.duplicates} repeated`,`${preview.summary.duplicates} repetidos`) : null,
              preview.summary.sampled ? t('from a sample of the source','a partir de uma amostra da origem') : null].filter(Boolean).join(' · ')}/>
          {Object.entries(preview.summary.classes).map(([name,count]) => <Row key={name} title={name.replaceAll('_',' ').toLowerCase()} end={count.toLocaleString(lang)}/>)}
        </>}
        {preview && !preview.summary && <Row title={t('Coverage','Cobertura')} subtitle={preview.footprints.length ? t(`${preview.footprints.length} files placed on the ground`,`${preview.footprints.length} ficheiros posicionados no terreno`)
          : preview.extent ? t('The extent the source states','A extensão indicada pela origem') : t('The source cannot be placed until its coordinate system is confirmed.','A origem não pode ser posicionada até o sistema de coordenadas ser confirmado.')}/>}
      </Group>
      {preview && <Sketch close region={region} extent={preview.extent} title={t('Preview of features and coverage','Pré-visualização de elementos e cobertura')}>{s => <>
        {preview.footprints.map((footprint,index) => footprint.geographic && <rect key={index} className="rd-sketch-file" x={s.point([footprint.geographic[0],footprint.geographic[3]])[0]} y={s.point([footprint.geographic[0],footprint.geographic[3]])[1]}
          width={Math.max(1.5,s.point([footprint.geographic[2],0])[0] - s.point([footprint.geographic[0],0])[0])} height={Math.max(1.5,s.point([0,footprint.geographic[1]])[1] - s.point([0,footprint.geographic[3]])[1])}/>)}
        {preview.features.map((feature,index) => {const drawn = s.draw(feature.geometry); return <g key={index} className="rd-sketch-feature" data-class={feature.class}>
          {drawn.path && <path d={drawn.path}/>}{drawn.points.map((point,position) => <circle key={position} cx={point[0]} cy={point[1]} r={2.5}/>)}</g>})}
      </>}</Sketch>}
      {preview && preview.features.length > 0 && <Group title={t('First features','Primeiros elementos')}>
        {preview.features.slice(0,8).map((feature,index) => <Row key={index}
          title={feature.name ?? (Object.values(feature.properties ?? {}).filter(value => typeof value === 'string' || typeof value === 'number').slice(0,2).join(' · ') || t('Unnamed','Sem nome'))}
          subtitle={[feature.class.replaceAll('_',' ').toLowerCase(),feature.suitability ? label(suitabilities,feature.suitability,t) : null].filter(Boolean).join(' · ')}/>)}
      </Group>}
      <div className="rd-actions"><Button disabled={busy} onClick={() => setStep(4)}>{t('Back','Voltar')}</Button>
        <Button variant="primary" disabled={busy || !preview || errors.length > 0} onClick={() => setStep(6)}>{t('Continue','Continuar')}</Button></div>
    </>}

    {step === 6 && <Group title={t('6. Quality and rights','6. Qualidade e direitos')}>
      <form className="rd-pad" onSubmit={e => {e.preventDefault(); void declare(7)}}>
        <div className="rd-grid">
          <label>{t('Title','Título')}<Input required maxLength={240} value={draft.title} onChange={e => change({title:e.target.value})}/></label>
          <label>{t('Identifier','Identificador')}<Input required pattern="[a-z][a-z0-9\-]{1,62}" maxLength={63} value={draft.key} onChange={e => change({key:e.target.value})}/>
            <small>{t('A dataset registered again under the same identifier becomes its next edition.','Um conjunto registado de novo com o mesmo identificador torna-se a sua edição seguinte.')}</small></label>
          <label>{t('Licence','Licença')}<Input required maxLength={240} value={draft.licence} onChange={e => change({licence:e.target.value})}/></label>
          <label>{t('Attribution','Atribuição')}<Input required maxLength={2000} value={draft.attribution} onChange={e => change({attribution:e.target.value})}/></label>
          <label>{t('Where it comes from (address)','De onde vem (endereço)')}<Input type="url" maxLength={2000} value={draft.sourceUrl} onChange={e => change({sourceUrl:e.target.value})}/></label>
        </div>
        <strong>{t('What the licence allows','O que a licença permite')}</strong>
        <label className="rd-check"><input type="checkbox" checked={draft.processing} onChange={e => change({processing:e.target.checked})}/>
          <span>{t('Processing by detectors','Processamento por detetores')}<small>{t('Without it the dataset is listed and shown, never analysed.','Sem isto o conjunto é listado e apresentado, nunca analisado.')}</small></span></label>
        <label className="rd-check"><input type="checkbox" checked={draft.offline} onChange={e => change({offline:e.target.checked})}/>
          <span>{t('Saving for offline use','Guardar para uso offline')}</span></label>
        <label className="rd-check"><input type="checkbox" checked={draft.redistribution} onChange={e => change({redistribution:e.target.checked})}/>
          <span>{t('Passing copies on to others','Passar cópias a terceiros')}</span></label>
        {validation && !dirty && <div className="rd-list">
          {issues(validation.issues)}
          <Row icon={validation.processing.eligible ? <Check/> : <TriangleAlert/>} title={validation.processing.eligible ? t('Eligible for detection','Elegível para deteção') : t('Will be listed, not processed','Será listado, não processado')}
            subtitle={validation.processing.eligible ? validation.capabilities.map(entry => label(capabilityNames,entry,t)).join(', ') : why(validation.processing.reasons,t)}/>
        </div>}
        <div className="rd-actions"><Button type="button" disabled={busy} onClick={() => setStep(5)}>{t('Back','Voltar')}</Button>
          {dirty ? <Button type="button" variant="primary" busy={busy} onClick={() => void declare(6)}>{t('Check','Verificar')}</Button>
            : <Button type="submit" variant="primary" busy={busy} disabled={!validation?.canActivate}>{t('Continue','Continuar')}</Button>}</div>
      </form>
    </Group>}

    {step === 7 && <>
      <Group title={t('7. Processing estimate','7. Estimativa de processamento')}>
        {!estimate && (busy ? <p className="rd-pad" role="status">{t('Estimating…','A estimar…')}</p>
          : <div className="rd-pad"><Button onClick={() => setAgain(n => n + 1)}>{t('Try again','Tentar novamente')}</Button></div>)}
        {estimate && <>
          <Row title={t('Processing cells','Células de processamento')} subtitle={`${estimate.grid.crs} · ${estimate.grid.cellSizeMetres} m`}
            end={(estimate.approximate ? '≈ ' : '') + estimate.cells.toLocaleString(lang)}/>
          <Row title={t('Storage for this edition','Armazenamento para esta edição')} end={bytes(estimate.storageBytes,lang)}/>
          {estimate.detectors.map(entry => <Row key={entry.key} title={detectorTitle(entry,t)} icon={entry.eligible ? <Check/> : undefined}
            subtitle={entry.eligible ? [t(`${entry.units.toLocaleString(lang)} units of work`,`${entry.units.toLocaleString(lang)} unidades de trabalho`),
              entry.days > 1 ? t(`about ${entry.days} days within this region’s limits`,`cerca de ${entry.days} dias dentro dos limites desta região`) : null].filter(Boolean).join(' · ')
              : t('Cannot run: ','Não pode correr: ') + label(reasons,entry.reason ?? '',t)}
            end={entry.eligible ? duration(entry.seconds,t) : undefined}/>)}
        </>}
      </Group>
      <small>{t('Estimates are for the whole covered ground. Only ground that was never processed with the same data and detector version is worked on.',
        'As estimativas são para todo o terreno coberto. Só é trabalhado o terreno nunca processado com os mesmos dados e versão do detetor.')}</small>
      <div className="rd-actions"><Button disabled={busy} onClick={() => setStep(6)}>{t('Back','Voltar')}</Button>
        <Button variant="primary" disabled={busy || !estimate} onClick={() => setStep(8)}>{t('Continue','Continuar')}</Button></div>
    </>}

    {step === 8 && registration && (done ? <>
      <AdwaitaStatusPage icon={<Check/>} title={done.created ? t(`Edition ${done.sequence} is in use`,`A edição ${done.sequence} está em uso`) : t('Nothing changed: this content is already in use','Nada mudou: este conteúdo já está em uso')}
        description={done.features !== null ? t(`${done.features.toLocaleString(lang)} features imported.`,`${done.features.toLocaleString(lang)} elementos importados.`) : undefined}
        action={<Button variant="primary" onClick={() => navigate('admin',{admin:'datasets',region:region.id,registration:null,dataset:done.datasetId})}>{t('Open dataset','Abrir conjunto')}</Button>}/>
    </> : registration.state !== 'INSPECTED' ? <AdwaitaStatusPage icon={<Check/>} title={t('This registration is finished','Este registo está concluído')}
        action={<Button onClick={leave}>{t('Datasets','Conjuntos de dados')}</Button>}/> : <>
      <DetectorChoice ctx={ctx} chosen={detectors} eligibility={validation?.detectors ?? []} disabled={running} save={setDetectors} immediate/>
      <Group title={t('8. Activate','8. Ativar')}>
        <div className="rd-pad">
          <p>{t('Activating stores this dataset as an edition that is never changed afterwards. The detectors you chose are scheduled for the ground it covers.',
            'Ativar guarda este conjunto como uma edição que nunca mais é alterada. Os detetores escolhidos são agendados para o terreno que cobre.')}</p>
          {running && <p role="status">{t('Importing… this can take several minutes for large sources.','A importar… pode demorar vários minutos para origens grandes.')}</p>}
          <div className="rd-actions"><Button disabled={running} onClick={() => setStep(7)}>{t('Back','Voltar')}</Button>
            <Button variant="primary" busy={running} disabled={!validation?.canActivate} onClick={() => void activate()}>{t('Activate','Ativar')}</Button></div>
        </div>
      </Group>
    </>)}

    {registration?.state === 'INSPECTED' && !done && <div className="rd-actions">
      <Button icon={<Trash2/>} disabled={busy || running} onClick={() => {if (window.confirm(t('Discard this registration and its uploaded files?','Descartar este registo e os ficheiros enviados?'))) void abandon()}}>{t('Discard registration','Descartar registo')}</Button>
    </div>}
  </div>
}

export function Datasets({ctx}: {ctx:Context}) {
  const {t,params,navigate} = ctx
  // A new registration keeps its screen when it takes its place in the address; any other registration gets its own.
  const begun = useRef<string | undefined>(undefined)
  // Said once the catalogue has been read again, which rebuilds everything below.
  const [installed,setInstalled] = useState<Installed>()
  return <div className="rd-stack">
    <div><Button icon={<ArrowLeft/>} onClick={() => navigate('admin',{admin:null,region:null,registration:null,dataset:null})}>{t('Administration','Administração')}</Button></div>
    <Read<Catalogue> ctx={ctx} path={base}>{(catalogue,reload) => {
      const active = catalogue.regions.filter(region => region.state !== 'RETIRED')
      const region = active.find(entry => entry.id === params.get('region')) ?? active[0]
      const registration = params.get('registration'), dataset = params.get('dataset')
      if (region && registration && (registration === 'new' || /^[0-9a-f-]{36}$/.test(registration))) return <Wizard key={registration === 'new' || registration === begun.current ? 'new' : registration} started={id => {begun.current = id}} ctx={ctx} catalogue={catalogue} region={region} id={registration}/>
      if (dataset && /^[0-9a-f-]{36}$/.test(dataset)) return <Dataset ctx={ctx} id={dataset}/>
      return <Overview ctx={ctx} catalogue={catalogue} region={region} reload={reload} installed={installed} setInstalled={setInstalled}/>
    }}</Read>
  </div>
}
