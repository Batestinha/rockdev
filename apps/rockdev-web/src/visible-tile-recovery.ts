export type RecoverableTile={x:number;y:number;z:number};
export const tileIdentity=({x,y,z}:RecoverableTile)=>`${z}/${x}/${y}`;
type Pending={tile:RecoverableTile;attempt:number;retryAt:number;timer:ReturnType<typeof setTimeout>|undefined;running:boolean};
/** Retrying a precise tile is independent of scene admission and of successes
 * elsewhere. No interval, offscreen work, unbounded queue or auth retries. */
export class VisibleTileRecovery {
  private readonly pending=new Map<string,Pending>();
  private disposed=false;
  constructor(private readonly visible:(tile:RecoverableTile)=>boolean,
    private readonly retry:(tile:RecoverableTile)=>Promise<boolean>,private readonly recovered:(tile:RecoverableTile)=>void){}
  mark(tile:RecoverableTile,retryAfterMs=60000){
    if(this.disposed||!this.visible(tile))return;
    const key=tileIdentity(tile),existing=this.pending.get(key);
    if(existing?.timer!==undefined||existing?.running)return;
    if(!existing&&this.pending.size>=64)return;
    const record=existing??{tile,attempt:0,retryAt:0,timer:undefined,running:false};this.pending.set(key,record);
    const delay=Math.min(300000,Math.max(retryAfterMs,60000*2**Math.min(record.attempt,3)));
    record.retryAt=Date.now()+delay;
    record.timer=setTimeout(()=>{record.timer=undefined;void this.run(key,record);},delay);
  }
  private async run(key:string,record:Pending){
    if(this.disposed||!this.visible(record.tile)){this.clear(key);return;}
    record.running=true;let complete=false;
    try{complete=await this.retry(record.tile);}catch{/* The provider reports a bounded safe failure. */}
    finally{record.running=false;}
    if(this.disposed||this.pending.get(key)!==record)return;
    if(complete){this.clear(key);this.recovered(record.tile);}
    else {record.attempt++;this.mark(record.tile);}
  }
  clear(key:string){const record=this.pending.get(key);if(record?.timer!==undefined)clearTimeout(record.timer);this.pending.delete(key);}
  complete(key:string){if(!this.pending.get(key)?.running)this.clear(key);}
  refresh(){for(const [key,record] of this.pending)if(!this.visible(record.tile))this.clear(key);}
  snapshot(){return [...this.pending.values()].map(({tile,attempt,retryAt,running})=>({...tile,attempt,retryAt,running}));}
  destroy(){this.disposed=true;for(const key of this.pending.keys())this.clear(key);}
}
