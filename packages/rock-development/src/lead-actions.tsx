import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
// What a person does with a lead: say what they found, or confirm a single object as a climbing place. A finding is
// history and closes nothing: an inconclusive visit, a place nobody could reach and a half-searched slope all stay
// open. Confirming creates the place through the owner of climbing places, or names the place the catalogue already
// has; the lead's position, the chosen evidence and where it was discovered go with it.
import {useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button, Input, TextArea} from '@topomare/ui'
import {Check, Link2, Plus} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Browse, failureOf, kindName, Row, useSave, type Node} from './common.js'
import {Refusal} from './geometry.js'
import type {LeadDossier, LeadSummary} from './lead.js'
import {determinationName, distance, evidenceKindName, methodName, sourceName} from './lead-texts.js'
import {segment} from './records.js'

const today = () => new Date().toISOString().slice(0, 10)
const dayTime = (day:string) => /^\d{4}-\d{2}-\d{2}$/.test(day) ? day + 'T12:00:00.000Z' : undefined
/** A set of choices where exactly one applies. */
export function Choice<T extends string>({label, value, options, choose, disabled}: {
  label:string; value:T; options:readonly (readonly [T, string, string?])[]; choose:(value:T) => void; disabled?:boolean
}) {
  return <div className="rd-choice" role="radiogroup" aria-label={label}>
    {options.map(([key, title, help]) => <button key={key} type="button" role="radio" aria-checked={key === value} disabled={disabled} onClick={() => choose(key)}>
      <span><strong>{title}</strong>{help && <small>{help}</small>}</span></button>)}
  </div>
}

type Determination = 'PRESENT'|'ABSENT'|'INCONCLUSIVE'|'INACCESSIBLE'|'PARTIAL'|'WRONG_TARGET'|'UNSUITABLE'|'NOTE'
type Method = 'FIELD'|'IMAGERY'|'TERRAIN'
export function FindingForm({ctx, lead, name, cancel, done}: {ctx:Context; lead:LeadSummary; name:string; cancel:() => void; done:(message:string) => void}) {
  const {t} = ctx
  const [determination, decide] = useState<Determination>('PRESENT')
  const [method, how] = useState<Method>('FIELD')
  const [day, setDay] = useState(today)
  const [note, write] = useState('')
  const {send, busy, alert, failure} = useSave(ctx)
  const other = lead.target === 'CLIFF' ? 'BOULDER' : 'CLIFF'
  const help:Record<Determination, string> = {
    PRESENT:t('The rock is there.', 'A rocha está lá.'), ABSENT:t('You looked and there is nothing.', 'Procurou e não há nada.'),
    INCONCLUSIVE:t('You could not tell. The lead stays open.', 'Não deu para perceber. A pista fica aberta.'),
    INACCESSIBLE:t('You could not get to it. The lead stays open.', 'Não conseguiu lá chegar. A pista fica aberta.'),
    PARTIAL:t('You saw only part of it. The lead stays open.', 'Viu só uma parte. A pista fica aberta.'),
    WRONG_TARGET:lead.target === 'CLIFF' ? t('It is a boulder, not a cliff.', 'É um bloco, não uma falésia.') : t('It is a cliff, not a boulder.', 'É uma falésia, não um bloco.'),
    UNSUITABLE:t('There is rock, but not for climbing.', 'Há rocha, mas não para escalar.'), NOTE:t('Something worth writing down.', 'Algo que vale a pena anotar.')
  }
  const order:Determination[] = ['PRESENT', 'ABSENT', 'INCONCLUSIVE', 'INACCESSIBLE', 'PARTIAL', 'WRONG_TARGET', 'UNSUITABLE', 'NOTE']
  const valid = determination !== 'NOTE' || !!note.trim()
  function save() {
    if (!valid) return
    const observedAt = dayTime(day)
    const body = {determination, method, note:note.trim(), ...(observedAt ? {observedAt} : {}), ...(determination === 'WRONG_TARGET' ? {correctTarget:other} : {})}
    const kept = ['INCONCLUSIVE', 'INACCESSIBLE', 'PARTIAL', 'NOTE'].includes(determination)
    const message = kept ? t('Finding saved. The lead stays open.', 'Registo guardado. A pista fica aberta.')
      : determination === 'PRESENT' ? t('Finding saved. Confirm it when you are ready to make it a climbing place.', 'Registo guardado. Confirme quando quiser torná-la um local de escalada.')
        : t('Finding saved.', 'Registo guardado.')
    void send<unknown>('/v1/rockdev/leads/' + segment(lead.id) + '/findings', body, mutationId => ({...body, mutationId}), () => done(message), 'POST',
      {title:t('Record a finding', 'Registar o que encontrou'), target:{id:lead.id, name}, kept:() => done(t('Saved on this device. It will be sent when you are back online.',
        'Guardado neste dispositivo. Será enviado quando voltar a ter ligação.'))})
  }
  return <Group title={t('What did you find?', 'O que encontrou?')}
    description={t('A finding is kept as history. It does not close the lead.', 'O que encontrou fica como histórico. Não fecha a pista.')}>
    <form className="rd-pad" data-finding-form data-unsaved={!!note} onSubmit={event => { event.preventDefault(); save() }}>
      <Choice<Determination> label={t('What you found', 'O que encontrou')} value={determination} disabled={busy} choose={decide}
        options={order.map(key => [key, determinationName(key, t), help[key]] as const)}/>
      <Choice<Method> label={t('How you looked', 'Como viu')} value={method} disabled={busy} choose={how}
        options={(['FIELD', 'IMAGERY', 'TERRAIN'] as const).map(key => [key, methodName(key, t)] as const)}/>
      <label>{t('When', 'Quando')}<Input type="date" max={today()} value={day} disabled={busy} onChange={event => setDay(event.target.value)}/></label>
      <label>{t('Note', 'Nota')}<TextArea rows={3} maxLength={4000} value={note} disabled={busy} onChange={event => write(event.target.value)}/></label>
      {alert}<Refusal failure={failure}/>
      <div className="rd-actions">
        <Button disabled={busy} onClick={cancel}>{t('Cancel', 'Cancelar')}</Button>
        <Button type="submit" variant="primary" icon={<Check/>} busy={busy} disabled={!valid}>{t('Save finding', 'Guardar registo')}</Button>
      </div>
    </form>
  </Group>
}

