import {useEffect, useRef, useState} from 'react'
import {z} from 'zod'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {ArrowDown, ArrowLeft, ArrowUp, Camera, Pencil, RefreshCw, Trash2} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Browse, can, json, kindName, Read, root, Row, useSave} from './common.js'
import {formats, localCaptureTime, movePhoto, photoUpload, validPhoto, type Stage} from './field-photos.js'
import {link} from './records.js'
import {PhotographLater} from './contribute.js'

const uuid = z.string().uuid()
const time = z.string().datetime({offset:true})
const photo = z.object({id:uuid,capturedAt:time,canDelete:z.boolean(),uploadedByCurrentUser:z.boolean(),
  provisional:z.boolean().optional(),hasTopo:z.boolean().optional()})
const media = z.object({placeId:uuid,scopeKind:z.literal('BOULDER'),acceptsNewBoulderMedia:z.boolean(),
  boulders:z.array(z.object({id:uuid,name:z.string(),photos:z.array(photo).max(1000)})).length(1),
  capabilities:z.object({canAddPhoto:z.boolean(),canDrawTopo:z.boolean()})})
const intent = z.object({uploadId:uuid,uploadUrl:z.string().url(),uploadMethod:z.literal('PUT'),
  requiredHeaders:z.record(z.string().regex(/^[a-z0-9-]{1,200}$/),z.string().min(1).max(2000)),expiresAt:time})
const receipt = z.object({uploadId:uuid,photoId:uuid,blobSha256:z.string().regex(/^[a-f0-9]{64}$/)})
const order = z.object({boulderId:uuid,revision:z.number().int().positive(),photoIds:z.array(uuid).max(1000),
  canReorder:z.boolean(),numberingPending:z.boolean()})
const history = z.object({placeId:uuid,projections:z.array(z.object({projectionId:uuid,projectId:z.string(),
  status:z.enum(['PENDING','PUBLISHING','MERGIN_COMMITTED','APPLIED','BLOCKED']),attemptCount:z.number(),
  updatedAt:time,blockedReason:z.string().optional(),retryAt:time.optional(),merginProjectVersion:z.number().optional()})).max(1000)})

type Photo = z.infer<typeof photo>
type Props = {ctx:Context; id:string}
const base = '/v1/rockdev/'
const boulder = (id:string)=>base+'boulders/'+id

function Unavailable({ctx}:{ctx:Context}) {
  return <AdwaitaBanner>{ctx.t('Could not verify this record. Refresh and try again.',
    'Não foi possível verificar este registo. Atualize e tente novamente.')}</AdwaitaBanner>
}

function Upload({ctx,id,done}:{done:(photoId:string)=>void}&Props) {
  const {t,request}=ctx
  const [file,select]=useState<File>()
  const [capturedAt,setTime]=useState('')
  const [stage,setStage]=useState<Stage>()
  const [failure,setFailure]=useState<Stage>()
  const [preview,setPreview]=useState('')
  const attempt=useRef<ReturnType<typeof photoUpload>|undefined>(undefined)
  const active=useRef<AbortController|undefined>(undefined)
  useEffect(()=>()=>active.current?.abort(),[])
  useEffect(()=>{
    if (!file || !validPhoto(file)) return
    const url=URL.createObjectURL(file)
    setPreview(url)
    return ()=>URL.revokeObjectURL(url)
  },[file])

  async function submit() {
    if (!file || !capturedAt || active.current || !ctx.development) return
    const controller=new AbortController()
    active.current=controller
    setFailure(undefined)
    attempt.current ??= photoUpload(file,capturedAt,{
      authorize:async(body,signal)=>intent.parse(await request(root+boulder(id)+'/photo-uploads',{...json(body),signal})),
      put:(url,init)=>fetch(url,init),
      complete:async(uploadId,signal)=>receipt.parse(await request(root+base+'photo-uploads/'+uploadId+'/complete',{...json({}),signal}))
    })
    let step:Stage='prepare'
    try {
      const photoId=await attempt.current(controller.signal,next=>{step=next;setStage(next)})
      if (!controller.signal.aborted) done(photoId)
    } catch {
      if (!controller.signal.aborted) setFailure(step)
    } finally {active.current=undefined; setStage(undefined)}
  }
  const labels = {
    prepare:t('Reading photo…','A ler a fotografia…'),authorize:t('Requesting access…','A pedir acesso…'),
    transfer:t('Uploading…','A enviar…'),verify:t('Verifying upload…','A verificar o envio…')
  }
  return <Group title={t('Add photo','Adicionar fotografia')}>
    <form className="rd-pad" data-unsaved={!!file} onSubmit={event=>{event.preventDefault();void submit()}}>
      <fieldset disabled={!!stage}>
        <label>{t('Photo','Fotografia')} · JPEG, PNG, WebP · 32 MiB
          <input type="file" accept={formats.join(',')} style={{maxWidth:'100%'}} required onChange={event=>{
            const choice=event.target.files?.[0]
            attempt.current=undefined
            setFailure(undefined)
            setPreview('')
            select(choice)
            setTime(choice ? localCaptureTime(choice.lastModified) : '')
          }}/>
        </label>
        {file && (validPhoto(file) ? <>
          {preview && <img className="rd-photo" src={preview} alt={file.name}/>}
          <label>{t('Taken at','Data e hora da fotografia')}
            <Input required type="datetime-local" step={1} value={capturedAt} disabled={failure==='verify'}
              onChange={event=>{attempt.current=undefined;setFailure(undefined);setTime(event.target.value)}}/>
            <small>{t('Check the local time suggested from the file date.','Confirme a hora local sugerida pela data do ficheiro.')}</small>
          </label>
        </> : <p role="alert">{t('Choose a supported photo up to 32 MiB.','Escolha uma fotografia compatível até 32 MiB.')}</p>)}
      </fieldset>
      {failure && <AdwaitaBanner>{failure==='verify'
        ? t('Upload sent. Retry verification before adding another copy.','Ficheiro enviado. Repita a verificação antes de adicionar outra cópia.')
        : t('Could not upload this photo. Check the file and your connection.','Não foi possível enviar esta fotografia. Verifique o ficheiro e a ligação.')}</AdwaitaBanner>}
      <Button type="submit" variant="primary" busy={!!stage} disabled={!file||!validPhoto(file)||!capturedAt}>
        {stage ? labels[stage] : failure ? t('Try again','Tentar novamente') : t('Upload photo','Enviar fotografia')}
      </Button>
    </form>
  </Group>
}

