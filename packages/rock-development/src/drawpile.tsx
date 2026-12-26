import {useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type Ref} from 'react'
import {createPortal} from 'react-dom'
import {AdwaitaBanner, Button} from '@topomare/ui'
import {X} from 'lucide-react'
import type {Context} from '@rock/contract'
import {json, root} from './common.js'
import {BRIDGE_CONTRACT, drawpileOrigin, loadWorkflowEntry, parseLaunch, trustedFrameEvent, validateScopedLaunch,
  type Launch, type LineColor} from './drawpile-bridge.js'
import {segment} from './records.js'

export interface DrawpileHandle {
  open(problemId:string, photoId:string): Promise<void>
  /** Closes the open drawing, waits until it is verified, then opens the next problem. A failed verification keeps the next one closed. */
  switchTo(problemId:string, photoId:string): Promise<void>
  close(): void
}
export interface DrawpileTarget {problemId:string; photoId:string; closing:boolean; ready:boolean; numbers:Readonly<Record<string,number>>}
interface Target {problemId:string; photoId:string; abort:AbortController; launch?:Launch; closing?:boolean}
type Phase = 'opening' | 'preparing' | 'syncing' | 'drawing' | 'disconnecting'
type Command = {type:'OPEN'; editorUrl:string} | {type:'DISCONNECT'} | {type:'PRESENTATION'; presentation:unknown}
  | {type:'COLOR_RESULT'; mutationId:string; saved:boolean; presentation?:unknown}

/** Embedded drawing needs this installation's editor origin and a cross-origin isolated page; otherwise the editor opens in its own tab. */
export function embeddedDrawing() {
  return typeof window !== 'undefined' && window.crossOriginIsolated === true && drawpileOrigin(window.location) !== null
}

/**
 * The photo canvas: Drawpile embedded over the selected photograph, through the authenticated workflow bridge.
 * One preloaded editor frame serves every problem of the session. A drawing is closed and verified by the service
 * before another opens or the canvas is left; nothing here trusts the frame beyond the bridge's exact messages.
 */
