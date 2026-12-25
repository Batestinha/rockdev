// One lead inside Explore: what it is, how sure anyone is, and how its ground is being explored. A lead is a
// hypothesis; finding rock in an area lead keeps it open, and what nobody measured is shown as unknown.
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group} from '@topomare/ui'
import {Compass, Database, MapPin, Radar} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Read, Row} from './common.js'
import {ExplorationPanel, type Explored, type Footprint, type Steps} from './exploring.js'
import {segment} from './records.js'

interface Measure {share:number|null; status:'MEASURED'|'UNKNOWN'|'NOT_APPLICABLE'; basis:string|null}
export interface LeadSummary {
  id:string; revision:number; target:'BOULDER'|'CLIFF'; scope:'OBJECT'|'AREA'; areaType:string|null
  state:'ACTIVE'|'SUPERSEDED'|'REMOVED'|'MERGED'; resolution:'OPEN'|'CONFIRMED'|'ALREADY_KNOWN'|'COMPLETED'|'BUSTED'; placeId:string|null
  location:{type:'Point'; coordinates:[number, number]}; geometry?:{type:'Point'|'Polygon'|'MultiPolygon'; coordinates:unknown[]}
  uncertaintyMetres:number|null; label:string|null; sources:string[]
  evidenceCount:number; currentEvidenceCount:number; findingCount:number; discoveryCount:number
  explorationRevision:number; confidence:number|null; heightMetres:number|null; areaSquareMetres:number|null
}
export interface LeadDossier {
  lead:LeadSummary; requestedId:string|null
  exploration:{revision:number; dataCoverage:Measure; processingCoverage:Measure; searched:Measure & {squareMetres:number|null; patches:number}; discoveries:number}
  searchedGround:{id:string; whole:boolean; geometry:{type:string; coordinates:unknown}|null; actor:string; searchedAt:string; withdrawn:boolean}[]
}
const areaTypes:Record<string, [string, string]> = {
  COMPLEX_CLUSTER:['Rock cluster', 'Aglomerado de rocha'], ROCKFALL_RECEIVING:['Rockfall receiving area', 'Zona de receção de blocos'],
  EXPOSED_BEDROCK:['Exposed bedrock', 'Rocha exposta'], UNCLASSIFIED:['Imported area', 'Área importada']
}
/** What a lead is called when nobody named it: what it proposes. */
export function leadName(lead:Pick<LeadSummary, 'label'|'target'|'scope'|'areaType'>, t:Context['t']) {
  if (lead.label) return lead.label
  const type = lead.scope === 'AREA' ? areaTypes[lead.areaType ?? ''] : undefined
  if (type) return t(...type)
  if (lead.scope === 'AREA') return lead.target === 'CLIFF' ? t('Cliff terrain', 'Terreno de falésia') : t('Boulder terrain', 'Terreno de blocos')
  return lead.target === 'CLIFF' ? t('Possible cliff', 'Possível falésia') : t('Possible boulder', 'Possível bloco')
}
export function resolutionName(lead:Pick<LeadSummary, 'state'|'resolution'>, t:Context['t']) {
  if (lead.state === 'REMOVED') return t('Removed', 'Removida')
  if (lead.state === 'SUPERSEDED' || lead.state === 'MERGED') return t('Replaced', 'Substituída')
  return ({OPEN:t('Open', 'Aberta'), CONFIRMED:t('Confirmed', 'Confirmada'), ALREADY_KNOWN:t('Already known', 'Já conhecida'),
    COMPLETED:t('Completed', 'Concluída'), BUSTED:t('Busted', 'Sem interesse')})[lead.resolution]
}
/** A share someone measured, or the plain statement that nobody has. */
export function measureText(measure:Measure, t:Context['t']) {
  if (measure.status === 'NOT_APPLICABLE') return t('Does not apply', 'Não se aplica')
  return measure.status === 'MEASURED' && measure.share !== null ? Math.round(measure.share * 100) + ' %' : t('Not measured', 'Não medido')
}
export function exploredLead({lead, exploration, searchedGround}:LeadDossier):Explored {
  const shape = lead.geometry && lead.geometry.type !== 'Point' ? lead.geometry as Footprint : null
  return {id:lead.id, revision:lead.revision, name:lead.label ?? '',
    state:lead.state !== 'ACTIVE' ? 'CLOSED' : lead.resolution === 'OPEN' || lead.resolution === 'COMPLETED' || lead.resolution === 'BUSTED' ? lead.resolution : 'CLOSED',
    area:lead.scope === 'AREA' && !!shape, footprint:shape, discoveries:exploration.discoveries, reopened:exploration.revision - 1,
    searched:{share:exploration.searched.share, squareMetres:exploration.searched.squareMetres, areaSquareMetres:lead.areaSquareMetres},
    patches:searchedGround.filter(patch => !patch.withdrawn)}
}

