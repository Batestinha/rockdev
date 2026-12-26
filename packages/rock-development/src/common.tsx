import {ObjectIcon} from '@topomare/rockexplorer/ObjectIcon'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {AdwaitaBanner, AdwaitaStatusPage, AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {ChevronRight, CircleAlert, Search} from 'lucide-react'
import type {Context} from '@rock/contract'
import {browsePath} from './records.js'

export const root = '/development'
export const json = (body: object, method = 'POST'): RequestInit => ({
  method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
})
export function can(ctx: Context, action: string) {
  return ctx.access.actions.includes('rockdev.' + action)
}

/** What the service said about a refused request: its status, its stable code and, for a conflict, its explanation. */
export interface Failure {status:number|null; code?:string|undefined; detail?:string|undefined}
export function failureOf(error: unknown): Failure {
  const value = error && typeof error === 'object' ? error as Record<string,unknown> : {}
  return {status:typeof value.status === 'number' ? value.status : null,
    code:typeof value.code === 'string' ? value.code : undefined, detail:typeof value.detail === 'string' ? value.detail : undefined}
}

function message(error: unknown, t: Context['t']) {
  const code = error && typeof error === 'object' && 'status' in error ? error.status : null
  if (code === 403 || code === 401) return t('You don’t have access to this action.', 'Não tem acesso a esta ação.')
  if (code === 409 || code === 412) return t('The record changed. Review the current version before saving.', 'O registo mudou. Reveja a versão atual antes de guardar.')
  if (code === 400 || code === 422) return t('Check the values and try again.', 'Verifique os valores e tente novamente.')
  if (code === 404) return t('Record unavailable.', 'Registo indisponível.')
  return t('The service did not confirm the request.', 'O serviço não confirmou o pedido.')
}

interface ReadProps<T> {
  ctx: Context
  path: string | null
  /** Keep showing what was read while it is read again, so a reload never unmounts what is open inside (a photo canvas). */
  retain?: boolean
  children: (value: T, reload: () => void) => ReactNode
}

function Load<T>({ctx,path,retain,children}: ReadProps<T>) {
  const {request,t,development} = ctx
  const [data,set] = useState<{value?: T; error?: string}>({})
  const [attempt, retry] = useState(0)
  const read = useRef(-1)
  function reload() { if (!retain) set({}); retry(n => n + 1) }
  useEffect(() => {
    if (!development || !path || read.current === attempt) return
    const controller = new AbortController()
    const {signal} = controller
    void request<T>(root + path, {signal,cache:'no-store'}).then(
      value => {if (!signal.aborted) { read.current = attempt; set({value}) }},
      // A failed re-read keeps the retained value; the next reload tries again.
      e => {if (!signal.aborted) set(previous => retain && previous.value !== undefined ? previous : {error:message(e,t)})}
    )
    return () => controller.abort()
  }, [path, request, development, attempt])
  if (!path) return <AdwaitaStatusPage title={t('Invalid record link','Ligação inválida')}/>
  if (data.error) return <AdwaitaStatusPage icon={<CircleAlert/>} title={data.error}
    action={<Button onClick={reload}>{t('Try again','Tentar novamente')}</Button>}/>
  return data.value === undefined ? <p role="status">{t('Loading…','A carregar…')}</p> : children(data.value,reload)
}
export function Read<T>(props: ReadProps<T>) { return <Load<T> key={props.path} {...props}/> }

/** The request never reached the service, or its answer was lost: no status, only a transport failure. */
export function lostConnection(error: unknown) {
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError')
}
export const savedOnDevice = (t: Context['t']) => t('Saved on this device. It will be sent when you are back online.',
  'Guardado neste dispositivo. Será enviado quando voltar a ter ligação.')

/**
 * What to do when a save cannot reach the service: keep it on this device, to be sent by itself. Only for writes the
 * service deduplicates by their mutation identifier.
 */
export interface Keep {
  /** What the person did, for Activity: "Edit details". */
  title: string
  target?: {id:string; name?:string} | undefined
  /** Where the record's current revisions can be read, to reapply a refused change on purpose. */
  refresh?: {path:string; revisions:Record<string,string>}
  /** The change is saved on this device instead of sent. */
  kept?: () => void
  /** Keep the work in another form (a batch with its photographs) instead of replaying this request. */
  instead?: () => Promise<void>
}

// Reuse the same idempotency key and bytes for a retry of an unconfirmed submission.
export function useSave(ctx: Context) {
  const [busy, setBusy] = useState(false)
  const [error,setError] = useState<string>()
  const [failure,setFailure] = useState<Failure>()
  const [kept,setKept] = useState(false)
  const attempt = useRef<{key:string; init:RequestInit} | undefined>(undefined)
  const running = useRef(false)
  async function send<T>(path:string, values:object, make:(id:string) => object, done:(result:T) => void, method='POST', keep?:Keep) {
    if (running.current || !ctx.development) return
    running.current = true
    setBusy(true)
    setError(undefined)
    setFailure(undefined)
    setKept(false)
    try {
      const key = JSON.stringify([path,method,values])
      if (attempt.current?.key !== key) attempt.current = {key,init:json(make(crypto.randomUUID()),method)}
      const response = await ctx.request<T>(root + path, attempt.current.init)
      attempt.current = undefined
      done(response)
    } catch (e) {
      // The same mutation is kept and sent later, so an answer that was only lost is never applied twice.
      if (keep?.instead && ctx.contribute && lostConnection(e)) {
        attempt.current = undefined
        running.current = false; setBusy(false)
        return keep.instead()
      }
      if (keep && ctx.contribute && lostConnection(e) && attempt.current) try {
        const body = JSON.parse(attempt.current.init.body as string) as Record<string,unknown>
        const id = body.mutationId ?? body.requestId
        if (typeof id !== 'string') throw Error('No mutation identifier')
        await ctx.contribute({id, kind:'REQUEST', title:keep.title, ...(keep.target ? {target:keep.target} : {}),
          request:{method, path:root + path, body}, ...(keep.refresh ? {refresh:keep.refresh} : {})})
        attempt.current = undefined
        setKept(true)
        keep.kept?.()
        return
      } catch { /* It could not be stored either: report the original failure. */ }
      setError(message(e,ctx.t)); setFailure(failureOf(e))
    }
    finally {running.current = false; setBusy(false)}
  }
  return {busy,send,failure,kept,alert:error ? <AdwaitaBanner>{error}</AdwaitaBanner> : kept && <AdwaitaBanner>{savedOnDevice(ctx.t)}</AdwaitaBanner>}
}

export function Row({title, subtitle, icon, open, end}: {
  title:ReactNode; subtitle?:ReactNode; icon?:ReactNode; open?:() => void; end?:ReactNode
}) {
  const content = <>{icon}<span><strong>{title}</strong>{subtitle && <small>{subtitle}</small>}</span>{end}</>
  return open ? <button className="rd-row" type="button" onClick={open}>{content}<ChevronRight size={16}/></button>
    : <div className="rd-row">{content}</div>
}

export function Query({ctx, text, search}: {ctx:Context; text:string; search:(q:string) => void}) {
  const [q,setQ] = useState(text)
  const name = ctx.t('Search','Pesquisar')
  return <form className="rd-query" role="search" onSubmit={e => {e.preventDefault(); search(q.trim())}}>
    <Input type="search" aria-label={name} placeholder={name} value={q} maxLength={240} onChange={e => setQ(e.target.value)}/>
    <Button type="submit" icon={<Search/>} aria-label={name}/>
  </form>
}

export interface Node {
  nodeId:string; candidateId:string | null; kind:string; placeId:string | null; problemId:string | null
  name:string; path:{name:string}[]; grade:string | null; stage:string
}
interface Collection {nodes:Node[]; nextCursor:string | null}
export function Browse({ctx, title, pick, candidates=false, kinds=[]}: {
  ctx:Context; title:string; pick:(node:Node) => void; candidates?:boolean; kinds?:string[]
}) {
  const [q,search] = useState('')
  const [pages,setPages] = useState<string[]>([])
  const cursor = pages.at(-1)
  const {t} = ctx
  const query = new URLSearchParams({mode:'FLAT', records:candidates ? 'CANDIDATES' : 'PLACES', q,
    limit:'30', sort:'LAST_EDIT_DESC', ...(kinds.length === 1 ? {kind:kinds[0]!} : {}), ...(cursor ? {cursor} : {})})
  return <div className="rd-stack">
    <Query ctx={ctx} text={q} search={text => {search(text);setPages([])}}/>
    <Read<Collection> ctx={ctx} path={browsePath + '?' + query}>
      {({nodes,nextCursor}) => {
        const rows = nodes.filter(node => !['PHOTO','BRANCH'].includes(node.kind) && (!kinds.length || kinds.includes(node.kind)))
        return <>
          <Group title={title}>{rows.map(node => <Row icon={<ObjectIcon kind={node.kind}/>} key={node.nodeId} title={node.name || kindName(node.kind,t)}
            subtitle={[kindName(node.kind,t), ...node.path.slice(0,-1).map(p=>p.name)].join(' · ')}
            end={node.grade} open={() => pick(node)}/>)}
            {!rows.length && <div className="rd-pad">{t('No matches on this page','Sem resultados nesta página')}</div>}
          </Group>
          <div className="rd-actions">
            {!!cursor && <Button onClick={() => setPages(p => p.slice(0,-1))}>{t('Previous','Anterior')}</Button>}
            {nextCursor && <Button onClick={() => setPages(p => [...p,nextCursor])}>{t('Next','Seguinte')}</Button>}
          </div>
        </>
      }}
    </Read>
  </div>
}

const labels:Record<string,[string,string]> = {
  BOULDER:['Boulder','Bloco'], PROBLEM:['Problem','Problema'], CLIFF:['Cliff','Falésia'],
  SECTOR:['Sector','Setor'], AREA:['Area','Zona'], REGION:['Region','Região'], ROUTE:['Route','Via'],
  PITCH:['Pitch','Largo'], SEARCH_AREA:['Search area','Área de pesquisa'], CLIMBING_FACILITY:['Gym','Ginásio'],
  CANDIDATE:['Lead','Pista'], NEEDS_ATTENTION:['Needs attention','Requer atenção'],
  RUNNING:['In progress','Em curso'], RECENT:['Recent','Recente'], READY:['Ready','Pronto'],
  PUBLISHED:['Published','Publicado'], APPROVED:['Approved','Aprovado'], PUBLISHING:['Publishing','A publicar'],
  UNCERTAIN:['Uncertain','Incerto'], CHANGES_REQUESTED:['Changes requested','Alterações pedidas'],
  NEEDS_EVIDENCE:['Needs evidence','Requer provas'], VERIFIED:['Verified','Verificado'],
  PENDING:['Pending','Pendente'], CHANGED:['Changed','Alterado']
}
export function kindName(kind:string,t:Context['t']) {
  const label = labels[kind]
  if (label) return t(...label)
  return kind.replaceAll('_',' ').toLowerCase()
}