export function DrawpileCanvas({ctx, title, photo, sidebar, onChanged, onTarget, ref}: {
  ctx:Context; title:string; photo:(photoId:string) => ReactNode; sidebar?:ReactNode
  onChanged:() => void; onTarget?:(target:DrawpileTarget|undefined) => void; ref:Ref<DrawpileHandle>
}) {
  const {t, lang, request} = ctx
  const origin = drawpileOrigin(window.location)
  const frame = useRef<HTMLIFrameElement>(null)
  const [workflowId, setWorkflowId] = useState(() => crypto.randomUUID())
  const currentWorkflow = useRef(workflowId); currentWorkflow.current = workflowId
  const [entry, setEntry] = useState<string>()
  const [initialError, setInitialError] = useState<string>()
  const [retry, setRetry] = useState(0)
  const ready = useRef(false), broken = useRef(false)
  const target = useRef<Target|undefined>(undefined)
  const [visible, setVisible] = useState<Target>()
  const [numbers, setNumbers] = useState<Readonly<Record<string,number>>>({})
  const [canvasReady, setCanvasReady] = useState(false)
  const [error, setError] = useState<string>()
  const [phase, setPhase] = useState<Phase>('opening')
  const waiters = useRef<{resolve:() => void; reject:(error:Error) => void}[]>([])
  const closedWaiters = useRef<{resolve:() => void; reject:(error:Error) => void}[]>([])
  const wakeLayer = useRef<(() => void)|undefined>(undefined)
  const changed = useRef(onChanged); changed.current = onChanged
  const listener = useRef(onTarget); listener.current = onTarget
  const pendingText = t('The drawing is still being verified.', 'O desenho ainda está a ser verificado.')
  const settleClosed = (failure?:Error) => { for (const waiter of closedWaiters.current.splice(0)) failure ? waiter.reject(failure) : waiter.resolve() }
  useEffect(() => setNumbers({}), [visible?.launch?.launchId])
  useEffect(() => {
    listener.current?.(visible ? {problemId:visible.problemId, photoId:visible.photoId, closing:visible.closing === true, ready:canvasReady, numbers} : undefined)
  }, [visible, canvasReady, numbers])

  const send = useCallback((launch:Pick<Launch,'launchId'|'problemId'>, command:Command) => {
    if (!origin) return
    frame.current?.contentWindow?.postMessage({...command, schemaVersion:1, contract:BRIDGE_CONTRACT, workflowId:currentWorkflow.current,
      launchId:launch.launchId, problemId:launch.problemId}, origin)
  }, [origin])
  const finish = useCallback((problemId:string, launchId:string) =>
    request(root + '/v6/rockdev/topo-problems/' + segment(problemId) + '/editor-done', json({launchId})), [request])
  const presentation = useCallback((launch:Launch) =>
    request<{launchId?:string}>(root + '/v7/rockdev/editor-launches/' + segment(launch.launchId) + '/presentation', {cache:'no-store'}).then(value => {
      if (!value || typeof value !== 'object' || value.launchId !== launch.launchId) throw Error('Problem colours are unavailable')
      return value
    }), [request])

  // A colour chosen in the editor is saved to the problem through its field lease, then confirmed back to the frame.
  const colourSaving = useRef(false)
  const saveColour = useCallback(async (current:Target, mutationId:string, colour:LineColor) => {
    if (!current.launch || colourSaving.current) return
    colourSaving.current = true
    const launch = current.launch
    const field = root + '/v11/rockdev/collaboration/PROBLEM/' + segment(current.problemId) + '/LINE_COLOR'
    let leaseId:string|undefined
    try {
      leaseId = (await request<{leaseId:string}>(field + '/lease', json({}))).leaseId
      const baseline = await request<{value:unknown; fieldRevision:number}>(field, {cache:'no-store'})
      if (baseline.value !== colour) await request(field, json({mutationId, leaseId, expectedFieldRevision:baseline.fieldRevision, value:colour}, 'PATCH'))
      if (target.current === current && !current.closing)
        send(launch, {type:'COLOR_RESULT', mutationId, saved:true, presentation:await presentation(launch)})
      changed.current()
    } catch {
      if (target.current === current && !current.closing) send(launch, {type:'COLOR_RESULT', mutationId, saved:false})
    } finally {
      if (leaseId) await request(field + '/lease/' + segment(leaseId), {method:'DELETE'}).catch(() => undefined)
      colourSaving.current = false
    }
  }, [presentation, request, send])

  // Other people's colours and numbers reach the open canvas while it is drawn on.
  useEffect(() => {
    if (!canvasReady) return
    let disposed = false, inFlight = false
    const refresh = async () => {
      const current = target.current
      if (!current?.launch || current.closing || colourSaving.current || inFlight) return
      inFlight = true
      try {
        const data = await presentation(current.launch)
        if (!disposed && target.current === current && !current.closing && !colourSaving.current) send(current.launch, {type:'PRESENTATION', presentation:data})
      } catch { /* The verified presentation stays through a refresh failure. */ }
      finally { inFlight = false }
    }
    const timer = window.setInterval(() => void refresh(), 5000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [canvasReady, presentation, send])

  const reset = () => { ready.current = false; broken.current = false; setEntry(undefined); setInitialError(undefined); setWorkflowId(crypto.randomUUID()); setRetry(n => n + 1) }
  // Preload the editor application once, from its verified manifest.
  useEffect(() => {
    const abort = new AbortController()
    ready.current = false
    const fail = (message:string) => { setInitialError(message); for (const waiter of waiters.current.splice(0)) waiter.reject(Error(message)) }
    if (!origin || !window.crossOriginIsolated) { fail(t('The topo editor cannot open inside this page.', 'O editor de croquis não pode abrir nesta página.')); return }
    void loadWorkflowEntry(origin, abort.signal).then(url => { if (!abort.signal.aborted) setEntry(url) },
      () => { if (!abort.signal.aborted) fail(t('The topo editor is unavailable.', 'O editor de croquis está indisponível.')) })
    return () => abort.abort()
  }, [workflowId, retry, origin])

  const close = useCallback(() => {
    const current = target.current
    if (!current) return
    current.abort.abort(); wakeLayer.current?.()
    for (const waiter of waiters.current.splice(0)) waiter.reject(Error('cancelled'))
    if (current.launch && broken.current) {
      const launch = current.launch
      target.current = undefined; setVisible(undefined); setCanvasReady(false); reset()
      void finish(current.problemId, launch.launchId).then(() => { changed.current(); settleClosed() },
        () => { setError(pendingText); changed.current(); settleClosed(Error(pendingText)) })
    } else if (current.launch) {
      current.closing = true; setVisible({...current}); setPhase('disconnecting'); setCanvasReady(false)
      send(current.launch, {type:'DISCONNECT'})
    } else { target.current = undefined; setVisible(undefined); setError(undefined); if (initialError) reset(); settleClosed() }
  }, [finish, initialError, pendingText, send])

  useEffect(() => {
    if (!origin) return
    const receive = (event:MessageEvent) => {
      const current = target.current
      const message = trustedFrameEvent(event, frame.current?.contentWindow, origin, currentWorkflow.current, current?.launch)
      if (!message) return
      if (message.type === 'INITIALIZED') { ready.current = true; setInitialError(undefined); for (const waiter of waiters.current.splice(0)) waiter.resolve(); return }
      if (message.type === 'ERROR' || message.type === 'FATAL_ERROR') {
        if (message.type === 'FATAL_ERROR') {
          broken.current = true; ready.current = false; setInitialError(message.message)
          for (const waiter of waiters.current.splice(0)) waiter.reject(Error(message.message))
        }
        if (message.launchId) { setError(message.message); setCanvasReady(false) }
        else { setInitialError(message.message); for (const waiter of waiters.current.splice(0)) waiter.reject(Error(message.message)) }
        return
      }
      if (!current?.launch) return
      if (message.type === 'ROUTE_NUMBERS') {
        const next = Object.fromEntries(message.routes.map(route => [route.problemId, route.number]))
        setNumbers(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
      } else if (message.type === 'COLOR_REQUEST') void saveColour(current, message.mutationId, message.color)
      else if (message.type === 'CANVAS_READY') { if (!current.closing) { setCanvasReady(true); setPhase('drawing') } }
      else if (message.type === 'REQUEST_CLOSE') close()
      else if (message.type === 'DISCONNECTED') {
        const launch = current.launch
        target.current = undefined; setVisible(undefined); setCanvasReady(false)
        // The service verifies that the drawing was stored before the session counts as finished.
        void finish(current.problemId, launch.launchId).then(() => { changed.current(); settleClosed() },
          () => { setError(pendingText); changed.current(); settleClosed(Error(pendingText)) })
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [close, finish, origin, pendingText, saveColour])

  const openRef = useRef<DrawpileHandle['open']>(async () => undefined)
  openRef.current = async (problemId, photoId) => {
    if (target.current) throw Error('Finish the current drawing first.')
    const current:Target = {problemId, photoId, abort:new AbortController()}
    target.current = current; setVisible(current); setCanvasReady(false); setError(undefined); setPhase('opening')
    const signal = current.abort.signal, mutationId = crypto.randomUUID()
    try {
      if (initialError) throw Error(initialError)
      if (!ready.current) await new Promise<void>((resolve, reject) => waiters.current.push({resolve, reject}))
      for (;;) {
        if (signal.aborted || target.current !== current) return
        try {
          // A response already under way is allowed to finish, so the lease it issued can be returned by the same person.
          const launch = validateScopedLaunch(parseLaunch(await request(root + '/v6/rockdev/topo-problems/' + segment(problemId) + '/editor-launches', json({mutationId}))), origin!)
          if (signal.aborted || target.current !== current) { void finish(problemId, launch.launchId).catch(() => undefined); return }
          current.launch = launch; setVisible({...current}); setPhase('syncing')
          send(launch, {type:'OPEN', editorUrl:launch.editorUrl})
          return
        } catch (caught) {
          if (signal.aborted) return
          if ((caught as {code?:string}).code !== 'drawing_unavailable') throw caught
          // The problem's layer is still being prepared: wait and ask again with the same mutation.
          setPhase('preparing')
          await new Promise<void>(resolve => {
            const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); if (wakeLayer.current === done) wakeLayer.current = undefined; resolve() }
            const timer = setTimeout(done, 2000); wakeLayer.current = done; signal.addEventListener('abort', done, {once:true})
          })
        }
      }
    } catch (caught) {
      if (signal.aborted) return
      const failure = caught as {status?:number; message?:string}
      setError(failure.status === 403 || failure.status === 401 ? t('You don’t have access to this action.', 'Não tem acesso a esta ação.')
        : failure.status === 409 ? t('Someone else is drawing this problem.', 'Outra pessoa está a desenhar este problema.')
        : failure.status ? t('The topo editor could not be opened.', 'Não foi possível abrir o editor de croquis.')
        : failure.message || t('The topo editor could not be opened.', 'Não foi possível abrir o editor de croquis.'))
    }
  }
  useImperativeHandle(ref, () => ({
    close,
    open:(problemId, photoId) => openRef.current(problemId, photoId),
    switchTo:async (problemId, photoId) => {
      if (target.current) {
        if (target.current.problemId === problemId) return
        const closed = new Promise<void>((resolve, reject) => closedWaiters.current.push({resolve, reject}))
        close()
        await closed
      }
      await openRef.current(problemId, photoId)
    }
  }), [close])

  // Leaving the page with a drawing open still returns its lease.
  useEffect(() => () => {
    const current = target.current
    current?.abort.abort(); wakeLayer.current?.()
    for (const waiter of waiters.current.splice(0)) waiter.reject(Error('closed'))
    if (current?.launch) { send(current.launch, {type:'DISCONNECT'}); void finish(current.problemId, current.launch.launchId).catch(() => undefined) }
    target.current = undefined; ready.current = false
  }, [finish, send])

  const phases:Record<Phase,string> = {
    opening:t('Opening problem…', 'A abrir o problema…'), preparing:t('Preparing the problem layer…', 'A preparar a camada do problema…'),
    syncing:t('Syncing drawing…', 'A sincronizar o desenho…'), drawing:t('Drawing', 'A desenhar'),
    disconnecting:t('Saving and verifying the drawing…', 'A guardar e verificar o desenho…')
  }
  // The frame stays mounted while the tool is open, so the editor application loads once; the canvas shows only for a target.
  return <>
    {error && !visible && <AdwaitaBanner>{error}</AdwaitaBanner>}
    {createPortal(<div className="rd-canvas" role="dialog" aria-modal="true" aria-label={t('Topo editor', 'Editor de croquis')} hidden={!visible}
      data-ready={canvasReady} data-phase={phase}>
      <header>
        <strong>{title}</strong>
        <span role="status" aria-live="polite">{visible ? phases[phase] : ''}</span>
        <Button flat icon={<X/>} disabled={!!visible?.closing} aria-label={t('Finish drawing', 'Concluir desenho')} onClick={close}>{t('Done', 'Concluir')}</Button>
      </header>
      <div className="rd-canvas-body">
        <div className="rd-canvas-surface" aria-busy={!canvasReady}>
          {entry && origin && <iframe key={workflowId} ref={frame} title={t('Problem drawing canvas', 'Tela de desenho do problema')} allow="cross-origin-isolated"
            src={entry + '?workflow=' + encodeURIComponent(workflowId) + '&locale=' + (lang.startsWith('pt') ? 'pt_PT' : 'en_US')} referrerPolicy="strict-origin"/>}
          {!canvasReady && visible && <div className="rd-canvas-loading">
            {photo(visible.photoId)}
            {error || initialError ? <AdwaitaBanner>{error ?? initialError}</AdwaitaBanner> : <p role="status">{phases[phase]}</p>}
            {(error || initialError) && !visible.closing && <Button onClick={close}>{t('Close', 'Fechar')}</Button>}
            {visible.closing && <Button onClick={() => {
              // The frame did not confirm the disconnect: close it and let the service verify what was stored.
              const current = target.current
              if (!current?.launch) return
              const launch = current.launch
              target.current = undefined; setVisible(undefined); setCanvasReady(false); reset()
              void finish(current.problemId, launch.launchId).then(() => { changed.current(); settleClosed() },
                () => { setError(pendingText); changed.current(); settleClosed(Error(pendingText)) })
            }}>{t('Close editor and verify drawing', 'Fechar o editor e verificar o desenho')}</Button>}
          </div>}
        </div>
        {sidebar && <aside aria-label={t('Problems on this photo', 'Problemas nesta fotografia')}>{sidebar}</aside>}
      </div>
    </div>, document.body)}
  </>
}
