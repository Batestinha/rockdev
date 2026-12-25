// Exploring ground in Explore: what was found in an area, how much of it people say they searched, and the explicit
// steps. The same panel serves a search area someone created and a lead a detector or a person proposed. Finding a
// boulder never closes an area and never counts as searched ground; only a person marking ground, completing the
// area or busting it changes those.
import {useState, type ReactNode} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {Check, CircleSlash, Footprints, Map as MapIcon, Mountain, Pencil, RotateCcw, Search, Undo2} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, Row, useSave} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {DrawingStatus, Refusal} from './geometry.js'
import {formatArea, outerRing, type Outline} from './shapes.js'

export type Footprint = {type:'Polygon'; coordinates:number[][][]} | {type:'MultiPolygon'; coordinates:number[][][][]}
export interface Patch {id:string; whole:boolean; geometry?:{type:string; coordinates:unknown}|null; actor:string; searchedAt:string|null}
export interface Searched {share:number|null; squareMetres:number|null; areaSquareMetres?:number|null}
/** What the panel needs to know about the ground, whoever keeps its record. */
export interface Explored {
  id:string; revision:number; name:string
  state:'OPEN'|'COMPLETED'|'BUSTED'|'CLOSED'
  /** Ground with an outline: it can be searched patch by patch, completed and opened again. A single object cannot. */
  area:boolean; footprint:Footprint|null
  discoveries:number; reopened:number; searched:Searched; patches:Patch[]
}
export type Decision = 'COMPLETED'|'OPEN'|'BUSTED'
export interface Call {path:string; body:object}
/** How each step is sent for one kind of record, and what to do with the answer. */
export interface Steps {
  searched(patchId:string, geometry:Outline|null, searchedAt:string|null):Call
  withdraw(patchId:string):Call
  decide(to:Decision):Call
  done(result:unknown, step:'searched'|'withdrawn'|Decision):void
  boundary?:(() => void)|undefined
}
type Step = 'searched'|'complete'|'bust'|'reopen'|null

/** How much of an area people recorded as searched. Nothing recorded is unknown, never nought. */
export function searchedText(searched:Searched, t:Context['t'], lang:string) {
  if (searched.share === null) return t('Not recorded', 'Sem registo')
  const share = Math.round(searched.share * 100) + ' %'
  if (searched.squareMetres === null) return share
  const measured = share + ' · ' + formatArea(searched.squareMetres, lang)
  return searched.areaSquareMetres == null ? measured : measured + ' ' + t('of', 'de') + ' ' + formatArea(searched.areaSquareMetres, lang)
}
const today = () => new Date().toISOString().slice(0, 10)
/** Noon of the chosen day, so the date reads the same in every time zone a contributor is likely to be in. */
const dayTime = (day:string) => /^\d{4}-\d{2}-\d{2}$/.test(day) ? day + 'T12:00:00.000Z' : null
export function recordsChanged() {
  window.dispatchEvent(new Event('rockdb:records-changed'))
  // A copy that follows its owner arrives a moment later; read once more when it has.
  window.setTimeout(() => window.dispatchEvent(new Event('rockdb:records-changed')), 4000)
}

