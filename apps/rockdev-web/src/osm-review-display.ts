import type {OsmCandidate} from '@topomare/rockdev-contracts';
export function osmReviewDisplay(review:Pick<NonNullable<OsmCandidate['review']>,'baseline'|'diffXml'>){
 const doc=new DOMParser().parseFromString(review.diffXml,'application/xml'),positions=new Map<number,[number,number]>();
 for(const item of review.baseline)if(item.type==='node')positions.set(item.id,[item.lon,item.lat]);
 for(const item of Array.from(doc.getElementsByTagName('node')))positions.set(Number(item.getAttribute('id')),[Number(item.getAttribute('lon')),Number(item.getAttribute('lat'))]);
 const rows:Array<{key:string;object:string;field:string;before:string;after:string}>=[],paths:[number,number][][]=[];
 for(const type of ['node','way','relation'])for(const element of Array.from(doc.getElementsByTagName(type))){
  const id=Number(element.getAttribute('id')),before=review.baseline.find(e=>e.type===type&&e.id===id),after=Object.fromEntries(Array.from(element.getElementsByTagName('tag')).map(t=>[t.getAttribute('k')!,t.getAttribute('v')!]));
  const keys=new Set([...Object.keys(before?.tags??{}),...Object.keys(after)]);
  for(const key of keys)if((before?.tags?.[key]??'')!==(after[key]??''))rows.push({key:`${type}:${id}:${key}`,object:`${type} ${id<0?'new':id}`,field:key,before:before?.tags?.[key]??'—',after:after[key]??'—'});
  if(type==='relation'&&before?.type==='relation')rows.push({key:`relation:${id}:members`,object:`relation ${id}`,field:'Members in route order',before:before.members.map(m=>`${m.type} ${m.ref} (${m.role})`).join(', '),after:Array.from(element.getElementsByTagName('member')).map(m=>`${m.getAttribute('type')} ${m.getAttribute('ref')} (${m.getAttribute('role')})`).join(', ')});
  if(type==='way')paths.push(Array.from(element.getElementsByTagName('nd')).map(n=>positions.get(Number(n.getAttribute('ref')))).filter((p):p is [number,number]=>!!p));
 }
 return {rows,paths,createdNodes:Array.from(doc.getElementsByTagName('node')).filter(n=>Number(n.getAttribute('id'))<0).length};
}
