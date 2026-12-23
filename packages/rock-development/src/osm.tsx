import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button, Checkbox, Input, TextArea} from '@topomare/ui'
import {ArrowLeft, ExternalLink, Plus, RefreshCw} from 'lucide-react'
import type {Context} from '@rock/contract'
import {can, kindName, Query, Read, Row, useSave} from './common.js'
import {link} from './records.js'
import {outline} from './trail.js'
import {account,candidates,capabilities,currentSection,detail,network,summaries,type Account,type Capabilities,type Detail,type Section,type Selection} from './osm-contracts.js'
import {allowed,bundles,connected,matches,points,reviewBody,sectionRef,type Action} from './osm-actions.js'

function Unavailable({ctx}:{ctx:Context}) {
  return <AdwaitaStatusPage title={ctx.t('Contribution data unavailable','Dados da contribuição indisponíveis')}/>
}

function PathPreview({ctx,section}:{ctx:Context;section:Section}) {
  const {t}=ctx
  const lines=outline({type:'LineString',coordinates:section.coordinates})
  const endpoints=[section.coordinates[0]!,section.coordinates.at(-1)!]
  return <>
    <svg viewBox="0 0 320 160" className="rd-trail" role="img" aria-label={t('Path, north up','Caminho, norte para cima')}>
      {lines.map(line=><polyline key={line} points={line} fill="none" stroke="currentColor" strokeWidth="3"/>)}
    </svg>
    <p>{endpoints.map(([lon,lat])=>lat+', '+lon).join(' → ')}</p>
    <small>{section.metadata.segmentId} · v{section.metadata.revision}</small>
    {section.metadata.sources?.map((source,i)=><small key={i}>{source.sourceId} · {source.edition}</small>)}
  </>
}

function SectionInfo({ctx,refValue}:{ctx:Context;refValue:ReturnType<typeof sectionRef>}) {
  const {t}=ctx
  const [expanded,show]=useState(false)
  return <details className="rd-pad" onToggle={e=>show(e.currentTarget.open)}>
    <summary>{t('Section','Troço')} · v{refValue.revision} · {refValue.segmentId}</summary>
    {expanded && <Read<unknown> ctx={ctx} path={'/v1/rockdev/path-network/'+refValue.segmentId}>{raw=>{
      const section=currentSection.safeParse(raw).data
      if (!section || section.metadata.segmentId!==refValue.segmentId) return <Unavailable ctx={ctx}/>
      if (section.metadata.revision!==refValue.revision || section.children.length) {
        return <p>{t('This section changed. Select the current sections in a new proposal.',
          'Este troço mudou. Escolha os troços atuais numa nova proposta.')}</p>
      }
      return <PathPreview section={section} ctx={ctx}/>
    }}</Read>}
  </details>
}

