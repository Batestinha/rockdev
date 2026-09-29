/** Completed values only: in-flight requests must have their own bounded queue. */
export class MemoryBoundedCache<T> {
  private readonly entries=new Map<string,{value:T;bytes:number;until:number}>();
  private bytes=0;
  constructor(private readonly maximumBytes:number,private readonly maximumEntries:number,
    private readonly lifetimeMs=300000){}
  get retainedBytes(){return this.bytes;}
  get size(){return this.entries.size;}
  private remove(key:string){
    const entry=this.entries.get(key);
    if(entry){this.bytes-=entry.bytes;this.entries.delete(key);}
  }
  private expire(){
    const now=Date.now();
    for(const [key,entry] of this.entries)if(entry.until<=now)this.remove(key);
  }
  get(key:string):T|undefined {
    this.expire();
    const entry=this.entries.get(key);if(!entry)return undefined;
    this.entries.delete(key);this.entries.set(key,entry);
    return entry.value;
  }
  set(key:string,value:T,bytes:number){
    this.expire();this.remove(key);
    // A large result can still be served without retaining it between requests.
    if(!Number.isSafeInteger(bytes)||bytes<=0||bytes>this.maximumBytes)return;
    this.entries.set(key,{value,bytes,until:Date.now()+this.lifetimeMs});this.bytes+=bytes;
    while(this.bytes>this.maximumBytes||this.entries.size>this.maximumEntries)
      this.remove(this.entries.keys().next().value!);
  }
}
