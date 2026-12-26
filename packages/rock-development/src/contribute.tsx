// Saving work on this device: the photograph picker shared by the Add and Photograph tools, and the notice shown
// when something was kept here instead of sent.
import {useRef, useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button} from '@topomare/ui'
import {Camera, CloudUpload, Plus, X} from 'lucide-react'
import type {Context, ContributionResult} from '@rock/contract'
import {Row, savedOnDevice} from './common.js'
import {declarePhoto, formats, localCaptureTime, validPhoto} from './field-photos.js'
import {photoBatch, type DeclaredPhoto} from './contribution-batches.js'

const most = 8

/** Chosen photographs, kept as files until the form is saved. */
export function usePhotos(ctx:Context, label:string) {
  const {t}=ctx
  const [files,set] = useState<File[]>([])
  const input = useRef<HTMLInputElement>(null)
  const invalid = files.some(file=>!validPhoto(file))
  const element = <div className="rd-photos">
    <label>{label}
      <input ref={input} type="file" multiple accept={formats.join(',')} style={{maxWidth:'100%'}} onChange={event=>{
        const chosen = Array.from(event.currentTarget.files ?? [])
        event.currentTarget.value = ''
        if (chosen.length) set(current=>[...current,...chosen.filter(file=>!current.some(other=>other.name===file.name && other.size===file.size && other.lastModified===file.lastModified))].slice(0,most))
      }}/>
    </label>
    {files.length>0 && <ul>{files.map((file,index)=><li key={file.name+file.size+file.lastModified}>
      <Camera size={16} aria-hidden/><span>{file.name}{!validPhoto(file) && <small role="alert"> · {t('Use a JPEG, PNG or WebP photo up to 32 MB.','Use uma fotografia JPEG, PNG ou WebP até 32 MB.')}</small>}</span>
      <Button variant="text" icon={<X size={16}/>} aria-label={t('Remove','Remover')+' '+file.name} onClick={()=>set(current=>current.filter((_,at)=>at!==index))}/>
    </li>)}</ul>}
    {files.length>=most && <small>{t('Up to 8 photographs at a time.','Até 8 fotografias de cada vez.')}</small>}
  </div>
  async function declare(): Promise<DeclaredPhoto[]> {
    const declared:DeclaredPhoto[] = []
    for (const file of files) declared.push({file, declaration:await declarePhoto(file,localCaptureTime(file.lastModified))})
    return declared
  }
  return {files, invalid, element, declare, reset:()=>set([])}
}

/** Shown after work was kept on this device instead of sent. */
export function Kept({ctx,title,again}: {ctx:Context; title:string; again?:{label:string; run:()=>void}}) {
  const {t,navigate}=ctx
  return <Group title={t('Saved on this device','Guardado neste dispositivo')}>
    <Row icon={<CloudUpload/>} title={title} subtitle={savedOnDevice(t)}/>
    <Row title={t('See saved work','Ver trabalho guardado')} subtitle={t('Activity','Atividade')} open={()=>navigate('activity',{at:null})}/>
    {again && <Row icon={<Plus/>} title={again.label} open={again.run}/>}
  </Group>
}

/** What a finished attempt means for the person, when it did not simply succeed. */
export function refusal(result:ContributionResult, t:Context['t']) {
  return result.state==='REVOKED' ? t('You don’t have access to this action. Your work is kept in Activity.','Não tem acesso a esta ação. O seu trabalho fica em Atividade.')
    : result.state==='CONFLICT' ? t('The record changed. Your work is kept in Activity.','O registo mudou. O seu trabalho fica em Atividade.')
    : t('The service did not accept this. Your work is kept in Activity.','O serviço não aceitou. O seu trabalho fica em Atividade.')
}

/**
 * Photographs for a place while there is no connection (or for a place that is itself still waiting on this device):
 * chosen here, encrypted on the device and sent when a connection returns.
 */
export function PhotographLater({ctx,place}: {ctx:Context; place:{id:string; name?:string|undefined; local?:boolean}}) {
  const {t}=ctx
  const photos = usePhotos(ctx,t('Photographs','Fotografias'))
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const [kept,setKept] = useState(0)
  if (!ctx.contribute) return null
  async function save() {
    if (busy || !photos.files.length || photos.invalid) return
    setBusy(true); setError('')
    try {
      const batch = photoBatch({title:t('Photograph','Fotografar'), place, photos:await photos.declare(), observedAt:new Date().toISOString()})
      await ctx.contribute!(batch)
      setKept(photos.files.length); photos.reset()
    } catch { setError(t('The photographs could not be saved on this device.','Não foi possível guardar as fotografias neste dispositivo.')) }
    finally { setBusy(false) }
  }
  if (kept) return <Kept ctx={ctx} title={kept===1 ? t('1 photograph','1 fotografia') : kept+' '+t('photographs','fotografias')}
    again={{label:t('Add more photographs','Adicionar mais fotografias'), run:()=>setKept(0)}}/>
  return <Group title={place.name ?? t('Photograph','Fotografar')}
    description={place.local
      ? t('This place is still waiting to be sent. Photographs are encrypted on this device and sent right after it.',
        'Este local ainda aguarda envio. As fotografias são cifradas neste dispositivo e enviadas logo a seguir.')
      : t('There is no connection. Photographs are encrypted on this device and sent when you are back online.',
        'Sem ligação. As fotografias são cifradas neste dispositivo e enviadas quando voltar a ter ligação.')}>
    <form className="rd-pad" data-unsaved={photos.files.length>0} onSubmit={event=>{event.preventDefault(); void save()}}>
      <fieldset disabled={busy}>{photos.element}</fieldset>
      {error && <AdwaitaBanner>{error}</AdwaitaBanner>}
      <div className="rd-actions"><Button type="submit" variant="primary" icon={<Camera/>} busy={busy}
        disabled={!photos.files.length || photos.invalid}>{t('Save photographs','Guardar fotografias')}</Button></div>
    </form>
  </Group>
}
