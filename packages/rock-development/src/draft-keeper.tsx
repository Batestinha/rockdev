import {useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {Button} from '@topomare/ui'
import {History, Trash2} from 'lucide-react'
import {MapCanvasContext, type CanvasGeometry, type Context} from '@rock/contract'
import {controlKeys, decodeDraft, draftKey, encodeDraft, hasContent, pendingFields, type DraftField, type ToolDraft} from './drafts.js'

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
const NOT_KEPT = new Set(['file', 'password', 'hidden', 'submit', 'button', 'reset', 'image'])
const ticked = (control: Control): control is HTMLInputElement => control instanceof HTMLInputElement && (control.type === 'checkbox' || control.type === 'radio')

function controlsOf(root: HTMLElement): Control[] {
  return [...root.querySelectorAll<Control>('input,textarea,select')].filter(control => !NOT_KEPT.has(control.type) && !control.closest('[data-draft-offer]'))
}
function keysOf(controls: Control[]) {
  return controlKeys(controls.map(control => ({tag: control.tagName.toLowerCase(), type: control.type,
    label: control.name || control.getAttribute('aria-label') || control.labels?.[0]?.textContent || control.getAttribute('placeholder') || ''})))
}
function read(root: HTMLElement): DraftField[] {
  const controls = controlsOf(root), keys = keysOf(controls)
  return controls.map((control, index) => ticked(control) ? {key: keys[index]!, checked: control.checked} : {key: keys[index]!, value: control.value})
}
/** Put entries back the way a person would: through the control, so the form hears about it. */
function write(root: HTMLElement, fields: DraftField[]) {
  const controls = controlsOf(root), keys = keysOf(controls)
  for (const field of fields) {
    const control = controls[keys.indexOf(field.key)]
    if (!control || control.disabled || (control as HTMLInputElement).readOnly) continue
    if (field.checked !== undefined) {
      if (ticked(control) && control.checked !== field.checked && (control.type === 'checkbox' || field.checked)) control.click()
    } else if (field.value !== undefined && !ticked(control)) {
      if (control instanceof HTMLSelectElement && ![...control.options].some(option => option.value === field.value)) continue
      const prototype = control instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
        : control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(control, field.value)
      control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? 'change' : 'input', {bubbles: true}))
    }
  }
}

const storage = () => { try { return window.sessionStorage } catch { return null } }
function load(key: string) {
  try {
    const draft = decodeDraft(storage()?.getItem(key), Date.now())
    return draft && hasContent(draft) ? draft : null
  } catch { return null }
}
const forget = (key: string) => { try { storage()?.removeItem(key) } catch { /* Nothing was kept. */ } }

/**
 * Wraps every development tool. While the tool's form says it has unsaved work, its entries and the shape on the map
 * canvas are kept in this tab; after a reload or a lost page the tool offers them back. Closing the tool inside the
 * application ends the draft: by then the work was saved, or the person agreed to discard it.
 */
