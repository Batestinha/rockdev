import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
// One lead inside Explore: where it is, what it may be, what supports it and what speaks against it, how its
// assessment came about, what is near, how to get there, what people found, and what can be done next. A lead is a
// hypothesis: what nobody measured is shown as unknown, a nearby place is never taken to be the same thing, and
// finding rock in an area lead keeps it open.
import {useEffect, useState, type ReactNode} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button} from '@topomare/ui'
import {Bookmark, BookmarkCheck, Camera, Check, ClipboardList, Compass, Database, Footprints, Layers, Map as MapIcon, MapPin, Mountain, Pencil, Plus, Radar,
  Route, Ruler, Undo2} from 'lucide-react'
import type {Context, LibraryItem} from '@rock/contract'
import {can, kindName, Read, Row, useSave} from './common.js'
import {ExplorationPanel, recordsChanged, type Explored, type Footprint, type Steps} from './exploring.js'
import {ConfirmForm, FindingForm, type Confirmed} from './lead-actions.js'
import {Previews} from './lead-previews.js'
import {basisName, currencyName, determinationName, distance, evidenceKindName, methodName, percent, reason, sourceName, suitabilityName, unknownName} from './lead-texts.js'
import {segment} from './records.js'
import {formatArea} from './shapes.js'

interface Measure {share:number|null; status:'MEASURED'|'UNKNOWN'|'NOT_APPLICABLE'; basis:string|null}
interface Quantity {value:number|null; status:'MEASURED'|'ESTIMATED'|'UNKNOWN'; source:string|null}
type Target = 'BOULDER'|'CLIFF'
export interface LeadSummary {
  id:string; revision:number; target:Target; scope:'OBJECT'|'AREA'; areaType:string|null
  state:'ACTIVE'|'SUPERSEDED'|'REMOVED'|'MERGED'; resolution:'OPEN'|'CONFIRMED'|'ALREADY_KNOWN'|'COMPLETED'|'BUSTED'; placeId:string|null
  location:{type:'Point'; coordinates:[number, number]}; geometry?:{type:'Point'|'Polygon'|'MultiPolygon'; coordinates:unknown[]}
  uncertaintyMetres:number|null; label:string|null; sources:string[]
  evidenceCount:number; currentEvidenceCount:number; findingCount:number; discoveryCount:number
  explorationRevision:number; confidence:number|null; heightMetres:number|null; areaSquareMetres:number|null
}
export interface Assessment {
  existence:{confidence:number|null; basis:string; explanation:string[]}
  classification:{contested:boolean; explanation:string[]}
  dimensions:{heightMetres:Quantity; areaSquareMetres:Quantity; slopeDegrees:Quantity}
  geology:{lithologies:string[]; coverage:string|null; suitability:string; explanation:string[]}
  climbability:{value:number|null; explanation:string[]}
  accessibility:{value:number|null; explanation:string[]}
  novelty:{value:number|null; nearestKnownPlaceMetres:number|null; explanation:string[]}
  evidence:{total:number; current:number; sources:string[]; independentSources:number; humanFindings:number; uncertainty:number; explanation:string[]}
  ranking:{potential:number|null; default:number|null; assumed:string[]; explanation:string[]}
  unknown:string[]
}
export interface Evidence {
  id:string; kind:string; source:string; detector:string|null; role:'SUPPORTING'|'CONFLICTING'; currency:string; target:Target
  score:number|null; summary:Record<string, unknown>; recordedAt:string; legacyCandidateId:string|null
}
export interface Finding {id:string; determination:string; method:string; actor:string; observedAt:string; note:string|null; withdrawn:boolean}
export interface LeadDossier {
  lead:LeadSummary; requestedId:string|null; assessment:Assessment|null
  evidence:Evidence[]; findings:Finding[]
  resolutions:{id:string; resolution:string; basis:string; placeId:string|null; recordedAt:string; inForce:boolean}[]
  discoveries:{placeId:string; placeKind:Target; recordedAt:string}[]
  exploration:{revision:number; dataCoverage:Measure; processingCoverage:Measure; searched:Measure & {squareMetres:number|null; patches:number}; discoveries:number}
  searchedGround:{id:string; whole:boolean; geometry:{type:string; coordinates:unknown}|null; actor:string; searchedAt:string; withdrawn:boolean}[]
  matches:{id:string; placeId:string|null; otherLeadId:string|null; state:string; distanceMetres:number|null}[]
  nearby:{leads:{id:string; target:Target; scope:'OBJECT'|'AREA'; resolution:string; distanceMetres:number; confidence:number|null}[]
    places:{id:string; kind:string; name:string|null; distanceMetres:number}[]}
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
export function resolutionName(lead:{state:string; resolution:string}, t:Context['t']) {
  if (lead.state === 'REMOVED') return t('Removed', 'Removida')
  if (lead.state === 'SUPERSEDED' || lead.state === 'MERGED') return t('Replaced', 'Substituída')
  return ({OPEN:t('Open', 'Aberta'), CONFIRMED:t('Confirmed', 'Confirmada'), ALREADY_KNOWN:t('Already known', 'Já conhecida'),
    COMPLETED:t('Completed', 'Concluída'), BUSTED:t('Busted', 'Sem interesse')} as Record<string, string>)[lead.resolution] ?? lead.resolution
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
export const leadPath = (id:string) => '/v1/rockdev/leads/' + segment(id)
/** The record a detector or an import keeps for one piece of evidence. */
export const candidatePath = (id:string) => '/v6/rockdev/detector/candidates/' + segment(id) + '?detailContract=13'
/** One part of the dossier, named so that it can be found. */
const Part = ({name, ...group}: {name:string; title?:ReactNode; description?:ReactNode; children:ReactNode}) => <div data-dossier={name}><Group {...group}/></div>
const targetName = (target:Target, t:Context['t']) => target === 'CLIFF' ? t('Cliff', 'Falésia') : t('Boulder', 'Bloco')

function quantity(value:Quantity, unit:(n:number) => string, t:Context['t']) {
  if (value.status === 'UNKNOWN' || value.value === null) return t('Unknown', 'Desconhecido')
  return unit(value.value) + ' · ' + (value.status === 'MEASURED' ? t('measured', 'medido') : t('estimated', 'estimado'))
}
const Reasons = ({codes, t}: {codes:string[]; t:Context['t']}) => codes.length ? <ul className="rd-reasons">{codes.map(code => <li key={code}>{reason(code, t)}</li>)}</ul> : null

interface Candidate {score:number; status:string; reviewFlags:string[]; sourceSummaries?:{label:string}[]}
function EvidenceRows({ctx, evidence}: {ctx:Context; evidence:Evidence[]}) {
  const {t, lang} = ctx
  return <>{evidence.map(item => {
    const label = typeof item.summary.label === 'string' ? item.summary.label : null
    const facts = [evidenceKindName(item.kind, t), item.detector, new Date(item.recordedAt).toLocaleDateString(lang), currencyName(item.currency, t)].filter(Boolean).join(' · ')
    return <div key={item.id} data-evidence={item.role} data-currency={item.currency}>
      <Row icon={<Radar/>} title={sourceName(item.source, t) + (label ? ' · ' + label : '')} subtitle={facts}
        end={<output>{item.score === null ? t('No score', 'Sem pontuação') : Math.round(item.score * 100) + ' %'}</output>}/>
      {item.legacyCandidateId && <details className="rd-pad"><summary>{t('The source’s own record', 'O registo da própria fonte')}</summary>
        <Read<Candidate> ctx={ctx} path={candidatePath(item.legacyCandidateId)}>{record => <>
          <Row title={t('Detection score', 'Pontuação de deteção')} end={record.score.toLocaleString(lang, {style:'percent'})}/>
          {record.sourceSummaries?.map(source => <Row key={source.label} title={source.label}/>)}
          {record.reviewFlags.map(flag => <Row key={flag} title={kindName(flag, t)}/>)}
        </>}</Read>
      </details>}
    </div>
  })}</>
}

/** Keeping a lead in Library, with the evidence the person is allowed to read, for when there is no connection. */
function Keep({ctx, dossier}: {ctx:Context; dossier:LeadDossier}) {
  const {t, lang, library} = ctx
  const {lead} = dossier
  const [saved, set] = useState<LibraryItem|null>()
  const [busy, work] = useState(false)
  const [failed, fail] = useState(false)
  useEffect(() => { let live = true; void library?.find(lead.id).then(item => { if (live) set(item ?? null) }, () => { if (live) set(null) }); return () => { live = false } }, [library, lead.id])
  if (!library || saved === undefined) return null
  async function save() {
    work(true); fail(false)
    try {
      const reads:Record<string, unknown> = {['/development' + leadPath(lead.id)]:dossier}
      // Each source's own record is asked for with the person's own access; what they may not read is not kept.
      for (const item of dossier.evidence.filter(item => item.legacyCandidateId).slice(0, 24)) {
        const path = '/development' + candidatePath(item.legacyCandidateId!)
        try { reads[path] = await ctx.request(path) } catch { /* Not theirs to read, or gone: the dossier still names it. */ }
      }
      set(await library!.save({id:lead.id, name:leadName(lead, t), kind:'LEAD', target:lead.target, areaType:lead.scope==='AREA'?lead.areaType??'UNCLASSIFIED':null}, reads))
    } catch { fail(true) } finally { work(false) }
  }
  async function remove() {
    work(true); fail(false)
    try { await library!.remove(lead.id); set(null) } catch { fail(true) } finally { work(false) }
  }
  return <>
    {saved ? <Row icon={<BookmarkCheck/>} title={t('Saved in Library', 'Guardada na Biblioteca')}
        subtitle={(saved.offline ? t('Its evidence is kept on this device', 'Os indícios estão guardados neste dispositivo') : t('Saved on this device', 'Guardada neste dispositivo'))
          + (saved.savedAt ? ' · ' + new Date(saved.savedAt).toLocaleDateString(lang) : '')}
        end={<span className="rd-actions"><Button busy={busy} onClick={() => void save()}>{t('Update', 'Atualizar')}</Button>
          <Button disabled={busy} icon={<Undo2/>} onClick={() => void remove()}>{t('Remove', 'Remover')}</Button></span>}/>
      : <Row icon={<Bookmark/>} title={t('Save to Library', 'Guardar na Biblioteca')}
        subtitle={t('Keeps this lead and the evidence you may read on this device, for when there is no connection.', 'Guarda esta pista e os indícios que pode ler neste dispositivo, para quando não houver ligação.')}
        end={<Button busy={busy} icon={<Bookmark/>} onClick={() => void save()}>{t('Save', 'Guardar')}</Button>}/>}
    {failed && <small role="alert" className="rd-pad">{t('It could not be saved on this device. Unlock device storage and try again.', 'Não foi possível guardar neste dispositivo. Desbloqueie o armazenamento e tente de novo.')}</small>}
  </>
}

export function LeadTool({ctx, id}: {ctx:Context; id:string}) {
  const {t, lang, navigate, params} = ctx
  const key = segment(id)
  const [mode, setMode] = useState<'finding'|'confirm'|null>(null)
  const [note, say] = useState<string>()
  const [confirmed, finish] = useState<Confirmed>()
  const withdrawal = useSave(ctx)
  return <Read<LeadDossier> ctx={ctx} retain path={key && leadPath(key)}>{(dossier, reload) => {
    const {lead, exploration, assessment, nearby} = dossier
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
    const open = lead.state === 'ACTIVE' && lead.resolution === 'OPEN'
    const object = lead.scope === 'OBJECT'
    const mayContribute = can(ctx, 'location.create')
    const shape = lead.geometry && lead.geometry.type !== 'Point' ? lead.geometry as Footprint : null
    const supporting = dossier.evidence.filter(item => item.role === 'SUPPORTING'), conflicting = dossier.evidence.filter(item => item.role === 'CONFLICTING')
    const place = lead.placeId ?? confirmed?.placeId ?? null
    const offline = typeof navigator !== 'undefined' && !navigator.onLine
    const confidence = assessment ? assessment.existence.confidence : lead.confidence
    const pending = dossier.matches.filter(match => match.state === 'PENDING' && match.placeId)
    const openPlace = (placeId:string) => navigate('explore', {selected:placeId, lead:null, at:null})
    const date = (value:string) => new Date(value).toLocaleDateString(lang)
    return <>
      <header><h2><ObjectIcon kind="LEAD" context="heading" target={lead.target} areaType={lead.scope==='AREA'?lead.areaType??'UNCLASSIFIED':null} busted={lead.resolution==='BUSTED'}/> {leadName(lead, t)}</h2>
        <small data-lead-resolution={lead.resolution}>{t('Lead', 'Pista')} · {targetName(lead.target, t)} ·
          {' '}{object ? t('Single object', 'Objeto individual') : t('Area', 'Área')} · {resolutionName(lead, t)}</small></header>
      {dossier.requestedId && <AdwaitaBanner>{t('This lead continues one that was merged into it.', 'Esta pista continua outra que foi fundida nela.')}</AdwaitaBanner>}
      {params.get('reported') === 'joined' && <AdwaitaBanner>{t('A lead was already here. Your report was added to it.', 'Já havia aqui uma pista. A sua comunicação foi-lhe acrescentada.')}</AdwaitaBanner>}
      {offline && <AdwaitaBanner>{t('No connection. This is what this device has of the lead.', 'Sem ligação. Isto é o que este dispositivo tem da pista.')}</AdwaitaBanner>}
      {note && !mode && <p role="status" className="rd-pad">{note}</p>}

      {/* 9. What can be done next, first on the screen so it is in reach on a phone. */}
      {confirmed && place && <Group title={confirmed.placeCreated ? t('Climbing place created', 'Local de escalada criado') : t('Linked to the known place', 'Ligada ao local conhecido')}
        description={t('The lead’s position, the evidence you chose and where it was discovered went with it.', 'A posição da pista, os indícios que escolheu e a origem da descoberta foram com ele.')}>
        <div className="rd-rows" data-confirmed={place}>
          {lead.target === 'BOULDER' && can(ctx, 'photo.add') && <Row icon={<Camera/>} title={t('Photograph it', 'Fotografar')} open={() => navigate('photos', {selected:place, lead:null})}/>}
          {can(ctx, 'curate') && <Row icon={<Pencil/>} title={t('Edit details', 'Editar detalhes')} open={() => navigate('edit', {selected:place, lead:null})}/>}
          {mayContribute && <Row icon={<Plus/>} title={lead.target === 'CLIFF' ? t('Add a route', 'Adicionar via') : t('Add a problem', 'Adicionar problema')} open={() => navigate('add', {selected:place, lead:null})}/>}
          <Row icon={<Mountain/>} title={t('Open the place', 'Abrir o local')} open={() => openPlace(place)}/>
        </div>
      </Group>}
      {mode === 'finding' && <FindingForm ctx={ctx} lead={lead} name={leadName(lead, t)} cancel={() => setMode(null)} done={message => { setMode(null); say(message); reload(); recordsChanged() }}/>}
      {mode === 'confirm' && <ConfirmForm ctx={ctx} dossier={dossier} cancel={() => setMode(null)} done={receipt => { setMode(null); say(undefined); finish(receipt); reload(); recordsChanged() }}/>}
      {!mode && <Part name="actions">
        {open && mayContribute && <div className="rd-actions rd-pad" data-lead-actions>
          <Button variant="primary" icon={<ClipboardList/>} onClick={() => { say(undefined); setMode('finding') }}>{t('Record a finding', 'Registar o que encontrou')}</Button>
          {object && !offline && <Button icon={<Check/>} onClick={() => { say(undefined); setMode('confirm') }}>{t('Confirm…', 'Confirmar…')}</Button>}
          {object && offline && <small role="note">{t('Confirming it as a climbing place needs a connection. A finding can be recorded now.', 'Confirmá-la como local de escalada requer ligação. Pode registar já o que encontrou.')}</small>}
        </div>}
        {!confirmed && place && <Row icon={<ObjectIcon kind={lead.target}/>} title={lead.resolution === 'ALREADY_KNOWN' ? t('The place it turned out to be', 'O local que afinal era') : t('The place it became', 'O local em que se tornou')}
          open={() => openPlace(place)}/>}
        <Keep ctx={ctx} dossier={dossier}/>
      </Part>}

      {/* 1. Location, footprint and uncertainty. */}
      <Part name="location" title={t('Where', 'Onde')}>
        <Row icon={<MapPin/>} title={lat.toFixed(6) + ', ' + lon.toFixed(6)}
          subtitle={lead.uncertaintyMetres === null ? t('Position uncertainty unknown', 'Incerteza da posição desconhecida') : '± ' + Math.round(lead.uncertaintyMetres) + ' m'}
          end={<Button icon={<MapIcon/>} onClick={() => navigate('lead', {view:'map'}, true)}>{t('Show map', 'Ver mapa')}</Button>}/>
        <Row icon={<Layers/>} title={t('Footprint', 'Contorno')}
          end={<output data-footprint>{shape ? (lead.areaSquareMetres !== null ? formatArea(lead.areaSquareMetres, lang) : t('Outlined', 'Com contorno')) : t('A point only', 'Só um ponto')}</output>}/>
      </Part>

      {/* 2. Imagery and terrain. */}
      <Previews ctx={ctx} location={lead.location.coordinates} footprint={shape}/>
      <div className="rd-actions"><Button icon={<Mountain/>} data-open-terrain onClick={() => navigate('terrain', {at:lon.toFixed(7) + ',' + lat.toFixed(7),
        u:lead.uncertaintyMetres === null ? null : String(Math.round(lead.uncertaintyMetres)), selected:null})}>{t('Inspect terrain', 'Inspecionar terreno')}</Button></div>

      {/* 3. Estimated physical characteristics. */}
      <Part name="physical" title={t('What it may be like', 'Como poderá ser')}
        description={assessment ? undefined : t('It has not been assessed yet.', 'Ainda não foi avaliada.')}>
        {assessment && <>
          <Row icon={<Ruler/>} title={t('Height', 'Altura')} end={<output data-height>{quantity(assessment.dimensions.heightMetres, n => n.toLocaleString(lang, {maximumFractionDigits:1}) + ' m', t)}</output>}/>
          <Row icon={<Ruler/>} title={t('Area', 'Área')} end={<output>{quantity(assessment.dimensions.areaSquareMetres, n => formatArea(n, lang), t)}</output>}/>
          <Row icon={<Ruler/>} title={t('Steepness', 'Inclinação')} end={<output>{quantity(assessment.dimensions.slopeDegrees, n => Math.round(n) + '°', t)}</output>}/>
          <Row icon={<Mountain/>} title={t('Rock', 'Rocha')} subtitle={assessment.geology.lithologies.join(' · ') || undefined} end={<output data-rock>{suitabilityName(assessment.geology.suitability, t)}</output>}/>
          <Reasons codes={assessment.geology.explanation} t={t}/>
          <Row icon={<Compass/>} title={t('How it may climb', 'Como poderá escalar-se')} end={<output data-climbability>{percent(assessment.climbability.value, t)}</output>}/>
          <Reasons codes={assessment.climbability.explanation} t={t}/>
        </>}
      </Part>

      {/* 4. Supporting and conflicting evidence. */}
      <Part name="evidence" title={t('Evidence for it', 'Indícios a favor')}
        description={supporting.length ? undefined : t('Nothing in use supports it.', 'Nada em uso a apoia.')}>
        <EvidenceRows ctx={ctx} evidence={supporting}/>
      </Part>
      {conflicting.length > 0 && <Part name="conflicting" title={t('Evidence against it', 'Indícios contra')}><EvidenceRows ctx={ctx} evidence={conflicting}/></Part>}

      {/* 5. How the assessment came about. */}
      <Part name="assessment" title={t('How it was assessed', 'Como foi avaliada')}>
        <Row icon={<Compass/>} title={t('Confidence that it exists', 'Confiança de que existe')}
          subtitle={assessment ? t('Based on', 'Com base em') + ': ' + basisName(assessment.existence.basis, t).toLowerCase() : t('Not assessed yet', 'Ainda não avaliada')}
          end={<output data-confidence>{confidence === null ? t('Unknown', 'Desconhecida') : Math.round(confidence * 100) + ' %'}</output>}/>
        {assessment && <>
        <Reasons codes={[...assessment.existence.explanation, ...assessment.classification.explanation, ...assessment.evidence.explanation]} t={t}/>
        <Row icon={<Radar/>} title={t('How little is known', 'Quão pouco se sabe')} end={<output>{percent(assessment.evidence.uncertainty, t)}</output>}/>
        <Row icon={<Compass/>} title={t('Place in the default order', 'Lugar na ordem habitual')} subtitle={t('Climbing potential, weighed by how much is known', 'Potencial de escalada, pesado pelo que se sabe')}
          end={<output data-rank>{assessment.ranking.default === null ? t('Not ranked', 'Sem ordem') : Math.round(assessment.ranking.default * 100) + ' %'}</output>}/>
        <Reasons codes={[...assessment.ranking.explanation, ...assessment.ranking.assumed]} t={t}/>
        {assessment.unknown.length > 0 && <p className="rd-pad" data-unknown>{t('Not known', 'Não se sabe')}: {assessment.unknown.map(name => unknownName(name, t)).join(', ')}.</p>}
        </>}
      </Part>

      {/* 6. Nearby leads and climbing places. */}
      <Part name="nearby" title={t('Nearby', 'Por perto')}
        description={nearby.leads.length + nearby.places.length ? t('A nearby place is never taken to be the same thing. Only a person says so.', 'Um local próximo nunca é dado como sendo a mesma coisa. Só uma pessoa o diz.')
          : t('No other lead and no known climbing place is near.', 'Não há outra pista nem local de escalada conhecido por perto.')}>
        {nearby.places.map(item => <Row key={item.id} icon={<ObjectIcon kind={item.kind}/>} title={item.name || kindName(item.kind, t)}
          subtitle={kindName(item.kind, t) + (pending.some(match => match.placeId === item.id) ? ' · ' + t('could be the same: undecided', 'pode ser o mesmo: por decidir') : '')}
          end={distance(item.distanceMetres, lang)} open={() => openPlace(item.id)}/>)}
        {nearby.leads.map(item => <Row key={item.id} icon={<ObjectIcon kind="LEAD" target={item.target} areaType={item.scope==='AREA'?'UNCLASSIFIED':null}/>} title={leadName({label:null, target:item.target, scope:item.scope, areaType:null}, t)}
          subtitle={resolutionName({state:'ACTIVE', resolution:item.resolution}, t)} end={distance(item.distanceMetres, lang)}
          open={() => navigate('lead', {lead:item.id, reported:null})}/>)}
      </Part>

      {/* 7. Access and approach. */}
      <Part name="access" title={t('Getting there', 'Como chegar')}>
        <Row icon={<Route/>} title={t('Access', 'Acesso')} end={<output data-access>{percent(assessment?.accessibility.value ?? null, t)}</output>}/>
        <Reasons codes={assessment?.accessibility.explanation ?? ['NO_APPROACH_INFORMATION']} t={t}/>
        <Row icon={<Mountain/>} title={t('Nearest known climbing', 'Escalada conhecida mais próxima')}
          end={<output>{assessment?.novelty.nearestKnownPlaceMetres == null ? t('Unknown', 'Desconhecida') : distance(assessment.novelty.nearestKnownPlaceMetres, lang)}</output>}/>
        <Reasons codes={assessment?.novelty.explanation ?? []} t={t}/>
      </Part>

      {/* 8. What people found, and how much ground was covered. */}
      <Part name="history" title={t('What people found', 'O que se encontrou')}
        description={dossier.findings.length ? undefined : t('Nobody has recorded a visit or a check yet.', 'Ainda ninguém registou uma visita ou verificação.')}>
        {withdrawal.alert}
        {dossier.findings.map(finding => <Row key={finding.id} icon={<Footprints/>}
          title={determinationName(finding.determination, t) + (finding.withdrawn ? ' · ' + t('withdrawn', 'retirado') : '')}
          subtitle={[methodName(finding.method, t), date(finding.observedAt), finding.note].filter(Boolean).join(' · ')}
          end={!finding.withdrawn && finding.actor === 'user:' + ctx.access.user.id && mayContribute && !mode
            ? <Button icon={<Undo2/>} disabled={withdrawal.busy} onClick={() => {
              const body = {reason:'Withdrawn by its author in Explore'}
              void withdrawal.send(base + 'findings/' + segment(finding.id) + '/withdrawal', body, mutationId => ({...body, mutationId}), () => { reload(); recordsChanged() })
            }}>{t('Withdraw', 'Retirar')}</Button> : undefined}/>)}
        {dossier.discoveries.map(found => <Row key={found.placeId} icon={<ObjectIcon kind={found.placeKind}/>} title={t('Place found here', 'Local encontrado aqui')} subtitle={targetName(found.placeKind, t) + ' · ' + date(found.recordedAt)}
          open={() => openPlace(found.placeId)}/>)}
        {dossier.resolutions.filter(receipt => !receipt.inForce).map(receipt => <Row key={receipt.id} icon={<ClipboardList/>}
          title={resolutionName({state:'ACTIVE', resolution:receipt.resolution}, t)} subtitle={t('Earlier decision', 'Decisão anterior') + ' · ' + date(receipt.recordedAt)}/>)}
      </Part>
      <ExplorationPanel key={lead.id} ctx={ctx} subject={exploredLead(dossier)} steps={steps} noun={{english:'lead', portuguese:'pista'}} hold={!!mode}>
        <Row icon={<Database/>} title={t('Data coverage', 'Cobertura de dados')} end={<output data-coverage="data">{measureText(exploration.dataCoverage, t)}</output>}/>
        <Row icon={<Radar/>} title={t('Detector coverage', 'Cobertura dos detetores')} end={<output data-coverage="processing">{measureText(exploration.processingCoverage, t)}</output>}/>
      </ExplorationPanel>
    </>
  }}</Read>
}
