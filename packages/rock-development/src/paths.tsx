import {useMemo,useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input, TextArea} from '@topomare/ui'
import {ArrowLeft, Footprints, Plus} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, Query, Read, Row, useSave} from './common.js'

import {parseTrail, outline, type Shape} from './trail.js'
interface Trail {
  trailId:string;name:string|null;revision:number;difficulty:string|null;notes:string;distanceMetres:number
  sections?: unknown[]
  geometry:Shape
  osm?:{missing:{issues:string[]}[]}
}
const path='/v3/rockdev/trails'

function TrailForm({ctx,trail,close}: {ctx:Context;trail:Trail|null; close:()=>void}) {
  const {t}=ctx
  const [name,set] = useState(trail?.name ?? '')
  const [notes,describe] = useState(trail?.notes ?? '')
  const [difficulty,rate] = useState(trail?.difficulty ?? '')
  const [points,draw] = useState('')
  const {send,busy,alert}=useSave(ctx)
  const geometry = useMemo(()=>trail?.geometry ?? parseTrail(points), [trail,points])
  const sketch = useMemo(()=>geometry ? outline(geometry) : [], [geometry])
  const dirty = trail ? name!==(trail.name ?? '') || notes!==trail.notes || difficulty!==(trail.difficulty ?? '') : !!(points||name||notes||difficulty)
  function save() {
    if (!dirty || !geometry || !can(ctx,'curate')) return
    const values={notes,difficulty:difficulty||null,...(name!==trail?.name ? {name:name.trim()||null} : {}),
      geometry,sections:trail?.sections,
      expectedRevision:trail?.revision}
    void send(path+(trail?'/'+encodeURIComponent(trail.trailId):''),values,mutationId=>({
      ...values,mutationId,observedAt:new Date().toISOString(),...(!trail?{trailId:crypto.randomUUID()}:{})
    }),close,trail?'PATCH':'POST')
  }
  return <Group title={trail ? trail.name ?? t('Trail','Trilho') : t('New trail','Novo trilho')}>
    <form className="rd-pad" data-unsaved={dirty} onSubmit={e=>{e.preventDefault();save()}}>
      <fieldset disabled={busy || !can(ctx,'curate')}>
        <label>{t('Name','Nome')}<Input value={name} maxLength={240} onChange={e=>set(e.target.value)}/></label>
        <label>{t('Difficulty','Dificuldade')}<select disabled={!!trail?.sections?.length} value={difficulty} onChange={e=>rate(e.target.value)}>
          {['','T1','T2','T3','T4','T5','T6'].map(d=><option key={d} value={d}>{d||'—'}</option>)}
        </select></label>
        <label>{t('Notes','Notas')}<TextArea rows={4} value={notes} onChange={e=>describe(e.target.value)} maxLength={10000}/></label>
        {!trail && <label>{t('Latitude and longitude, separated by a space. One point per line.','Latitude e longitude separadas por um espaço. Um ponto por linha.')}
          <TextArea maxLength={700000} rows={6} required value={points} onChange={e=>draw(e.target.value)}/></label>}
      </fieldset>
      {sketch.length>0 && <svg viewBox="0 0 320 160" className="rd-trail" role="img"
        aria-label={t('Trail outline, north up','Traçado do trilho, norte para cima')}>
        {sketch.map((line,i)=><polyline key={i} points={line} fill="none" stroke="currentColor"
          strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"/>)}
      </svg>}
      {!geometry && points && <small role="status">{t('Enter at least two distinct valid points.', 'Introduza pelo menos dois pontos válidos e distintos.')}</small>}
      {trail?.osm?.missing.map((issue,i)=><small key={i}>{issue.issues.join(' · ')}</small>)}
      {alert}
      <div className="rd-actions">
        <Button icon={<ArrowLeft/>} disabled={busy} onClick={()=>{
          if (!dirty || window.confirm(t('Discard changes?', 'Descartar alterações?'))) close()
        }}>{t('Back','Voltar')}</Button>
        {can(ctx,'curate') && <Button variant="primary" type="submit" disabled={!dirty||!geometry} busy={busy}>{t('Save','Guardar')}</Button>}
      </div>
    </form>
  </Group>
}

export function Paths({ctx}: {ctx:Context}) {
  const {t}=ctx
  const [q,set] = useState('')
  const [cursor,page] = useState('')
  const [open,edit] = useState<Trail|null>()
  const query = new URLSearchParams({search:q,limit:'40',...(cursor?{cursor}:{})})
  return open!==undefined ? <TrailForm ctx={ctx} trail={open} close={()=>edit(undefined)}/> : <>
    <Query ctx={ctx} text={q} search={text=>{set(text);page('')}}/>
    {can(ctx,'curate') && <div><Button icon={<Plus/>} onClick={()=>edit(null)}>{t('New trail','Novo trilho')}</Button></div>}
    <Read<{records:Trail[]; nextCursor:string|null}> ctx={ctx} path={path+'?'+query}>{({records,nextCursor})=><>
      <Group title={t('Trails','Trilhos')}>
        {records.map(trail=><Row key={trail.trailId} title={trail.name || t('Unnamed trail','Trilho sem nome')} icon={<Footprints/>}
          subtitle={Math.round(trail.distanceMetres)+' m'} end={trail.difficulty} open={()=>edit(trail)}/>)}
        {!records.length && <div className="rd-pad">{t('No trails','Sem trilhos')}</div>}
      </Group>
      <div className="rd-actions">
        {cursor && <Button onClick={()=>page('')}>{t('First page','Primeira página')}</Button>}
        {nextCursor && <Button onClick={()=>page(nextCursor)}>{t('Next','Seguinte')}</Button>}
      </div>
    </>}</Read>
  </>
}
