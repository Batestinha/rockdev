// Deliver a bounded stream of real browser mouse commands on a wall-clock
// cadence. A browser acknowledgement must not delay the next physical sample.
// Every acknowledgement is still awaited before releasing the mouse button.
export async function dispatchPointerStream(move,points,{intervalMs=1000/60,now=()=>performance.now(),
  sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  const started=now(),pending=[],lateness=[],acknowledgements=[],sent=[];let failure;
  try{
    for(let index=0;index<points.length;index++){
      const due=started+(index+1)*intervalMs,remaining=due-now();
      if(remaining>0)await sleep(remaining);
      const dispatched=now();lateness.push(Math.max(0,dispatched-due));
      sent.push({x:points[index][0],y:points[index][1],epochMs:performance.timeOrigin+due,dispatchedEpochMs:performance.timeOrigin+dispatched});
      pending.push(Promise.resolve(move(...points[index])).then(()=>{
        acknowledgements.push(now()-dispatched);
      },error=>{failure??=error;}));
    }
  }finally{await Promise.all(pending);}
  if(failure)throw failure;
  return {lateness,acknowledgements,sent};
}