function Preview({ctx,id}:Props) {
  const {t}=ctx
  const [failed,setFailed]=useState(false)
  return <Read<unknown> ctx={ctx} path={base+'photos/'+id+'/read-authorization'}>{(raw,reload)=>{
    const auth=z.object({url:z.string().url(),expiresAt:time}).safeParse(raw)
    const src=auth.success && Date.parse(auth.data.expiresAt)>Date.now() && link(auth.data.url)
    return src && !failed ?
      <img className="rd-photo" alt={t('Field photo','Fotografia de campo')} src={src} referrerPolicy="no-referrer" onError={()=>setFailed(true)}/> :
      <Button icon={<RefreshCw/>} onClick={()=>{setFailed(false);reload()}}>{t('Retry preview','Repetir pré-visualização')}</Button>
  }}</Read>
}

function Remove({ctx,id,done}:Props&{done:()=>void}) {
  const {t}=ctx
  const [reason,setReason]=useState('')
  const {send,busy,alert}=useSave(ctx)
  return <form className="rd-stack" data-unsaved={!!reason} onSubmit={event=>{
    event.preventDefault()
    const body={reason:reason.trim()}
    if(body.reason) void send(base+'photos/'+id,body,()=>body,done,'DELETE')
  }}>
    <label>{t('Why remove this photo?','Por que motivo quer remover esta fotografia?')}
      <Input value={reason} onChange={event=>setReason(event.target.value)} maxLength={2000} required disabled={busy}/>
    </label>
    {alert}
    <Button destructive busy={busy} type="submit" disabled={!reason.trim()}>{t('Confirm removal','Confirmar remoção')}</Button>
  </form>
}