function Proposal({ctx,open,back}:{ctx:Context;open:(item:Selection)=>void;back:()=>void}) {
  const {t}=ctx
  const [q,search]=useState('')
  const [cursor,page]=useState('')
  const [chosen,select]=useState<{section:Section;title:string}>()
  const {send,busy,alert}=useSave(ctx)
  const query=new URLSearchParams({search:q,limit:'30',...(cursor?{cursor}:{})})
  if (chosen) {
    const {section,title}=chosen
    const values={sections:[sectionRef(section)]}
    return <Group title={title}>
      <div className="rd-pad">
        <PathPreview ctx={ctx} section={section}/>
        <p>{t('This creates a proposal for review. Connected sections may be included in the preview.',
          'A proposta segue para revisão. A pré-visualização pode incluir troços ligados.')}</p>
        {alert}
        <div className="rd-actions">
          <Button disabled={busy} onClick={()=>select(undefined)}>{t('Back','Voltar')}</Button>
          <Button variant="primary" busy={busy} onClick={()=>{
            if (!can(ctx,'curate')) return
            void send(bundles,values,mutationId=>({...values,mutationId}),result=>{
              const data=detail.parse(result)
              if (!data.sections) throw Error()
              open({id:data.id,kind:'PATH_BUNDLE',title})
            })
          }}>{t('Create proposal','Criar proposta')}</Button>
        </div>
      </div>
    </Group>
  }
  return <>
    <div><Button icon={<ArrowLeft/>} onClick={back}>{t('Contributions','Contribuições')}</Button></div>
    <Query ctx={ctx} text={q} search={text=>{search(text);page('')}}/>
    <Read<unknown> ctx={ctx} path={'/v1/rockdev/path-network?'+query}>{raw=>{
      const parsed=network.safeParse(raw)
      if (!parsed.success) return <Unavailable ctx={ctx}/>
      const {sections,nextCursor,owners}=parsed.data
      return <>
        <Group title={t('Choose a path section','Escolher um troço')}>
          {sections.map(section=>{
            const {segmentId,attributes,revision}=section.metadata
            const title=attributes.realName || attributes.tags?.name || owners?.[segmentId]?.[0]?.name || t('Unnamed section','Troço sem nome')
            return <Row key={segmentId} title={title} open={()=>select({section,title})}
              subtitle={[attributes.highway,[...section.coordinates[0]!].reverse().join(', '),'v'+revision].filter(Boolean).join(' · ')}/>
          })}
          {!sections.length && <p className="rd-pad">{t('No sections found','Sem troços encontrados')}</p>}
        </Group>
        <div className="rd-actions">
          {cursor && <Button onClick={()=>page('')}>{t('First page','Primeira página')}</Button>}
          {nextCursor && <Button onClick={()=>page(nextCursor)}>{t('Next','Seguinte')}</Button>}
        </div>
      </>
    }}</Read>
  </>
}

function Preview({ctx,data}:{ctx:Context;data:Detail}) {
  const {t}=ctx
  const {review,request,feature}=data
  return <>
    {data.sections?.map(ref=><SectionInfo key={ref.segmentId} refValue={ref} ctx={ctx}/>)}
    {(request?.sources ?? feature?.metadata?.sources)?.map((source,i)=><Row key={i} title={source.sourceId} subtitle={source.edition}/>)}
    {feature && <Row title={kindName(feature.preset,t)} subtitle={[...feature.coordinates[0]!].reverse().join(', ')}/>}
    {request && <div className="rd-pad">
      <strong>{request.kind==='DELETE'?t('Delete','Eliminar'):t('Modify','Alterar')} · {request.element.type} {request.element.id}</strong>
      <p>{request.notes}</p>
      {Object.entries(request.tagChanges).map(([key,value])=><small key={key}>{key} → {value??t('Remove','Remover')}</small>)}
    </div>}
    {data.issues.map((issue,i)=><Row key={i} title={issue}/>)}
    {review && <div className="rd-pad">
      <strong>{review.comment ?? review.input?.comment}</strong>
      <small>{new Date(review.fetchedAt).toLocaleString(ctx.lang)} · SHA-256 {review.approvalSha256}</small>
      {review.sections && <p>{t('Sections in preview','Troços na pré-visualização')} · {review.sections.length}</p>}
      {review.sourceRegistry.map((source,i)=><small key={i}>{source.sourceId} · {source.edition} · {source.permissionReference}</small>)}
      <label>{t('OpenStreetMap changes (XML)','Alterações no OpenStreetMap (XML)')}
        <TextArea readOnly rows={9} value={review.diffXml}/>
      </label>
    </div>}
  </>
}

