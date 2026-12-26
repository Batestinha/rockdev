import {useEffect, useRef, useState} from 'react'
import {AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button, Input, TextArea} from '@topomare/ui'
import {ExternalLink, Pencil, Plus, RefreshCw} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, Read, Row, useSave} from './common.js'
import {link, segment, type Rock} from './records.js'
import {DrawpileCanvas, embeddedDrawing, type DrawpileHandle, type DrawpileTarget} from './drawpile.js'

interface Problem {
  id:string; presentationName:string; description:string; gradeValue?:string
  archiveState:string; capabilities:{canOpenEditor:boolean}
  climb?:{id:string}; editorLease:{state:string; editorDisplayName?:string}
}
interface Photo {
  id:string; capturedAt:string; provisional?:boolean; canAddProblem?:boolean; canStartTopo:boolean
  drawing?:{problems:Problem[]; capabilities:{canAddProblem:boolean}}
}
interface Media {boulders:{id:string;name:string;photos:Photo[]}[]}
interface Launch {launchId:string; editorUrl:string; expiresAt:string}

function Editor({ctx,problem,reload,draw,number}: {ctx:Context;problem:Problem;reload:()=>void;draw?:(()=>void)|undefined;number?:number|undefined}) {
  const {t,lang,navigate}=ctx
  const [session,set] = useState<Launch>()
  const {busy,alert,send}=useSave(ctx)
  const path = '/v6/rockdev/topo-problems/'+segment(problem.id)
  return <div className="rd-pad" data-unsaved={!!session}>
    <strong>{[number?number+'.':null,problem.presentationName,problem.gradeValue].filter(Boolean).join(' · ')}</strong>
    {problem.description && <p>{problem.description}</p>}
    {alert}
    {session ? <>
      <small>{t('Access expires','Acesso válido até')} {new Date(session.expiresAt).toLocaleString(lang)}</small>
      <div className="rd-actions">
        {link(session.editorUrl) && <Button href={link(session.editorUrl)} target="_blank" rel="noopener" {...({referrerPolicy:'strict-origin'} as object)}
          icon={<ExternalLink/>}>{t('Open Drawpile','Abrir Drawpile')}</Button>}
        <Button busy={busy} onClick={()=>void send(path+'/editor-done',session,()=>({launchId:session.launchId}),()=>{set(undefined);reload()})}>
          {t('Finish drawing','Concluir desenho')}</Button>
      </div>
    </> : <div className="rd-actions">
      {can(ctx,'curate') && problem.climb && <Button disabled={busy} onClick={()=>navigate('edit',{selected:problem.climb!.id})}>{t('Edit','Editar')}</Button>}
      {problem.capabilities.canOpenEditor ?
        // Embedded: the editor opens over the photograph. Otherwise the scoped session opens in its own tab, as before.
        <Button icon={<Pencil/>} busy={busy} variant="primary" data-draw={problem.id}
          onClick={draw ?? (()=>void send<Launch>(path+'/editor-launches',{},mutationId=>({mutationId}),set))}>
          {t('Start drawing','Começar a desenhar')}</Button> :
        <small>{problem.editorLease.editorDisplayName ?? t('Editor unavailable','Editor indisponível')}</small>}
    </div>}
  </div>
}

