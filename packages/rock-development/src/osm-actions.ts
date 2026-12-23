import type {Account,Capabilities,Detail,Section,Selection} from './osm-contracts.js'

export const bundles = '/v2/rockdev/osm/contributions'
export const points = '/v1/rockdev/osm/candidates'
export function sectionRef({metadata:{segmentId,revision}}:Section) {
  return {segmentId,revision}
}

export function matches(item:Selection,data:Detail) {
  if (item.id!==data.id) return false
  if (data.review?.origin && data.review.origin!==data.origin) return false
  if (data.publishedObject?.origin && data.publishedObject.origin!==data.origin) return false
  if (item.kind==='POINT') return !!data.feature && (!data.review || !!data.review.input)
  return (item.kind==='PATH_BUNDLE' ? !!data.sections : !!data.request) && (!data.review || !!data.review.comment)
}

export function connected(account:Account,origin:string) {
  return account.accountMode==='SHARED' && account.connected && account.configured &&
    account.origin===origin && !!account.osmUserId && account.displayName!==undefined
}

export type Action = 'prepare'|'request-changes'|'approve'|'publish'|'reconcile'
export function allowed(data:Detail,caps:Capabilities,permissions:string[]):Action[] {
  if (data.origin!==caps.origin) return []
  const actions:Action[]=[]
  const ready = !!data.review?.diffXml.trim() && /^[a-f0-9]{64}$/.test(data.review.approvalSha256)
  if (caps.canReview && permissions.includes('rockdev.osm.review') &&
    ['READY','APPROVED','NEEDS_EVIDENCE','CHANGES_REQUESTED'].includes(data.state)) {
    if (data.state==='READY' && ready) actions.push('approve')
    actions.push('prepare','request-changes')
  }
  if (ready && caps.canPublish && permissions.includes('rockdev.osm.publish')) {
    if (data.state==='APPROVED' && caps.publishingEnabled) actions.push('publish')
    // Recovering a previous upload is independent of permission to start new uploads.
    if (['PUBLISHING','UNCERTAIN'].includes(data.state)) actions.push('reconcile')
  }
  return actions
}

export function reviewBody(data:Detail,action:Action,text:string,confirmed:boolean,targetId:string) {
  const expectedRevision=data.revision
  const value=text.trim()
  if (action==='request-changes') return value && value.length<=2000 ? {expectedRevision,message:value} : null
  if (!confirmed) return null
  if (action==='prepare') {
    if (value.length<10 || value.length>255) return null
    const base={expectedRevision,comment:value,publicRelease:true}
    if (!data.feature) return base
    const type=data.feature.preset==='PATH'?'way':'node'
    if (targetId && (!/^[1-9]\d*$/.test(targetId)||!Number.isSafeInteger(Number(targetId)))) return null
    const target=targetId?{type,id:Number(targetId)}:null
    const linked=data.publishedObject
    if (linked && (linked.id!==target?.id || linked.type!==type)) return null
    const input=data.review?.input
    return {...base,target,tagChanges:input?.tagChanges??{},junctions:target?[]:input?.junctions??[]}
  }
  const approvalSha256=data.review?.approvalSha256
  if (!approvalSha256 || !/^[a-f0-9]{64}$/.test(approvalSha256) || !data.review?.diffXml.trim()) return null
  return {expectedRevision,approvalSha256}
}