function Reorder({ctx,id,photos,done}:Props&{photos:Photo[];done:()=>void}) {
  const {t,lang}=ctx
  const [draft,setDraft]=useState<string[]>()
  const [preview,show]=useState<string>()
  const {send,busy,alert}=useSave(ctx)
  const path=boulder(id)+'/photo-order'
  return <Read<unknown> ctx={ctx} path={path}>{raw=>{
    const checked=order.safeParse(raw)
    if (!checked.success || checked.data.boulderId!==id) return <Unavailable ctx={ctx}/>
    const {photoIds,revision,numberingPending,canReorder}=checked.data
    const byId=new Map(photos.map(p=>[p.id,p]))
    if (new Set(photoIds).size!==photos.length || photoIds.length!==photos.length || !photoIds.every(key=>byId.has(key)))
      return <Unavailable ctx={ctx}/>
    const ids=draft??photoIds
    const changed=ids.some((key,i)=>photoIds[i]!==key)
    const body={photoIds:ids,expectedRevision:revision}
    return <Group title={t('Photo order','Ordem das fotografias')}>
      <div className="rd-pad" data-unsaved={changed}>
        {numberingPending && <small>{t('Numbering update pending','Atualização da numeração pendente')}</small>}
        {ids.map((key,i)=><div key={key} className="rd-stack">
          <div className="rd-actions">
          <Button style={{flex:1}} variant="text" aria-expanded={key===preview} onClick={()=>show(preview===key?undefined:key)}>
            {i+1} · {new Date(byId.get(key)!.capturedAt).toLocaleString(lang)}</Button>
          {canReorder && ([-1,1] as const).map(offset=><Button key={offset} disabled={busy||!ids[i+offset]}
            aria-label={(offset===-1?t('Move up','Mover para cima'):t('Move down','Mover para baixo'))+' '+(i+1)}
            icon={offset===-1?<ArrowUp/>:<ArrowDown/>} onClick={()=>setDraft(movePhoto(ids,key,offset))}/>)}
          </div>
          {preview===key && <Preview ctx={ctx} id={key}/>}
        </div>)}
        {alert}
        {canReorder && <Button variant="primary" busy={busy} disabled={!changed}
          onClick={()=>void send(path,body,mutationId=>({...body,mutationId}),done,'PUT')}>
          {t('Save order','Guardar ordem')}</Button>}
      </div>
    </Group>
  }}</Read>
}

const commandList=z.object({placeId:uuid,nextCursor:z.string().min(1).max(512).nullable(),commands:z.array(z.object({
  commandId:uuid,source:z.object({projectId:z.string()}),statusAt:time,failureCode:z.string().optional(),
  request:z.object({operation:z.enum(['RENAME','LIFECYCLE','BOULDER_POSITION','CONTAINER_GEOMETRY'])}),
  status:z.enum(['queued','publishing','committed','applied','quarantined','failed'])
})).max(100)})

function Commands({ctx,id}:Props) {
  const {t,lang}=ctx
  const [pages,setPages]=useState<string[]>([])
  const cursor=pages.at(-1)
  const query=new URLSearchParams({limit:'20',...(cursor?{cursor}:{})})
  const operations={RENAME:t('Name','Nome'),LIFECYCLE:t('Stage','Fase'),
    BOULDER_POSITION:t('Position','Posição'),CONTAINER_GEOMETRY:t('Boundary','Limite')}
  const statuses={queued:t('Queued','Em fila'),publishing:kindName('PUBLISHING',t),committed:t('Saved','Guardado'),
    applied:t('Applied','Aplicado'),quarantined:t('Quarantined','Em quarentena'),failed:t('Failed','Falhou')}
  return <Read<unknown> ctx={ctx} path={'/v4/rockdev/places/'+id+'/mergin-commands?'+query}>{(raw,reload)=>{
    const checked=commandList.safeParse(raw)
    if (!checked.success || checked.data.placeId!==id) return <Unavailable ctx={ctx}/>
    const {commands,nextCursor}=checked.data
    return <>
      <Group title={t('Mergin requests','Pedidos Mergin')}>
        {!commands.length && <p className="rd-pad">{t('No requests on this page.','Sem pedidos nesta página.')}</p>}
        {commands.map(item=><Row key={item.commandId} title={operations[item.request.operation]+' · '+statuses[item.status]}
          subtitle={[item.source.projectId,new Date(item.statusAt).toLocaleString(lang),item.failureCode].filter(Boolean).join(' · ')}/>)}
      </Group>
      <div className="rd-actions">
        <Button icon={<RefreshCw/>} onClick={reload} aria-label={t('Refresh','Atualizar')}/>
        {cursor && <Button onClick={()=>setPages(p=>p.slice(0,-1))}>{t('Previous','Anterior')}</Button>}
        {nextCursor && <Button onClick={()=>setPages(p=>[...p,nextCursor])}>{t('Next','Seguinte')}</Button>}
      </div>
    </>
  }}</Read>
}