export function DraftKeeper({ctx, identity, children}: {ctx: Context; identity: string; children: ReactNode}) {
  const {t, lang} = ctx
  const canvas = useContext(MapCanvasContext)
  const root = useRef<HTMLDivElement>(null)
  const key = draftKey(ctx.access.user.id, identity)
  const [offer, setOffer] = useState<ToolDraft | null>(() => load(key))
  const [restoring, setRestoring] = useState<ToolDraft | null>(null)
  const [restored, setRestored] = useState<null | {photographs: boolean}>(null)
  const live = useRef({canvas, mine: false, keep: (_person: boolean) => {}})
  live.current.canvas = canvas

  live.current.keep = person => {
    const element = root.current
    if (!element) return
    if (!element.querySelector('[data-unsaved=true]')) {
      // Saved, or put back to what it was: nothing of this visit is left to recover.
      if (live.current.mine) { forget(key); live.current.mine = false }
      return
    }
    // Before the person has touched anything, an offered draft stays as it is.
    if (!person && !live.current.mine) return
    const drawing = live.current.canvas.drawing
    const text = encodeDraft({version: 1, savedAt: Date.now(), fields: read(element),
      drawing: drawing?.dirty && drawing.geometry ? {id: drawing.id, geometry: drawing.geometry} : null})
    if (!text) return
    try { storage()?.setItem(key, text); live.current.mine = true; setOffer(null) } catch { /* Storage is full or closed: the tool works as before. */ }
  }

  useEffect(() => {
    const element = root.current
    if (!element) return
    let timer = 0, byPerson = false
    // The page changes right after a keystroke (the form marks itself unsaved): that must not undo "the person typed".
    const soon = (person: boolean) => {
      byPerson ||= person
      window.clearTimeout(timer)
      timer = window.setTimeout(() => { const person = byPerson; byPerson = false; live.current.keep(person) }, 400)
    }
    const typed = (event: Event) => { if (!(event.target as HTMLElement | null)?.closest?.('[data-draft-offer]')) soon(true) }
    const changed = () => soon(live.current.mine)
    const hidden = () => { if (document.visibilityState === 'hidden' && live.current.mine) { window.clearTimeout(timer); live.current.keep(true) } }
    element.addEventListener('input', typed)
    element.addEventListener('change', typed)
    document.addEventListener('visibilitychange', hidden)
    const observer = new MutationObserver(changed)
    observer.observe(element, {subtree: true, childList: true, attributes: true, attributeFilter: ['data-unsaved']})
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      element.removeEventListener('input', typed)
      element.removeEventListener('change', typed)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [key])
  // The tool closed inside the application: its work was saved, or the person agreed to discard it. A reload, a crash or
  // a tab the phone put away never comes through here, and those are what the draft is for.
  useLayoutEffect(() => () => { if (live.current.mine) { forget(key); live.current.mine = false } }, [key])

  // A shape drawn on the map counts as the person's work as much as typing does.
  const shape = canvas.drawing?.dirty ? JSON.stringify(canvas.drawing.geometry) : null
  useEffect(() => {
    if (shape === null) return
    const timer = window.setTimeout(() => live.current.keep(true), 400)
    return () => window.clearTimeout(timer)
  }, [shape])

  // Forms load and unfold as their entries arrive: put back what is there, look again, and stop after three seconds.
  useEffect(() => {
    if (!restoring) return
    let rounds = 0, drawn = !restoring.drawing
    const attempts = new Map<string, number>()
    const round = () => {
      const element = root.current
      if (!element) return
      const todo = pendingFields(restoring.fields, read(element)).filter(field => (attempts.get(field.key) ?? 0) < 2)
      for (const field of todo) attempts.set(field.key, (attempts.get(field.key) ?? 0) + 1)
      write(element, todo)
      const current = live.current.canvas
      if (!drawn && current.drawing?.id === restoring.drawing!.id) { current.replace(restoring.drawing!.geometry as CanvasGeometry); drawn = true }
      if (++rounds >= 12 || (drawn && rounds >= 3 && !todo.length)) {
        window.clearInterval(timer)
        setRestoring(null)
        setRestored({photographs: !!element.querySelector('input[type=file]')})
        live.current.keep(true)
      }
    }
    const timer = window.setInterval(round, 250)
    round()
    return () => window.clearInterval(timer)
  }, [restoring])

  const when = offer ? new Intl.DateTimeFormat(lang, {dateStyle: 'medium', timeStyle: 'short'}).format(offer.savedAt) : ''
  return <div className="rd" ref={root}>
    {offer && <div className="rd-draft" role="status" data-draft-offer>
      <span>{t('Unsaved work from ', 'Trabalho por guardar de ')}{when}{t(' was kept in this tab.', ' ficou guardado neste separador.')}</span>
      <Button variant="primary" icon={<History/>} onClick={() => { setOffer(null); setRestored(null); setRestoring(offer) }}>{t('Restore', 'Recuperar')}</Button>
      <Button icon={<Trash2/>} onClick={() => { forget(key); setOffer(null) }}>{t('Discard', 'Descartar')}</Button>
    </div>}
    {restored && <div className="rd-draft" role="status" data-draft-restored>
      <span>{t('Your entries are back. Check them, then save.', 'As suas entradas voltaram. Verifique-as e guarde.')}
        {restored.photographs && t(' Photographs have to be chosen again.', ' As fotografias têm de ser escolhidas de novo.')}</span>
      <Button onClick={() => setRestored(null)}>{t('Close', 'Fechar')}</Button>
    </div>}
    {children}
  </div>
}
