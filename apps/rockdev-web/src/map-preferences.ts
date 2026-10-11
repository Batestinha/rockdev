import {DEFAULT_ROCKDEV_POI_CATEGORIES,ROCKDEV_POI_CATEGORIES,RockdevMapPreferencesPatchSchema,
  RockdevMapPreferencesSchema,type RockdevMapPreferences,type RockdevMapPreferencesPatch,type RockdevPoiCategory} from '@topomare/rockdev-contracts';

/** Individual mutation keys prevent concurrent tabs from replacing each other's queues. */
export class MapPreferenceQueue {
  private readonly prefix:string;
  constructor(readonly actorId:string,private readonly storage:Storage){this.prefix=`rockdev-map-preferences-v1:${actorId}:`;}
  pending():RockdevMapPreferencesPatch[]{
    const entries:{key:string;command:RockdevMapPreferencesPatch}[]=[];
    for(let i=0;i<this.storage.length;i++){
      const key=this.storage.key(i);if(!key?.startsWith(this.prefix+'edit:'))continue;
      try{const command=RockdevMapPreferencesPatchSchema.parse(JSON.parse(this.storage.getItem(key)!));entries.push({key,command});}catch{/* Invalid entries cannot issue commands. */}
    }
    return entries.sort((a,b)=>a.key.localeCompare(b.key)).map(entry=>entry.command);
  }
  categories():RockdevPoiCategory[]{
    let selected:readonly RockdevPoiCategory[]=DEFAULT_ROCKDEV_POI_CATEGORIES;
    try{const saved=RockdevMapPreferencesSchema.parse(JSON.parse(this.storage.getItem(this.prefix+'current')!));
      if(saved.actorId===this.actorId)selected=saved.categories;}catch{/* Fresh actor. */}
    const values=new Map(ROCKDEV_POI_CATEGORIES.map(category=>[category,selected.includes(category)]));
    for(const command of this.pending())for(const [category,enabled] of Object.entries(command.categories))values.set(category as RockdevPoiCategory,enabled);
    return ROCKDEV_POI_CATEGORIES.filter(category=>values.get(category));
  }
  change(category:RockdevPoiCategory,enabled:boolean){
    if(this.pending().length>=1000)throw Error('Reconnect to synchronize pending map preferences');
    const command=RockdevMapPreferencesPatchSchema.parse({mutationId:crypto.randomUUID(),categories:{[category]:enabled}});
    // Order rapid edits, including edits after a clock adjustment or another tab's edit.
    let sequence=Date.now();
    for(let i=0;i<this.storage.length;i++){
      const key=this.storage.key(i);if(!key?.startsWith(this.prefix+'edit:'))continue;
      const previous=Number(key.slice((this.prefix+'edit:').length).split(':')[0]);
      if(Number.isSafeInteger(previous))sequence=Math.max(sequence,previous+1);
    }
    this.storage.setItem(`${this.prefix}edit:${String(sequence).padStart(16,'0')}:${command.mutationId}`,JSON.stringify(command));
  }
  accept(input:unknown,mutationId?:string){
    const response:RockdevMapPreferences=RockdevMapPreferencesSchema.parse(input);
    if(response.actorId!==this.actorId)throw Error('Map preferences belong to a different account');
    this.storage.setItem(this.prefix+'current',JSON.stringify(response));
    if(mutationId)for(let i=this.storage.length-1;i>=0;i--){const key=this.storage.key(i);
      if(key?.startsWith(this.prefix+'edit:')&&key.endsWith(':'+mutationId))this.storage.removeItem(key);}
  }
}