interface ReviewProps {ctx:Context;item:Selection;data:Detail;caps:Capabilities;reload:()=>void}
function Actions({ctx,data,item,caps,reload}:ReviewProps) {
  const {t}=ctx
  const [action,choose]=useState<Action>()
  const [text,write]=useState('')
  const [confirmed,confirm]=useState(false)
  const [target,setTarget]=useState(String(data.publishedObject?.id??data.review?.input?.target?.id??''))
  const {send,busy,alert}=useSave(ctx)
  const options=allowed(data,caps,ctx.access.actions)
  if (alert && (action==='publish' || action==='reconcile')) return <div className="rd-stack">
    {alert}
    <p>{t('Refresh the contribution to check the upload status before continuing.',
      'Atualize a contribuição para verificar o estado do envio antes de continuar.')}</p>
    <div><Button icon={<RefreshCw/>} onClick={reload}>{t('Check status','Verificar estado')}</Button></div>
  </div>
  const labels:Record<Action,string>={
    prepare:t('Prepare preview','Preparar pré-visualização'),approve:t('Approve','Aprovar'),
    'request-changes':t('Request changes','Pedir alterações'),
    publish:t('Publish to OpenStreetMap','Publicar no OpenStreetMap'),
    reconcile:t('Reconcile upload','Reconciliar envio')
  }
  if (!options.length) return null
  if (!action || !options.includes(action)) return <div className="rd-actions">
    {options.map(key=><Button key={key} onClick={()=>{choose(key);write('');confirm(false)}}>{labels[key]}</Button>)}
  </div>
  const body=reviewBody(data,action,text,confirmed,target)
  const external=action==='publish'||action==='reconcile'
  function form(shared?:Account) {
    if (!action) return null
    return <Group title={labels[action]}>
      <div className="rd-pad" data-unsaved={!!text || confirmed}>
        {shared && <strong>{shared.displayName} #{shared.osmUserId} · {data.origin}</strong>}
        {action==='prepare' && <>
          <label>{t('Public changeset comment (10–255 characters)','Comentário público do conjunto de alterações (10–255 caracteres)')}
            <TextArea rows={3} value={text} maxLength={255} onChange={e=>{write(e.target.value);confirm(false)}}/>
          </label>
          {data.feature && <label>{data.feature.preset==='PATH'?t('Existing OSM way ID','ID da linha OSM existente'):t('Existing OSM node ID','ID do nó OSM existente')}
            <Input value={target} inputMode="numeric" readOnly={!!data.publishedObject} onChange={e=>{setTarget(e.target.value);confirm(false)}}/>
            <small>{t('Leave empty only for a new object. Check for duplicates first.','Deixe vazio apenas para um objeto novo. Verifique se já existe.')}</small>
          </label>}
          <Checkbox checked={confirmed} onChange={e=>confirm(e.target.checked)}>
            {t('I checked that the sources and data may be shared publicly.','Confirmei que as fontes e os dados podem ser divulgados publicamente.')}
          </Checkbox>
        </>}
        {action==='request-changes' && <label>{t('What needs to change?','O que é preciso alterar?')}
          <TextArea rows={4} maxLength={2000} value={text} onChange={e=>write(e.target.value)}/>
        </label>}
        {(external || action==='approve') && <Checkbox checked={confirmed} onChange={e=>confirm(e.target.checked)}>
          {action==='publish'?t('I reviewed the XML and want to publish these changes publicly now.','Revi o XML e quero publicar estas alterações agora.'):
            action==='reconcile'?t('Check the previous upload and close its changeset if verified.','Verificar o envio anterior e fechar o conjunto de alterações se for confirmado.'):
            t('I reviewed the exact changes above and approve this revision.','Revi as alterações acima e aprovo esta versão.')}
        </Checkbox>}
        {alert}
        <div className="rd-actions">
          <Button disabled={busy} onClick={()=>choose(undefined)}>{t('Cancel','Cancelar')}</Button>
          <Button variant="primary" disabled={!body} busy={busy} onClick={()=>{
            if (!body || !options.includes(action) || (external && (!shared || !connected(shared,caps.origin)))) return
            const path=(item.kind==='POINT'?points:bundles)+'/'+item.id+'/'+action
            confirm(false)
            void send(path,body,()=>body,reload)
          }}>{labels[action]}</Button>
        </div>
      </div>
    </Group>
  }
  if (!external) return form()
  return <Read<unknown> ctx={ctx} path="/v1/rockdev/osm/account">{raw=>{
    const status=account.safeParse(raw)
    if (!status.success || !connected(status.data,caps.origin)) return <>
      <p role="status">{t('The shared account is unavailable for this server. Contact your administrator.',
        'A conta partilhada está indisponível neste servidor. Contacte o administrador.')}</p>
      <div><Button onClick={()=>choose(undefined)}>{t('Cancel','Cancelar')}</Button></div>
    </>
    return form(status.data)
  }}</Read>
}

function Contribution({ctx,item,back}:{ctx:Context;item:Selection;back:()=>void}) {
  const {t}=ctx
  const [version,refresh]=useState(0)
  const reload=()=>refresh(n=>n+1)
  return <>
    <div className="rd-actions">
      <Button icon={<ArrowLeft/>} onClick={back}>{t('Contributions','Contribuições')}</Button>
      <Button icon={<RefreshCw/>} onClick={reload}>{t('Refresh','Atualizar')}</Button>
    </div>
    <Read<unknown> key={version} ctx={ctx} path={item.kind==='POINT'?points:bundles+'/'+item.id}>{raw=>{
      const data=item.kind==='POINT'?candidates.safeParse(raw).data?.find(v=>v.id===item.id):detail.safeParse(raw).data
      if (!data || !matches(item,data)) return <Unavailable ctx={ctx}/>
      return <>
        <Group title={item.title} description={data.origin}>
          <Row title={kindName(data.state,t)} subtitle={'v'+data.revision}
            end={data.changesetId && <Button href={data.origin+'/changeset/'+data.changesetId} target="_blank" rel="noopener noreferrer" icon={<ExternalLink/>}>#{data.changesetId}</Button>}/>
          <Preview ctx={ctx} data={data}/>
        </Group>
        <Read<unknown> ctx={ctx} path="/v1/rockdev/osm/capabilities">{value=>{
          const caps=capabilities.safeParse(value).data
          if (!caps || caps.origin!==data.origin) return <Unavailable ctx={ctx}/>
          return <>
            {!caps.publishingEnabled && <small>{t('Publishing is disabled.','A publicação está desativada.')}</small>}
            <Actions ctx={ctx} item={item} data={data} caps={caps} reload={reload}/>
          </>
        }}</Read>
      </>
    }}</Read>
  </>
}

export function Osm({ctx}:{ctx:Context}) {
  const {t,lang}=ctx
  const [view,set]=useState('all')
  const [item,open]=useState<Selection|null>()
  const back=()=>open(undefined)
  if (item) return <Contribution ctx={ctx} item={item} back={back}/>
  if (item===null && can(ctx,'curate')) return <Proposal ctx={ctx} open={open} back={back}/>
  return <>
    <div className="rd-actions">
      {can(ctx,'curate') && <Button icon={<Plus/>} variant="primary" onClick={()=>open(null)}>{t('Propose path','Propor caminho')}</Button>}
      {([['all',t('All','Tudo')],['mine',t('Mine','Minhas')],['review',t('Review','Rever')],['published',t('Published','Publicadas')]] as const).map(([key,title])=>
        <Button key={key} aria-pressed={key===view} variant={view===key?'tonal':'text'} onClick={()=>set(key)}>{title}</Button>)}
    </div>
    <Read<unknown> ctx={ctx} path={'/v3/rockdev/osm/contributions?view='+view}>{raw=>{
      const parsed=summaries.safeParse(raw)
      if (!parsed.success) return <Unavailable ctx={ctx}/>
      const {items,limited}=parsed.data
      return items.length ? <Group title={t('Contributions','Contribuições')} description={limited && t('Recent contributions only','Apenas contribuições recentes')}>
        {items.map(row=><Row key={row.id} title={row.title}
          subtitle={[kindName(row.state,t),row.verification && kindName(row.verification,t),new Date(row.updatedAt).toLocaleDateString(lang)].filter(Boolean).join(' · ')}
          end={<div className="rd-actions">
            {link(row.osmUrl) && <Button href={link(row.osmUrl)} icon={<ExternalLink/>} target="_blank" rel="noopener noreferrer" aria-label={'OpenStreetMap · '+row.title}/>}
            <Button aria-label={t('Open','Abrir')+' · '+row.title} onClick={()=>open(row)}>{t('Open','Abrir')}</Button>
          </div>}/>)}
      </Group> : <AdwaitaStatusPage title={t('No contributions','Sem contribuições')}/>
    }}</Read>
  </>
}