function Projects({ctx,id}:Props) {
  const {t,lang}=ctx
  const date=(iso:string)=>new Date(iso).toLocaleString(lang)
  const labels={MERGIN_COMMITTED:t('Saved in Mergin','Guardado no Mergin'),APPLIED:t('Applied','Aplicado'),
    BLOCKED:t('Blocked','Bloqueado'),PENDING:kindName('PENDING',t),PUBLISHING:kindName('PUBLISHING',t)}
  return <Read<unknown> ctx={ctx} path={'/v4/rockdev/places/'+id+'/field-projections'}>{(raw,reload)=>{
    const checked=history.safeParse(raw)
    if (!checked.success || checked.data.placeId!==id) return <Unavailable ctx={ctx}/>
    const items=checked.data.projections.reverse()
    return <>
      <div className="rd-actions"><h2>Mergin</h2><Button icon={<RefreshCw/>} onClick={reload} aria-label={t('Refresh','Atualizar')}/></div>
      <Group title={t('Project history','Histórico dos projetos')}>
        {!items.length && <p className="rd-pad">{t('No activity reported for this place.','Sem atividade comunicada para este local.')}</p>}
        {items.map(item=><Row key={item.projectionId} title={item.projectId+' · '+labels[item.status]}
          subtitle={[date(item.updatedAt),item.merginProjectVersion!=null && 'v'+item.merginProjectVersion,
            t('Attempts','Tentativas')+' '+item.attemptCount,item.blockedReason,
            item.retryAt && t('Next attempt','Próxima tentativa')+' '+date(item.retryAt)].filter(Boolean).join(' · ')}/>)}
      </Group>
    </>
  }}</Read>
}

function Photos({ctx,id}:Props) {
  const {t,lang,navigate}=ctx
  const [selected,select]=useState(ctx.params.get('photo'))
  const [view,setView]=useState<'list'|'upload'|'remove'|'order'>('list')
  const [notice,setNotice]=useState('')
  return <Read<unknown> ctx={ctx} path={'/v7/rockdev/places/'+id+'/media'}>{(raw,reload)=>{
    const checked=media.safeParse(raw)
    if (!checked.success || checked.data.placeId!==id || checked.data.boulders[0]?.id!==id)
      return <Unavailable ctx={ctx}/>
    const {capabilities,acceptsNewBoulderMedia}=checked.data
    const {name,photos}=checked.data.boulders[0]!
    const current=photos.find(p=>p.id===selected)??photos[0]
    const upload=can(ctx,'photo.add') && capabilities.canAddPhoto && acceptsNewBoulderMedia
    const draw=can(ctx,'topo.draw') && capabilities.canDrawTopo
    const remove=current?.canDelete && !current.provisional && can(ctx,'photo.delete-own-unfrozen')
    const reorder=draw && photos.length>1 && !photos.some(p=>p.provisional)
    function finish(message:string,photoId:string|null=selected) {
      setNotice(message)
      select(photoId)
      setView('list')
      reload()
    }
    function caption(p:Photo) {
      return [new Date(p.capturedAt).toLocaleString(lang), p.uploadedByCurrentUser && t('Yours','Sua'),
        p.hasTopo && t('Topo','Croqui'),p.provisional && t('Read only','Só de leitura')].filter(Boolean).join(' · ')
    }
    return <>
      <div className="rd-actions"><h2>{name}</h2>
        {view==='list' ? <Button icon={<RefreshCw/>} aria-label={t('Refresh','Atualizar')} onClick={()=>finish('')}/> :
          <Button onClick={()=>{if (mayLeave(ctx)) setView('list')}}>{t('Cancel','Cancelar')}</Button>}
      </div>
      {view==='list' && notice && <p role="status">{notice}</p>}
      {view==='upload' && upload && <Upload ctx={ctx} id={id} done={photoId=>finish(t('Photo uploaded','Fotografia enviada'),photoId)}/>}
      {view==='order' && reorder && <Reorder ctx={ctx} id={id} photos={photos} done={()=>finish(t('Order saved','Ordem guardada'))}/>}
      {view==='list' && <div className="rd-actions">
        {upload && <Button variant="primary" icon={<Camera/>} onClick={()=>setView('upload')}>{t('Add photo','Adicionar fotografia')}</Button>}
        {reorder && <Button onClick={()=>setView('order')}>{t('Photo order','Ordem das fotografias')}</Button>}
        {draw && current && !current.provisional && <Button icon={<Pencil/>} onClick={()=>navigate('draw',{selected:id,photo:current.id})}>
          {t('Draw','Desenhar')}</Button>}
      </div>}
      {(view==='list'||view==='remove') && (current ? <>
        <Group title={caption(current)}>
          <div className="rd-pad">
            <Preview key={current.id} ctx={ctx} id={current.id}/>
            {remove && (view==='remove' ?
              <Remove ctx={ctx} id={current.id} done={()=>finish(t('Photo removed','Fotografia removida'),null)}/> :
              <Button icon={<Trash2/>} destructive variant="text" onClick={()=>setView('remove')}>{t('Remove photo','Remover fotografia')}</Button>)}
          </div>
        </Group>
        {view==='list' && photos.length>1 && <Group title={t('Photos','Fotografias')}>
          {photos.map((p,i)=><Row key={p.id} title={t('Photo','Fotografia')+' '+(i+1)} subtitle={caption(p)}
            end={current===p?t('Selected','Selecionada'):undefined} open={current===p?undefined:()=>select(p.id)}/>)}
        </Group>}
      </> : <p>{t('No photos available.','Sem fotografias disponíveis.')}</p>)}
    </>
  }}</Read>
}

