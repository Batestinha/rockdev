export type ImportTab='climbs'|'proposals'|'history'|'evidence';
export interface ImportsLocation {
  archive?:true|undefined;archivePage?:string|undefined;
  source?:string|undefined; version?:string|undefined; proposal?:string|undefined; sector?:string|undefined;
  category?:string|undefined;section?:'processing'|'ready_for_review'|'reviewed'|undefined;proposalSector?:string|undefined;
  tab?:ImportTab|undefined; state?:'awaiting_review'|'approved'|'sent_back'|undefined; search?:string|undefined; offset?:number|undefined; page?:number|undefined;
}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const fields={source:'source',version:'sourceVersion',proposal:'proposal',sector:'sourceSector',archivePage:'archivePage'} as const;
export function readImportsLocation(url:URL):ImportsLocation {
  const q=url.searchParams, value:ImportsLocation={};
  for(const [key,param] of Object.entries(fields)) {
    const id=q.get(param);if(id&&uuid.test(id)) value[key as keyof typeof fields]=id;
  }
  if(q.get('sourceArchive')==='1'){
    value.archive=true;
    if(!value.source&&value.version)value.source=value.version;
  }
  const state=q.get('sourceState');
  if(state==='approved'||state==='sent_back')value.state=state;
  const tab=q.get('sourceTab');
  const category=q.get('sourceCategory'),section=q.get('sourceSection'),proposalSector=q.get('proposalSector');
  if(category&&(uuid.test(category)||category==='uncategorised'))value.category=category;
  if(section==='processing'||section==='ready_for_review'||section==='reviewed')value.section=section;
  if(proposalSector&&proposalSector.length<=200)value.proposalSector=proposalSector;
  if(tab==='proposals'||tab==='history'||tab==='evidence')value.tab=tab;
  else if(value.archive&&tab==='review')value.tab='proposals';
  if(q.get('sourceSearch'))value.search=q.get('sourceSearch')!.slice(0,200);
  for(const [key,param] of [['offset','sourceOffset'],['page','sourcePage']] as const) {
    const index=Number(q.get(param));if(Number.isSafeInteger(index)&&index>0&&index<2147483647)value[key]=index;
  }
  return value;
}
export function writeImportsLocation(url:URL,value:ImportsLocation={}) {
  if(value.archive)url.searchParams.set('sourceArchive','1');else url.searchParams.delete('sourceArchive');
  for(const [key,param] of Object.entries({...fields,category:'sourceCategory',section:'sourceSection',proposalSector:'proposalSector',tab:'sourceTab',state:'sourceState',search:'sourceSearch',offset:'sourceOffset',page:'sourcePage'})){
    const item=value[key as keyof ImportsLocation];
    if(item&&item!=='climbs')url.searchParams.set(param,String(item));else url.searchParams.delete(param);
  }
}
export function importPanelKey(value:ImportsLocation={}) {
  return 'task:imports'+(value.archive?'/archive':'')+(value.source?'/'+value.source:'')+(value.proposal?'/'+value.proposal:'');
}
