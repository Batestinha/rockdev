import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import type {Context} from '@rock/contract'
import {Browse, can, Row, useSave, type Node} from './common.js'
import {segment} from './records.js'

export interface Candidate {
  candidateId: string
  candidateKind: string
  status: string
  score: number
  superseded?: boolean
  excluded: boolean
  observationRevision: number
  location: {coordinates: [number,number]}
  reviewFlags: string[]
  sourceSummaries?: {label:string}[]
  reviewedPlaceId: string | null
}

type Choice = 'create' | 'dismiss'
type Receipt = {place:{placeId:string}} | {outcome:'BUSTED'}

export function Review({ctx, data}: {ctx:Context;data:Candidate}) {
  const {t, navigate} = ctx
  const [choice,choose] = useState<Choice>()
  const [sector,pick] = useState<Node>()
  const [name,set] = useState('')
  const [receipt,finish] = useState<Receipt>()
  const {send,busy,alert} = useSave(ctx)
  const cliff = data.candidateKind === 'POTENTIAL_CLIFF'
  const direct = cliff || ['BOULDER','CLIMBING_FEATURE'].includes(data.candidateKind)
  const id = segment(data.candidateId)
  if (!id || data.excluded || data.superseded || data.status !== 'UNREVIEWED' || !can(ctx,'location.create')) return null
  const label = cliff ? t('Create cliff','Criar falésia') : t('Create boulder','Criar bloco')
  if (receipt) return 'place' in receipt ?
    <Group><Row title={t('Open new place','Abrir novo local')} open={()=>navigate(can(ctx,'curate')?'edit':'explore',{selected:receipt.place.placeId})}/></Group> :
    <p role="status">{t('Opportunity dismissed','Oportunidade descartada')}</p>
  if (!choice) return <div className="rd-actions">
    {direct && <Button onClick={()=>choose('create')}>{label}</Button>}
    <Button onClick={()=>choose('dismiss')}>{t('Dismiss opportunity…','Descartar oportunidade…')}</Button>
  </div>
  const create = choice === 'create'
  const valid = !create || (!!name.trim() && (!cliff || !!sector?.placeId))
  function confirm() {
    if (!valid) return
    const body = {expectedObservationRevision:data.observationRevision,
      ...(create ? {name:name.trim(),lifecycle:'DEVELOPMENT_STARTED',parentId:sector?.placeId} : {outcome:'BUSTED'})}
    void send<Receipt>('/v7/rockdev/detector/candidates/'+id+'/review',body,requestId=>({...body,requestId}),finish)
  }
  return <div className="rd-stack" data-unsaved={!!name || !!sector}>
    {create ? <>
      <p>{t('The new place will use these coordinates and may be public.',
        'O novo local terá estas coordenadas e poderá ser público.')}</p>
      <label>{t('Name','Nome')}<Input disabled={busy} value={name} onChange={e=>set(e.target.value)} maxLength={240}/></label>
      {cliff && (sector ? <Group><Row title={sector.name} end={<Button disabled={busy} onClick={()=>pick(undefined)}>{t('Change','Alterar')}</Button>}/></Group> :
        <Browse ctx={ctx} title={t('Choose a sector','Escolher setor')} kinds={['SECTOR']} pick={pick}/>)}
    </> : <p>{t('This closes the opportunity without creating a place.', 'A oportunidade será encerrada sem criar um local.')}</p>}
    {alert}
    <div className="rd-actions">
      <Button disabled={busy} onClick={()=>{choose(undefined);set('');pick(undefined)}}>{t('Cancel','Cancelar')}</Button>
      <Button busy={busy} disabled={!valid} variant="primary" destructive={!create} onClick={confirm}>
        {create ? label : t('Dismiss','Descartar')}
      </Button>
    </div>
  </div>
}
