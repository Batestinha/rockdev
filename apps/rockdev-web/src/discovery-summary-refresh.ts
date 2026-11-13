type Progress={revision:string;delay:number};
/** Unchanged provisional results back off to ten minutes; a new revision resumes the short interval. */
export function discoverySummaryRetry(previous:Progress|undefined,revision:string):Progress{
  return {revision,delay:previous?.revision===revision?Math.min(previous.delay*2,600_000):30_000};
}
/** Visibility owns timers: hidden maps do no polling and resume once when shown. */
export function discoverySummaryTimer(load:()=>void,visibility:Pick<Document,'hidden'|'addEventListener'|'removeEventListener'>=document){
  let timer:ReturnType<typeof setTimeout>|undefined,stopped=false,finished=false;
  const clear=()=>{clearTimeout(timer);timer=undefined;};
  const schedule=(delay:number)=>{clear();if(!stopped&&!finished&&!visibility.hidden)timer=setTimeout(()=>{timer=undefined;load();},delay);};
  const changed=()=>{clear();if(!stopped&&!finished&&!visibility.hidden)load();};
  visibility.addEventListener('visibilitychange',changed);
  return {schedule,complete:()=>{finished=true;clear();},destroy:()=>{stopped=true;clear();visibility.removeEventListener('visibilitychange',changed);}};
}
