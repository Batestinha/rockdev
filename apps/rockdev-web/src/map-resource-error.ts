/** Safe categories only. Never retain a provider URL, response body or raw error. */
import type {SafeImageryDiagnostics} from './imagery-tile-diagnostics.js';
export type MapFailureKind='NETWORK'|'HTTP'|'AUTH'|'QUOTA'|'INVALID_RANGE'|'DECODE'|'BUDGET'|'OFFLINE_MISS'|'TIMEOUT'|'ABORT'|'UNSUPPORTED';
export class MapResourceError extends Error {
  constructor(readonly kind:MapFailureKind,readonly status?:number,readonly retryAfterMs?:number,readonly tileDiagnostics?:SafeImageryDiagnostics){super(`Map resource: ${kind}${status===undefined?'':` (${status})`}`);this.name='MapResourceError';}
}
export function mapRetryAfter(value:string|null,now=Date.now()){
  if(!value)return undefined;
  const delay=/^\d+$/u.test(value)?Number(value)*1000:Date.parse(value)-now;
  return Number.isFinite(delay)&&delay>=0?Math.min(delay,86400000):undefined;
}
export function httpMapError(status:number){return new MapResourceError(status===401||status===403?'AUTH':status===429?'QUOTA':'HTTP',status);}
export function safeMapError(error:unknown):MapResourceError {
  if(error instanceof MapResourceError)return error;
  if(error&&typeof error==='object'){
    const value=error as {name?:unknown;statusCode?:unknown;status?:unknown};
    if(value.name==='AbortError')return new MapResourceError('ABORT');
    const status=value.statusCode??value.status;
    if(typeof status==='number'&&Number.isInteger(status)&&status>=400&&status<=599)return httpMapError(status);
  }
  return new MapResourceError('NETWORK');
}
export const transientMapError=(error:unknown)=>{
  const safe=safeMapError(error);return safe.kind==='NETWORK'||safe.kind==='TIMEOUT'||
    safe.kind==='HTTP'&&safe.status!==undefined&&safe.status>=500;
};
export function abortMapRequest(signal?:AbortSignal){if(signal?.aborted)throw new DOMException('Map request cancelled','AbortError');}
export function mapWithAbort<T>(work:Promise<T>,signal:AbortSignal):Promise<T>{
  return new Promise((resolve,reject)=>{
    const abort=()=>{signal.removeEventListener('abort',abort);reject(new DOMException('Map request cancelled','AbortError'));};
    signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort();
    work.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
  });
}
export function mapRetryDelay(ms:number,signal:AbortSignal){
  abortMapRequest(signal);
  return new Promise<void>((resolve,reject)=>{
    const abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(new DOMException('Map request cancelled','AbortError'));};
    const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},ms);
    signal.addEventListener('abort',abort,{once:true});
  });
}