export function LeadTool({ctx, id}: {ctx:Context; id:string}) {
  const {t} = ctx
  const key = segment(id)
  return <Read<LeadDossier> ctx={ctx} retain path={key && '/v1/rockdev/leads/' + key}>{(dossier, reload) => {
    const {lead, exploration} = dossier
    const base = '/v1/rockdev/leads/'
    const steps:Steps = {
      searched:(patchId, geometry, searchedAt) => ({path:base + segment(lead.id) + '/searched', body:{expectedRevision:lead.revision, patchId, whole:!geometry,
        ...(geometry ? {geometry} : {}), ...(searchedAt ? {searchedAt} : {}), note:''}}),
      withdraw:patchId => ({path:base + 'searched/' + segment(patchId) + '/withdrawal', body:{reason:''}}),
      decide:to => ({path:base + segment(lead.id) + '/resolution', body:{expectedRevision:lead.revision, resolution:to,
        reason:to === 'BUSTED' ? 'Lead busted in Explore' : to === 'COMPLETED' ? 'Lead completed in Explore' : 'Lead opened again in Explore'}}),
      done:reload
    }
    const [lon, lat] = lead.location.coordinates
    return <>
      <header><h2>{leadName(lead, t)}</h2>
        <small data-lead-resolution={lead.resolution}>{t('Lead', 'Pista')} · {lead.target === 'CLIFF' ? t('Cliff', 'Falésia') : t('Boulder', 'Bloco')} ·
          {' '}{lead.scope === 'AREA' ? t('Area', 'Área') : t('Single object', 'Objeto individual')} · {resolutionName(lead, t)}</small></header>
      {dossier.requestedId && <AdwaitaBanner>{t('This lead continues one that was merged into it.', 'Esta pista continua outra que foi fundida nela.')}</AdwaitaBanner>}
      <Group>
        <Row icon={<MapPin/>} title={lat.toFixed(6) + ', ' + lon.toFixed(6)}
          subtitle={lead.uncertaintyMetres === null ? t('Position uncertainty unknown', 'Incerteza da posição desconhecida') : '± ' + Math.round(lead.uncertaintyMetres) + ' m'}/>
        <Row icon={<Compass/>} title={t('Confidence', 'Confiança')}
          end={<output data-confidence>{lead.confidence === null ? t('Unknown', 'Desconhecida') : Math.round(lead.confidence * 100) + ' %'}</output>}/>
        <Row icon={<Radar/>} title={t('Evidence', 'Indícios')} subtitle={lead.sources.join(' · ') || undefined} end={lead.evidenceCount}/>
      </Group>
      <ExplorationPanel key={lead.id} ctx={ctx} subject={exploredLead(dossier)} steps={steps} noun={{english:'lead', portuguese:'pista'}}>
        <Row icon={<Database/>} title={t('Data coverage', 'Cobertura de dados')} end={<output data-coverage="data">{measureText(exploration.dataCoverage, t)}</output>}/>
        <Row icon={<Radar/>} title={t('Detector coverage', 'Cobertura dos detetores')} end={<output data-coverage="processing">{measureText(exploration.processingCoverage, t)}</output>}/>
      </ExplorationPanel>
    </>
  }}</Read>
}