export interface Confirmed {placeId:string; placeCreated:boolean}
export function ConfirmForm({ctx, dossier, cancel, done}: {ctx:Context; dossier:LeadDossier; cancel:() => void; done:(receipt:Confirmed) => void}) {
  const {t, lang} = ctx
  const {lead} = dossier
  const cliff = lead.target === 'CLIFF'
  const current = dossier.evidence.filter(item => item.currency === 'CURRENT' && item.role === 'SUPPORTING')
  const [way, choose] = useState<'CREATE'|'LINK'>('CREATE')
  const [name, setName] = useState(lead.label ?? '')
  const [sector, pick] = useState<Node>()
  const [known, link] = useState<{id:string; name:string}>()
  const [chosen, setChosen] = useState<string[]>(() => current.map(item => item.id))
  const [note, write] = useState('')
  const [busy, work] = useState(false)
  const [error, fail] = useState<{lead:string; detail?:string|undefined}>()
  const [mutationId] = useState(() => crypto.randomUUID())
  const near = dossier.nearby.places.filter(place => place.kind === lead.target)
  const valid = way === 'CREATE' ? !!name.trim() && (!cliff || !!sector?.placeId) : !!known
  const offline = typeof navigator !== 'undefined' && !navigator.onLine
  async function confirm() {
    if (!valid || busy) return
    work(true); fail(undefined)
    // The same identifier goes with every attempt, so a lost answer never makes a second place.
    const body = {mutationId, expectedRevision:lead.revision, evidenceIds:chosen, note:note.trim(),
      place:way === 'CREATE' ? {mode:'CREATE', name:name.trim(), ...(cliff && sector?.placeId ? {parentId:sector.placeId} : {})} : {mode:'LINK', placeId:known!.id}}
    try {
      const receipt = await ctx.request<{placeId?:string; placeCreated?:boolean}>('/development/v1/rockdev/leads/' + segment(lead.id) + '/confirmation',
        {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)})
      if (!receipt.placeId) throw Error('No place')
      done({placeId:receipt.placeId, placeCreated:receipt.placeCreated !== false})
    } catch (failure) {
      const {status, detail} = failureOf(failure)
      // The service's own explanation goes under a translated lead, never alone.
      fail({detail:status !== null && status < 500 ? detail : undefined, lead:status === 403 || status === 401 ? t('You don’t have access to this action.', 'Não tem acesso a esta ação.')
        : status === null ? t('Confirming needs a connection. Record a finding now and confirm when you are back online.',
          'Confirmar precisa de ligação. Registe agora o que encontrou e confirme quando voltar a ter ligação.')
          : status === 409 ? t('This lead cannot be confirmed like this any more. Read it again.', 'Esta pista já não pode ser confirmada assim. Volte a lê-la.')
            : status === 400 || status === 404 ? t('Check what you chose and try again.', 'Verifique o que escolheu e tente novamente.')
              : t('The service did not confirm the request.', 'O serviço não confirmou o pedido.')})
    } finally { work(false) }
  }
  return <Group title={cliff ? t('Confirm this cliff', 'Confirmar esta falésia') : t('Confirm this boulder', 'Confirmar este bloco')}
    description={t('Confirming makes it a climbing place others can see and build on.', 'Confirmar torna-a um local de escalada que outros podem ver e desenvolver.')}>
    <form className="rd-pad" data-confirm-form data-unsaved={!!name.trim() || !!note || !!known || !!sector} onSubmit={event => { event.preventDefault(); void confirm() }}>
      <Choice<'CREATE'|'LINK'> label={t('How to confirm', 'Como confirmar')} value={way} disabled={busy} choose={choose} options={[
        ['CREATE', cliff ? t('Create a new cliff', 'Criar nova falésia') : t('Create a new boulder', 'Criar novo bloco'), t('At the lead’s position.', 'Na posição da pista.')],
        ['LINK', t('It is already in the catalogue', 'Já está no catálogo'), t('Choose the place it turned out to be.', 'Escolha o local que afinal era.')]]}/>
      {way === 'CREATE' ? <>
        <label>{t('Name', 'Nome')}<Input value={name} maxLength={240} disabled={busy} onChange={event => setName(event.target.value)}/></label>
        {cliff && (sector ? <Group><Row icon={<ObjectIcon kind="SECTOR"/>} title={sector.name} subtitle={t('Sector', 'Setor')}
            end={<Button disabled={busy} onClick={() => pick(undefined)}>{t('Change', 'Alterar')}</Button>}/></Group>
          : <Browse ctx={ctx} title={t('Choose the sector it belongs to', 'Escolher o setor a que pertence')} kinds={['SECTOR']} pick={pick}/>)}
      </> : known ? <Group><Row icon={<Link2/>} title={known.name} end={<Button disabled={busy} onClick={() => link(undefined)}>{t('Change', 'Alterar')}</Button>}/></Group> : <>
        {near.length > 0 && <Group title={t('Nearby', 'Por perto')}>{near.map(place => <Row key={place.id} icon={<ObjectIcon kind={place.kind}/>} title={place.name || kindName(place.kind, t)}
          subtitle={distance(place.distanceMetres, lang)} open={() => link({id:place.id, name:place.name || kindName(place.kind, t)})}/>)}</Group>}
        <Browse ctx={ctx} title={cliff ? t('Choose the cliff', 'Escolher a falésia') : t('Choose the boulder', 'Escolher o bloco')} kinds={[lead.target]}
          pick={node => node.placeId && link({id:node.placeId, name:node.name || kindName(node.kind, t)})}/>
      </>}
      {current.length > 0 && <fieldset data-evidence-choice>
        <legend>{t('Evidence to carry over', 'Indícios a levar')}</legend>
        {current.map(item => <label key={item.id} className="rd-check">
          <input type="checkbox" checked={chosen.includes(item.id)} disabled={busy}
            onChange={event => setChosen(list => event.target.checked ? [...list, item.id] : list.filter(id => id !== item.id))}/>
          <span>{sourceName(item.source, t)} · {evidenceKindName(item.kind, t)} · {new Date(item.recordedAt).toLocaleDateString(lang)}</span>
        </label>)}
      </fieldset>}
      <label>{t('Note', 'Nota')}<TextArea rows={2} maxLength={4000} value={note} disabled={busy} onChange={event => write(event.target.value)}/></label>
      {offline && <AdwaitaBanner>{t('Confirming needs a connection.', 'Confirmar precisa de ligação.')}</AdwaitaBanner>}
      {error && <><AdwaitaBanner>{error.lead}</AdwaitaBanner>{error.detail && <small role="note">{error.detail}</small>}</>}
      <div className="rd-actions">
        <Button disabled={busy} onClick={cancel}>{t('Cancel', 'Cancelar')}</Button>
        <Button type="submit" variant="primary" icon={way === 'CREATE' ? <Plus/> : <Link2/>} busy={busy} disabled={!valid}>
          {way === 'LINK' ? t('Link to this place', 'Ligar a este local') : cliff ? t('Create cliff', 'Criar falésia') : t('Create boulder', 'Criar bloco')}</Button>
      </div>
    </form>
  </Group>
}