function Topo({ctx,photo,boulder,name:title,reload}: {ctx:Context;photo:Photo;boulder:string;name:string;reload:()=>void}) {
  const {t,params,navigate}=ctx
  const embedded = embeddedDrawing()
  const editor = useRef<DrawpileHandle>(null)
  const [target,setTarget] = useState<DrawpileTarget>()
  const [failure,fail] = useState<string>()
  const open = target?.problemId ?? null, marked = params.get('canvas')
  // The open canvas is a step in the browser history: Back closes and verifies the drawing before it leaves the tool.
  const wasOpen = useRef<string|null>(null)
  useEffect(()=>{
    if (open && !wasOpen.current) navigate('draw',{canvas:open})
    else if (open && wasOpen.current && open!==marked && marked) navigate('draw',{canvas:open},true)
    else if (!open && wasOpen.current && marked) navigate('draw',{canvas:null},true)
    wasOpen.current = open
  },[open])
  useEffect(()=>{
    if (!marked && open && wasOpen.current===open && !target?.closing) editor.current?.close()
    // A link or reload that still names a canvas has no live session behind it.
    if (marked && !open && !wasOpen.current) navigate('draw',{canvas:null},true)
  },[marked])
  const start = (problemId:string)=>{ fail(undefined)
    void editor.current?.switchTo(problemId,photo.id).catch((error:Error)=>fail(error.message)) }
  const [name,set] = useState('')
  const [description,describe] = useState('')
  const [grade,rate] = useState('')
  const {busy,send,alert} = useSave(ctx)
  const path='/v7/rockdev/photos/'+segment(photo.id)
  const problems=photo.drawing?.problems.filter(p=>p.archiveState==='ACTIVE') ?? []
  function create() {
    const body = {problemName:name.trim()||null,description,...(grade.trim()?{gradeSystem:'Font',gradeValue:grade.trim()}:{})}
    void send(path+'/problems',body,mutationId=>({...body,observedAt:new Date().toISOString(),mutationId}),reload,'POST',
      {title:t('New problem','Novo problema'),target:{id:photo.id,...(name.trim()?{name:name.trim()}:{})},kept:()=>{set('');describe('');rate('')}})
  }
  return <>
    <Read<{url:string}> ctx={ctx} path={path+'/preview-authorization'}>{preview=>link(preview.url) ?
      <img className="rd-photo" src={link(preview.url)} referrerPolicy="no-referrer" alt={t('Topo preview','Pré-visualização do croqui')}/> :
      <p>{t('Preview unavailable','Pré-visualização indisponível')}</p>}</Read>
    {photo.provisional ? <p>{t('The original guide photo is read-only.', 'A fotografia do guia original é só de leitura.')}</p> : <>
      {!!problems.length && <Group title={t('Problems','Problemas')}>
        {problems.map(problem=><Editor key={problem.id} {...{ctx,problem,reload}} draw={embedded?()=>start(problem.id):undefined}/>)}
      </Group>}
      {failure && <small role="status">{failure}</small>}
      {embedded && <DrawpileCanvas ref={editor} ctx={ctx} title={title} onChanged={reload} onTarget={setTarget}
        photo={id=><Read<{url:string}> ctx={ctx} path={'/v7/rockdev/photos/'+segment(id)+'/preview-authorization'}>{preview=>link(preview.url) ?
          <img src={link(preview.url)} referrerPolicy="no-referrer" alt=""/> : null}</Read>}
        sidebar={<ul className="rd-canvas-problems">{problems.map(problem=>{
          const current=problem.id===target?.problemId, number=target?.numbers[problem.id]
          return <li key={problem.id}><button type="button" aria-current={current||undefined} data-problem={problem.id}
            disabled={current || !!target?.closing || !problem.capabilities.canOpenEditor} onClick={()=>start(problem.id)}>
            <span className="rd-canvas-number">{number ?? '·'}</span>
            <span><strong>{problem.presentationName}</strong>
              <small>{problem.capabilities.canOpenEditor ? problem.gradeValue : problem.editorLease.editorDisplayName ?? t('Editor unavailable','Editor indisponível')}</small></span>
          </button></li>
        })}</ul>}/>}
      {(photo.canAddProblem ?? photo.drawing?.capabilities.canAddProblem ?? photo.canStartTopo) &&
        <>
        <Attach ctx={ctx} boulder={boulder} photo={photo.id} reload={reload}/>
        <Group title={t('New problem','Novo problema')}>
          <form className="rd-pad" data-unsaved={!!(name||description||grade)} onSubmit={e=>{e.preventDefault();create()}}>
            <fieldset disabled={busy}>
              <label>{t('Name','Nome')}<Input maxLength={240} value={name} onChange={e=>set(e.target.value)}/></label>
              <label>{t('Font grade','Grau Font')}<Input maxLength={50} value={grade} onChange={e=>rate(e.target.value)}/></label>
              <label>{t('Description','Descrição')}<TextArea rows={3} maxLength={10000} value={description} onChange={e=>describe(e.target.value)}/></label>
            </fieldset>
            {alert}
            <Button icon={<Plus/>} type="submit" busy={busy} disabled={!name.trim()&&!description.trim()}>{t('Add problem','Adicionar problema')}</Button>
          </form>
        </Group></>}
    </>}
  </>
}