/** Photo management for one boulder, opened over its record in Explore. */
export function PhotoTool({ctx,id}:Props) {
  if (!ctx.development || !ctx.access.development) return null
  if (uuid.safeParse(id).success && !navigator.onLine && can(ctx,'photo.add')) return <PhotographLater ctx={ctx} place={{id}}/>
  return uuid.safeParse(id).success ? <PlaceMedia ctx={ctx} id={id}/> :
    <p>{ctx.t('Photos are managed on the boulder that owns them.','As fotografias são geridas no bloco a que pertencem.')}</p>
}
/** A place's photographs, and beside them what its field projects reported: both belong to the place, not to a separate workspace. */
function PlaceMedia({ctx,id}:Props) {
  const {t}=ctx
  const [projects,showProjects]=useState(false)
  const [commands,showCommands]=useState(false)
  return <>
    <div className="rd-actions">
      <Button aria-pressed={projects} onClick={()=>{if(mayLeave(ctx)) showProjects(!projects)}}>{projects?t('Photos','Fotografias'):t('Field projects','Projetos de campo')}</Button>
    </div>
    {projects ? <>
      <Button aria-expanded={commands} onClick={()=>showCommands(!commands)}>
        {commands?t('Project history','Histórico dos projetos'):t('Mergin requests','Pedidos Mergin')}</Button>
      {commands ? <Commands ctx={ctx} id={id}/> : <Projects ctx={ctx} id={id}/>}
    </> : <Photos ctx={ctx} id={id}/>}
  </>
}

function mayLeave(ctx:Context) {
  return !document.querySelector('.rd [data-unsaved=true]') || window.confirm(ctx.t('Discard changes?','Descartar alterações?'))
}

export default function Fieldwork(ctx:Context) {
  const [open,setOpen]=useState(!!ctx.params.get('selected'))
  if (!ctx.development || !ctx.access.development) return null
  return <>
    <div><Button icon={<Camera/>} aria-expanded={open} onClick={()=>{if(!open || mayLeave(ctx)) setOpen(!open)}}>
      {ctx.t('Fieldwork','Trabalho de campo')}</Button></div>
    {open && <FieldSelection {...ctx}/>}
  </>
}

function FieldSelection(ctx:Context) {
  const {t}=ctx
  const [id,pick]=useState(ctx.params.get('selected'))
  const [projects,showProjects]=useState(false)
  const [commands,showCommands]=useState(false)
  const [kind,setKind]=useState('BOULDER')
  if (!id) return <>
    <div className="rd-actions">
      {['BOULDER','CLIFF','ROUTE'].map(key=><Button key={key} aria-pressed={kind===key}
        variant={kind===key?'tonal':'text'} onClick={()=>setKind(key)}>{kindName(key,t)}</Button>)}
    </div>
    <Browse key={kind} ctx={ctx} title={t('Choose a record','Escolher registo')} kinds={[kind]}
      pick={node=>pick(node.problemId??node.placeId)}/>
  </>
  return <>
    <div className="rd-actions">
      <Button icon={<ArrowLeft/>} onClick={()=>{if(mayLeave(ctx)){pick(null);showProjects(false);showCommands(false)}}}>{t('Choose another','Escolher outro')}</Button>
      <Button onClick={()=>{if(mayLeave(ctx)) showProjects(!projects)}}>{projects?t('Photos','Fotografias'):t('Field projects','Projetos de campo')}</Button>
    </div>
    {!uuid.safeParse(id).success ?
      <p>{t('Field tools require a record with a media identifier.','As ferramentas de campo requerem um registo com identificador de media.')}</p> :
      projects ? <>
        <Button aria-expanded={commands} onClick={()=>showCommands(!commands)}>
          {commands?t('Project history','Histórico dos projetos'):t('Mergin requests','Pedidos Mergin')}</Button>
        {commands ? <Commands ctx={ctx} id={id}/> : <Projects ctx={ctx} id={id}/>}
      </> : <Photos ctx={ctx} id={id}/>}
  </>
}
