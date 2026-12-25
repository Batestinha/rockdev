import {useEffect, useState, useSyncExternalStore} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input, TextArea, AdwaitaBanner} from '@topomare/ui'
import {Camera, Check, MapPin, Pencil, Plus} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Browse, can, kindName, Read, Row, useSave} from './common.js'
import {usePoint} from './geometry.js'
import {circle} from './shapes.js'
import {mapPoint, recordPath, initial, fields, createRecord, physical, climbs, segment, hasParent, type Rock, type Values, type Point} from './records.js'

const empty = {name:'', grade:'', description:''}
function Inputs({ctx, value, set, kind, existing}: {
  ctx:Context; value:Values; set:(v:Values)=>void; kind:string; existing?:Rock
}) {
  const {t}=ctx
  const grade = existing?.ratings?.grade
  return <>
    <label>{t('Name','Nome')}<Input required={!existing || !!existing.name} maxLength={240} value={value.name}
      onChange={e => set({...value,name:e.target.value})}/></label>
    {climbs.includes(kind) && <label>{t('Grade','Grau')} · {grade?.baseline?.system ?? existing?.grade?.system ?? (kind === 'PROBLEM' ? 'Font' : 'French')}
      <Input value={value.grade} maxLength={100} readOnly={grade?.editableInRockDev === false} onChange={e => set({...value,grade:e.target.value})}/>
      {grade?.editableInRockDev === false && <small>{t('This grade is managed by the catalog.','Este grau é gerido pelo catálogo.')}</small>}</label>}
    {kind !== 'SEARCH_AREA' && <label>{t('Description','Descrição')}<TextArea rows={5} maxLength={!existing && kind === 'BOULDER' ? 10000 : 100000}
      value={value.description} onChange={e => set({...value,description:e.target.value})}/></label>}
  </>
}

export function RecordLoader({ctx, id, children}: {ctx:Context; id:string; children:(record:Rock)=>React.ReactNode}) {
  const key=segment(id)
  return <Read<Rock> ctx={ctx} path={key ? recordPath+'/'+key : null}>{children}</Read>
}

function watchConnection(notify:()=>void) {
  window.addEventListener('online',notify)
  window.addEventListener('offline',notify)
  return () => {
    window.removeEventListener('online',notify)
    window.removeEventListener('offline',notify)
  }
}

export function Edit({ctx,original}: {ctx:Context;original:Rock}) {
  const {t,navigate}=ctx
  const [record,update] = useState(original)
  const [value,set] = useState(initial(original))
  const [saved,mark] = useState<'queued'|'saved'|null>(null)
  const online = useSyncExternalStore(watchConnection,()=>navigator.onLine,()=>true)
  const [compare,show] = useState(false)
  const {send,busy,alert}=useSave(ctx)
  const patch = fields(record.kind,value,record)
  const dirty = Object.keys(patch).length > 0
  const id = segment(record.id)
  const path = recordPath+'/'+id
  function save() {
    if (!dirty || !id || compare) return
    const body = {expectedRevision:record.revision,patch,reset:[]}
    void send<{record:Rock;queued?:boolean}>(path,body,mutationId=>({...body,mutationId}), result=>{
      update(result.record); set(initial(result.record)); mark(result.queued ? 'queued' : 'saved')
    }, 'PATCH')
  }
  return <>
    <header><h2>{record.name || kindName(record.kind,t)}</h2>
      <small>{kindName(record.kind,t)} · {t('Revision','Revisão')} {record.revision}</small></header>
    <Group description={record.review === 'PENDING' ? t('Pending review','Em revisão') : online && saved!=='queued' &&
      t('Saved changes may appear in the public catalog.', 'As alterações podem aparecer no catálogo público.')}>
      <form className="rd-pad" data-unsaved={dirty} onSubmit={e=>{e.preventDefault();save()}}>
        <fieldset disabled={busy}>
          <Inputs ctx={ctx} kind={record.kind} existing={record} value={value} set={v=>{set(v); mark(null)}}/>
        </fieldset>
        {alert}
        <div className="rd-actions">
          {saved && <span role="status">{saved==='queued'
            ? t('Saved on this device. Sync from Offline when connected.',
              'Guardado neste dispositivo. Sincronize em Offline quando tiver ligação.')
            : t('Saved','Guardado')}</span>}
          {alert && <Button onClick={()=>show(!compare)}>{t('Compare versions','Comparar versões')}</Button>}
          {dirty && <Button disabled={busy} onClick={()=>set(initial(record))}>{t('Reset','Repor')}</Button>}
          <Button type="submit" busy={busy} disabled={!dirty || compare} variant="primary" icon={<Check/>}>{t('Save','Guardar')}</Button>
        </div>
      </form>
    </Group>
    {compare && <Read<Rock> ctx={ctx} path={path}>{latest=><Group title={t('Current version','Versão atual')+' · '+latest.revision}>
      <div className="rd-pad">
        <strong>{latest.name} · {latest.grade?.value}</strong><p>{latest.description}</p>
        <div className="rd-actions">
          <Button onClick={()=>{update(latest); set(initial(latest));show(false)}}>{t('Use current version','Usar versão atual')}</Button>
          <Button onClick={()=>{
            const next=initial(latest)
            for(const key of ['name','grade','description'] as const) if(key in patch) next[key]=value[key]
            update(latest);set(next);show(false)
          }}>{t('Keep my edits for review','Manter as minhas alterações para revisão')}</Button>
        </div>
      </div>
    </Group>}</Read>}
    {!dirty && <div className="rd-actions">
      {can(ctx,'location.create') && ['BOULDER','CLIFF','SECTOR','ROUTE'].includes(record.kind) && <Button icon={<Plus/>} onClick={()=>navigate('add',{selected:record.id})}>{t('Add here','Adicionar aqui')}</Button>}
      {can(ctx,'topo.draw') && ['PROBLEM','BOULDER','SECTOR'].includes(record.kind) &&
        <Button icon={<Pencil/>} onClick={()=>navigate('draw',{selected:record.id})}>{t('Draw topo','Desenhar croqui')}</Button>}
    </div>}
  </>
}