export function ExplorationPanel({ctx, subject, steps, noun, hold, children}: {
  ctx:Context; subject:Explored; steps:Steps
  /** Another form of the same tool is open: offer no step until it is done, so one thing is edited at a time. */
  hold?:boolean
  /** What the ground is called in the confirmations: a search area or a lead. */
  noun:{english:string; portuguese:string}; children?:ReactNode
}) {
  const {t, lang, params} = ctx
  const asked = params.get('draw')
  const open = subject.state === 'OPEN'
  const mayMark = open && subject.area && can(ctx, 'location.create'), mayDecide = can(ctx, 'location.transition')
  const [step, setStep] = useState<Step>(asked === 'searched' && mayMark ? 'searched'
    : asked === 'bust' && open && mayDecide ? 'bust' : asked === 'complete' && open && subject.area && mayDecide ? 'complete' : null)
  const [round, next] = useState(0)
  const [patchId, renew] = useState(() => crypto.randomUUID())
  const [day, setDay] = useState(today)
  const [note, say] = useState<string>()
  const {send, busy, alert, failure} = useSave(ctx)
  const boundary = outerRing(subject.footprint)
  // Ground already recorded is shown under the new patch, so nobody draws the same slope twice by accident.
  const recorded = subject.patches.flatMap(patch => patch.geometry?.type === 'Polygon' ? [patch.geometry as Outline] : [])
  const {canvas, drawing} = useDrawing(step === 'searched' && boundary ? {
    id:'searched:' + subject.id + ':' + round, shape:'polygon', initial:null,
    label:t('Searched ground in', 'Terreno percorrido em') + ' ' + (subject.name || t(noun.english, noun.portuguese)),
    reference:[boundary, ...recorded], snap:[boundary.coordinates[0]!]
  } : null)
  const outline = drawing?.geometry?.type === 'Polygon' ? drawing.geometry as Outline : null
  const target = {id:subject.id, name:subject.name}
  const fresh = () => { setStep(null); renew(crypto.randomUUID()); next(n => n + 1) }
  function run({path, body}:Call, message:string, step:Parameters<Steps['done']>[1], title?:string) {
    void send<unknown>(path, body, mutationId => ({...body, mutationId}), result => { fresh(); say(message); steps.done(result, step); recordsChanged() }, 'POST',
      title ? {title, target, kept:fresh} : undefined)
  }
  const the = t(noun.english, noun.portuguese)
  const editable = !!steps.boundary && subject.state !== 'BUSTED' && subject.state !== 'CLOSED'
  const confirm = step === 'bust'
    ? t(`Bust this ${noun.english}? It records that there is nothing here worth developing. It stays busted and is hidden unless busted ones are shown.`,
      `Marcar esta ${noun.portuguese} como sem interesse? Fica registado que aqui não há nada que valha a pena desenvolver. Fica assim marcada e oculta, exceto quando as sem interesse são mostradas.`)
    : step === 'complete'
      ? t(`Complete this ${noun.english}? Its finds and history stay. It can be opened again.`, `Concluir esta ${noun.portuguese}? As descobertas e o histórico mantêm-se. Pode ser reaberta.`)
      : t(`Open this ${noun.english} again? Its finds and history stay.`, `Reabrir esta ${noun.portuguese}? As descobertas e o histórico mantêm-se.`)
  const date = (value:string|null) => value ? new Date(value).toLocaleDateString(lang) : t('Date not recorded', 'Data não registada')
  return <>
    {note && !step && <p role="status" className="rd-pad">{note}</p>}
    {alert}<Refusal failure={failure}/>
    <Group title={t('Exploration', 'Exploração')} description={subject.area ? t('A find shows there is rock here. It does not show how much ground was searched.',
      'Uma descoberta mostra que aqui há rocha. Não mostra quanto terreno foi percorrido.') : undefined}>
      {subject.area && <Row icon={<Mountain/>} title={t('Places found here', 'Locais encontrados aqui')} end={<output data-found>{subject.discoveries.toLocaleString(lang)}</output>}/>}
      {subject.area && <Row icon={<Footprints/>} title={t('Ground searched', 'Terreno percorrido')} end={<output data-searched>{searchedText(subject.searched, t, lang)}</output>}/>}
      {subject.reopened > 0 && <Row icon={<RotateCcw/>} title={t('Opened again', 'Reaberta')} end={subject.reopened.toLocaleString(lang) + ' ×'}/>}
      {children}
    </Group>

    {step === 'searched' && <Group title={t('Mark searched ground', 'Marcar terreno percorrido')}
      description={t('Draw the ground you searched on the map. Overlapping patches count once, and only ground inside the outline counts.',
        'Desenhe no mapa o terreno que percorreu. Zonas sobrepostas contam uma vez e só conta o terreno dentro do contorno.')}>
      <form className="rd-pad" data-unsaved={!!drawing?.dirty} onSubmit={e => {
        e.preventDefault()
        if (outline) run(steps.searched(patchId, outline, dayTime(day)), t('Searched ground saved', 'Terreno percorrido guardado'), 'searched', t('Mark searched ground', 'Marcar terreno percorrido'))
      }}>
        <Row icon={<MapIcon/>} title={drawing?.areaSquareMetres ? formatArea(drawing.areaSquareMetres, lang) : t('No patch drawn yet', 'Ainda sem zona desenhada')}
          subtitle={!canvas.available ? t('Open the map to draw.', 'Abra o mapa para desenhar.') : !boundary ? t('There is no outline to draw inside yet.', 'Ainda não há contorno onde desenhar.') : undefined}
          end={<Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map', 'Ver mapa')}</Button>}/>
        <label>{t('Searched on', 'Percorrido em')}<Input type="date" max={today()} value={day} onChange={e => setDay(e.target.value)}/></label>
        <DrawingStatus ctx={ctx} drawing={drawing}/>
        <div className="rd-actions">
          <Button disabled={busy} onClick={() => setStep(null)}>{t('Cancel', 'Cancelar')}</Button>
          <Button disabled={busy} icon={<Check/>} onClick={() => run(steps.searched(patchId, null, dayTime(day)),
            t('All of it is marked searched', 'Ficou tudo marcado como percorrido'), 'searched', t('Mark all of it searched', 'Marcar tudo como percorrido'))}>
            {t('I searched all of it', 'Percorri tudo')}</Button>
          <Button type="submit" variant="primary" icon={<Check/>} busy={busy} disabled={!outline || !!drawing?.issues.length}>{t('Save searched ground', 'Guardar terreno percorrido')}</Button>
        </div>
      </form>
    </Group>}

    {(step === 'complete' || step === 'bust' || step === 'reopen') && <Group>
      <div className="rd-pad" role="alertdialog" aria-label={step === 'bust' ? t('Bust', 'Sem interesse') : step === 'complete' ? t('Complete', 'Concluir') : t('Open again', 'Reabrir')}>
        <p>{confirm}</p>
        <div className="rd-actions">
          <Button disabled={busy} onClick={() => setStep(null)}>{t('Cancel', 'Cancelar')}</Button>
          {step === 'bust' ? <Button busy={busy} variant="primary" destructive icon={<CircleSlash/>}
              onClick={() => run(steps.decide('BUSTED'), t('Marked as busted', 'Marcada como sem interesse'), 'BUSTED')}>{t('Bust', 'Sem interesse')}</Button>
            : step === 'complete' ? <Button busy={busy} variant="primary" icon={<Check/>}
                onClick={() => run(steps.decide('COMPLETED'), t('Completed', 'Concluída'), 'COMPLETED')}>{t('Complete', 'Concluir')}</Button>
              : <Button busy={busy} variant="primary" icon={<RotateCcw/>}
                onClick={() => run(steps.decide('OPEN'), t('Open again', 'Aberta de novo'), 'OPEN')}>{t('Open again', 'Reabrir')}</Button>}
        </div>
      </div>
    </Group>}

    {!step && !hold && (mayMark || editable || mayDecide && (open || subject.state === 'COMPLETED')) && <div className="rd-actions rd-pad" data-exploration-steps aria-label={the}>
      {mayMark && <Button variant="primary" icon={<Search/>} onClick={() => { say(undefined); setStep('searched') }}>{t('Mark searched ground', 'Marcar terreno percorrido')}</Button>}
      {editable && <Button icon={<Pencil/>} onClick={steps.boundary}>{t('Edit boundary', 'Editar limite')}</Button>}
      {open && subject.area && mayDecide && <Button icon={<Check/>} onClick={() => setStep('complete')}>{t('Complete', 'Concluir')}</Button>}
      {open && mayDecide && <Button icon={<CircleSlash/>} onClick={() => setStep('bust')}>{t('Bust', 'Sem interesse')}</Button>}
      {subject.state === 'COMPLETED' && mayDecide && <Button icon={<RotateCcw/>} onClick={() => setStep('reopen')}>{t('Open again', 'Reabrir')}</Button>}
    </div>}

    {subject.patches.length > 0 && <Group title={t('Searched ground', 'Terreno percorrido')}>
      {subject.patches.map(patch => <Row key={patch.id} icon={<Footprints/>}
        title={patch.whole ? t('All of it', 'Tudo') : t('Drawn patch', 'Zona desenhada')} subtitle={date(patch.searchedAt)}
        end={open && patch.actor === ctx.access.user.id && can(ctx, 'location.create') && !step
          ? <Button icon={<Undo2/>} disabled={busy} onClick={() => run(steps.withdraw(patch.id), t('Searched ground withdrawn', 'Terreno percorrido retirado'), 'withdrawn')}>{t('Withdraw', 'Retirar')}</Button> : undefined}/>)}
    </Group>}
  </>
}
