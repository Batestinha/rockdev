import type {Pool,PoolClient,Notification} from 'pg';

/** Notifications are hints after commit. Durable claim/retry state and polling
 * remain authoritative, including across a listener disconnect. */
export class DrawpileWorkerWake {
  private client:PoolClient|undefined;
  private pending=false;
  private closed=false;
  private nextConnectAt=0;
  private resolve:(()=>void)|undefined;
  constructor(private readonly pool:Pool,private readonly fallbackMs:number,
    private readonly onListenerError:(error:unknown)=>void){}

  signal=()=>{this.pending=true;this.resolve?.();};
  beginCycle(){this.pending=false;}

  async listen(){
    if(this.closed||this.client||Date.now()<this.nextConnectAt)return;
    this.nextConnectAt=Date.now()+this.fallbackMs;
    let client:PoolClient|undefined;
    try{
      client=await this.pool.connect();
      client.on('error',this.listenerError);
      client.on('notification',this.notification);
      await client.query('LISTEN rockdev_drawpile_work');
      if(this.closed){this.release(client);return;}
      this.client=client;
    }catch(error){if(client)this.release(client);this.onListenerError(error);}
  }
  private notification=(event:Notification)=>{if(event.channel==='rockdev_drawpile_work')this.signal();};
  private listenerError=(error:Error)=>{
    const client=this.client;this.client=undefined;
    if(client)this.release(client);
    this.nextConnectAt=Date.now()+this.fallbackMs;this.onListenerError(error);this.signal();
  };
  private release(client:PoolClient){
    client.removeListener('notification',this.notification);client.removeListener('error',this.listenerError);client.release(true);
  }
  async wait(){
    await this.listen();
    if(this.closed||this.pending)return;
    await new Promise<void>(resolve=>{
      const finish=()=>{clearTimeout(timer);this.resolve=undefined;resolve();};
      const timer=setTimeout(finish,this.fallbackMs);this.resolve=finish;
      // An event during listener setup or before this wait cannot be lost.
      if(this.closed||this.pending)finish();
    });
  }
  close(){this.closed=true;this.signal();const client=this.client;this.client=undefined;if(client)this.release(client);}
}