export function Add({ctx,selected}: {ctx:Context;selected:Rock|null}) {
  const {t,params,navigate}=ctx
  const [kind,choose] = useState(selected?.kind==='ROUTE'?'PITCH':selected?.kind==='CLIFF'?'ROUTE':selected?.kind==='BOULDER'?'PROBLEM':'BOULDER')
  const [parent,select] = useState(selected && hasParent(kind,selected.kind) ? selected.id : '')
  const [value,set] = useState(empty)
  // Explore hands over the chosen map location as at=<longitude>,<latitude>.
  const at = mapPoint(params.get('at'))
  const [radius,setRadius] = useState('25')
  const [target,setTarget] = useState('BOULDERS')
  const [created,finish] = useState('')
  const {send,busy,alert}=useSave(ctx)
  const positioned = physical.includes(kind) || kind==='SEARCH_AREA'
  const needsParent = climbs.includes(kind) || kind==='CLIFF'
  const kinds = kind==='PITCH'?['ROUTE']:positioned?['SECTOR']:['BOULDER','CLIFF','SECTOR']
  const [ownerId,setOwner] = useState<string>(()=>crypto.randomUUID())
  const [dirty,touch] = useState(false)
  // The position is chosen on Explore's map; a search area shows the ground its radius would cover.
  const [centre,setCentre] = useState<[number,number]|null>(at)
  const metres = Number(radius)
  const picker = usePoint(ctx, positioned && !created ? 'add:'+ownerId : null, kindName(kind,t), at,
    kind==='SEARCH_AREA' && centre && metres>=5 && metres<=500 ? [circle(centre,metres)] : undefined)
  const chosen = picker.point
  useEffect(()=>{ if (chosen?.[0]!==centre?.[0] || chosen?.[1]!==centre?.[1]) setCentre(chosen) },[chosen?.[0],chosen?.[1]])
  function save(owner:Rock|null) {
    if (!value.name.trim() || (needsParent && !owner) || (positioned && !chosen)) return
    const point:Point|null = positioned && chosen ? {type:'Point',coordinates:chosen} : null
    if (point && (kind==='BOULDER'||kind==='SEARCH_AREA')) {
      const body = {kind,name:value.name.trim(),location:point,...(kind==='BOULDER'
        ? {parentPlaceId:owner?.id ?? null,expectedParentAggregateRevision:owner?.revision ?? null,positionSource:picker.measured?'GPS':'MANUAL',notes:value.description}
        : {radiusMetres:Number(radius),searchTarget:target})}
      void send<{place:{placeId:string}}>('/v4/rockdev/places/point-proposals',body,mutationId=>({...body,mutationId}),
        result=>finish(result.place.placeId))
    } else {
      const record = createRecord(ownerId,kind,value,owner,point)
      void send<{record:Rock}>(recordPath,record,mutationId=>({record,mutationId}),result=>finish(result.record.id))
    }
  }
  if (created) return <Group title={t('Added to the catalog','Adicionado ao catálogo')}>
    <Row icon={<Check/>} title={value.name} subtitle={t('Open record','Abrir registo')} open={()=>navigate('explore',{selected:created,at:null})}/>
    {kind==='BOULDER' && can(ctx,'photo.add') && <Row icon={<Camera/>} title={t('Photograph it','Fotografar')} open={()=>navigate('photos',{selected:created,at:null})}/>}
    {physical.includes(kind) && <Row icon={<Plus/>} title={kind==='BOULDER'?t('Add a problem','Adicionar problema'):t('Add a route','Adicionar via')} open={()=>navigate('add',{selected:created,at:null})}/>}
    <Row icon={<Plus/>} title={t('Add another','Adicionar outro')} open={()=>{finish(''); touch(false);set(empty);picker.reset();setOwner(crypto.randomUUID())}}/>
  </Group>
  const form=(owner:Rock|null)=><Group description={t('New records can be seen in the public catalog.', 'Os novos registos podem ficar visíveis no catálogo público.')}>
    <form className="rd-pad" data-unsaved={dirty || (picker.dirty && !created)} onChange={()=>touch(true)} onSubmit={e=>{e.preventDefault(); save(owner)}}>
      <fieldset disabled={busy}>
        <Inputs ctx={ctx} value={value} set={set} kind={kind}/>
        {positioned && picker.element}
        {kind==='SEARCH_AREA' && <>
          <label>{t('Radius (m)','Raio (m)')}<Input type="number" required min={5} max={500} value={radius} onChange={e=>setRadius(e.target.value)}/></label>
          <label>{t('Search for','Procurar')}<select value={target} onChange={e=>setTarget(e.target.value)}>
            <option value="BOULDERS">{t('Boulders','Blocos')}</option><option value="CLIFFS">{t('Cliffs','Falésias')}</option>
          </select></label>
        </>}
      </fieldset>
      {alert}
      <div className="rd-actions"><Button type="submit" variant="primary" icon={<Plus/>} disabled={!value.name.trim() || (needsParent&&!owner) || (positioned&&!chosen)}
        busy={busy}>{t('Add','Adicionar')}</Button></div>
    </form>
  </Group>
  const chooseParent = <Browse ctx={ctx} kinds={kinds} title={t('Choose a parent','Escolher local de origem')}
    pick={node=>select(node.problemId ?? node.placeId ?? '')}/>
  return <>
    <label>{t('Record type','Tipo de registo')}<select disabled={busy} value={kind} onChange={e=>choose(e.target.value)}>
      {['BOULDER','CLIFF','PROBLEM','ROUTE','PITCH','SEARCH_AREA'].map(k=><option key={k} value={k}>{kindName(k,t)}</option>)}
    </select></label>
    {kind==='SEARCH_AREA' ? form(null) : parent ?
      <RecordLoader ctx={ctx} id={parent}>{record=>hasParent(kind,record.kind) ?
        <><Group><Row title={record.name} subtitle={kindName(record.kind,t)} icon={<MapPin/>}
          end={<Button disabled={busy} onClick={()=>select('')}>{t('Change','Alterar')}</Button>}/></Group>{form(record)}</> :
        <><AdwaitaBanner>{t('Choose a compatible parent.','Escolha um local compatível.')}</AdwaitaBanner>
          <Button onClick={()=>select('')}>{t('Change','Alterar')}</Button></>}</RecordLoader> :
      <>{needsParent ? chooseParent : <details><summary>{t('Choose a sector (optional)','Escolher setor (opcional)')}</summary>{chooseParent}</details>}{form(null)}</>}
  </>
}