export function Draw({ctx,record}: {ctx:Context;record:Rock}) {
  const {t,lang,params}=ctx
  const id=segment(record.kind==='PROBLEM' ? record.parentId ?? '' : record.id)
  const [selected,select] = useState(params.get('photo') ?? record.presentation?.photoId)
  function safeToLeave() {
    return !document.querySelector('.rd [data-unsaved=true]') || window.confirm(
      t('Leave this photo? Finish any drawing first. Unsaved fields will be lost.',
        'Sair desta fotografia? Conclua primeiro os desenhos. Os dados não guardados serão perdidos.'))
  }
  return <Read<Media> ctx={ctx} retain path={id && '/v7/rockdev/places/'+id+'/media'}>{(media,reload)=>{
    const photos = media.boulders.flatMap(b=>b.photos.map(photo=>({name:b.name,boulder:b.id,photo})))
    const active = photos.find(({photo})=>photo.id===selected) ??
      photos.find(({photo})=>photo.drawing?.problems.some(p=>p.climb?.id===record.id || p.id===record.id)) ?? photos[0]
    return !active ? <AdwaitaStatusPage title={t('No photos','Sem fotografias')} description={record.name}/> : <>
      <div className="rd-actions"><h2>{active.name}</h2><Button icon={<RefreshCw/>} aria-label={t('Refresh','Atualizar')} onClick={()=>{if(safeToLeave()) reload()}}/></div>
      {photos.length>1 && <Group title={t('Photos','Fotografias')}>{photos.map(({name,photo},i)=>
        <Row key={photo.id} title={name+' · '+(i+1)} subtitle={new Date(photo.capturedAt).toLocaleDateString(lang)}
          open={()=>{if (photo.id!==active.photo.id && safeToLeave()) select(photo.id)}} end={photo.id===active.photo.id?'✓':null}/>)}</Group>}
      <Topo ctx={ctx} key={active.photo.id} photo={active.photo} boulder={active.boulder} name={active.name} reload={reload}/>
    </>
  }}</Read>
}

interface Undrawn {
  problemId: string
  boulderId: string | null
  name: string
  grade: string | null
  revision: number
}

function Attach({ctx,boulder,photo,reload}: {ctx:Context;boulder:string;photo:string;reload:()=>void}) {
  const {t} = ctx
  const [picked,pick] = useState<Undrawn>()
  const {busy,send,alert} = useSave(ctx)
  function attach(problem:Undrawn) {
    const id = segment(problem.problemId)
    if (!id || problem.boulderId !== boulder) return
    const body = {photoId:photo,expectedRevision:problem.revision}
    void send('/v1/rockdev/problems/'+id+'/attach-photo',body,mutationId=>({...body,mutationId}),reload)
  }
  return <Read<{problems:Undrawn[]}> ctx={ctx} path={'/v1/rockdev/problems/without-drawing?placeId='+encodeURIComponent(boulder)}>
    {result=>{
      const available = result.problems.filter(problem=>problem.boulderId===boulder)
      if (!available.length) return null
      return <Group title={t('Problems without a drawing','Problemas sem desenho')}>
        {picked ? <div className="rd-pad">
          <strong>{picked.name}</strong>
          <p>{t('Attach this problem to the selected photo?', 'Associar este problema à fotografia selecionada?')}</p>
          {alert}
          <div className="rd-actions">
            <Button disabled={busy} onClick={()=>pick(undefined)}>{t('Cancel','Cancelar')}</Button>
            <Button variant="primary" busy={busy} onClick={()=>attach(picked)}>{t('Attach','Associar')}</Button>
          </div>
        </div> : available.map(problem=><Row key={problem.problemId} title={problem.name || t('Unnamed problem','Problema sem nome')}
          end={problem.grade} open={()=>pick(problem)}/>)}
      </Group>
    }}
  </Read>
}
