import {spawn,type ChildProcess} from 'node:child_process';
// Host policy owns crash/reboot recovery. Exit 75 is reserved for a verified
// geographic catalog change and recreates only this API's in-memory services.
let child:ChildProcess|undefined,stopping=false,timer:ReturnType<typeof setTimeout>|undefined;
function start(){
 child=spawn(process.execPath,[new URL('./main.js',import.meta.url).pathname],{stdio:'inherit',env:process.env});
 child.once('error',()=>{process.exitCode=1;});
 child.once('exit',code=>{child=undefined;if(code===75&&!stopping)timer=setTimeout(start,1000);else process.exitCode=stopping?0:code??1;});
}
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{stopping=true;clearTimeout(timer);child?.kill(signal);});
start();
