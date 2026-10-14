import {constants,openSync,readSync,closeSync} from 'node:fs';
/** Cooperative host-pressure gate; cgroup rate limits and the host emergency
 * guard remain authoritative. No decision grants another scheduler slot. */
export class PipelineIoGate {
  private nextSample=0;
  private downloadHeld=false;
  private bulkHeld=false;
  private recovery=0;
  private valid=false;
  private expires=0;
  constructor(private readonly controlPath=process.env.ROCKDEV_PIPELINE_CONTROL,
    private readonly now=()=>Date.now(),private readonly read=(path:string)=>{
      const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW);
      try{const bytes=Buffer.alloc(4097),size=readSync(fd,bytes,0,bytes.length,0);if(size>4096)throw Error('Oversized I/O telemetry');return bytes.subarray(0,size).toString('utf8');}
      finally{closeSync(fd);}
    }){}
  allowed(kind:'download'|'bulk'):boolean{
    const now=this.now();
    if(now>=this.nextSample){
      this.nextSample=now+5000;
      try{
        if(this.controlPath){
          const control=JSON.parse(this.read(this.controlPath));
          if(!Number.isFinite(control.expiresAtMs)||control.expiresAtMs<now||control.expiresAtMs>now+30000||
            typeof control.downloadAllowed!=='boolean'||typeof control.bulkAllowed!=='boolean')throw Error('Invalid I/O telemetry');
          this.downloadHeld=!control.downloadAllowed;this.bulkHeld=!control.bulkAllowed;this.expires=control.expiresAtMs;
        }else{
          const match=/^full avg10=(\d+(?:\.\d+)?) /mu.exec(this.read('/proc/pressure/io'));
          const pressure=Number(match?.[1]);if(!match||!Number.isFinite(pressure)||pressure<0||pressure>100)throw Error('Missing I/O pressure');
          if(pressure>=5)this.downloadHeld=true;
          if(pressure>=10)this.bulkHeld=true;
          this.recovery=pressure<=2?this.recovery+1:0;
          if(this.recovery>=4){this.downloadHeld=false;this.bulkHeld=false;}
          this.expires=now+10000;
        }
        this.valid=true;
      }catch{this.valid=false;this.downloadHeld=true;this.bulkHeld=true;this.recovery=0;}
    }
    return this.valid&&now<=this.expires&&!(kind==='download'?this.downloadHeld:this.bulkHeld);
  }
}
export class PipelineYield extends Error {readonly code='work_yield';constructor(){super('Cooperative pipeline checkpoint');}}
