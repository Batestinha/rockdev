import type {DatabasePool} from '../database.js';

type Pending={start:()=>void;cancel:()=>void};
class MapReadBudget {
  private active=0;
  private waiting:Pending[]=[];
  async tryBackground<T>(read:()=>Promise<T>):Promise<{admitted:false}|{admitted:true;value:T}>{
    // Refinement never queues ahead of a camera read or consumes its last free slot.
    if(this.active||this.waiting.length)return {admitted:false};
    this.active++;
    try{return {admitted:true,value:await read()};}
    finally{this.active--;this.waiting.shift()?.start();}
  }
  async run<T>(read:()=>Promise<T>,signal?:AbortSignal):Promise<T> {
    signal?.throwIfAborted();
    if(this.active>=2) {
      if(this.waiting.length>=32)throw Object.assign(new Error('The map is busy. Please try again shortly.'),{statusCode:503});
      await new Promise<void>((resolve,reject)=>{
        const pending:Pending={start:()=>{signal?.removeEventListener('abort',pending.cancel);this.active++;resolve();},
          cancel:()=>{this.waiting=this.waiting.filter(p=>p!==pending);reject(signal?.reason??new Error('Map request cancelled'));}};
        this.waiting.push(pending);signal?.addEventListener('abort',pending.cancel,{once:true});
      });
    } else this.active++;
    try {signal?.throwIfAborted();return await read();}
    finally {this.active--;this.waiting.shift()?.start();}
  }
}
const budgets=new WeakMap<DatabasePool,MapReadBudget>();
// Candidate and coverage reads share two slots. No database connection is
// acquired by queued/abandoned camera requests; other feeds retain capacity.
export function budgetMapRead<T>(pool:DatabasePool,read:()=>Promise<T>,signal?:AbortSignal):Promise<T> {
  let budget=budgets.get(pool);if(!budget){budget=new MapReadBudget();budgets.set(pool,budget);}
  return budget.run(read,signal);
}
export function tryBudgetBackgroundMapRead<T>(pool:DatabasePool,read:()=>Promise<T>){
  let budget=budgets.get(pool);if(!budget){budget=new MapReadBudget();budgets.set(pool,budget);}
  return budget.tryBackground(read);
}

const overlayBudgets=new WeakMap<DatabasePool,MapReadBudget>();
// Native tiles arrive in bursts. Give them a separate bounded pair of slots so
// a newly visible dense land layer cannot queue every object/inspection read.
export function budgetOverlayRead<T>(pool:DatabasePool,read:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  let budget=overlayBudgets.get(pool);if(!budget){budget=new MapReadBudget();overlayBudgets.set(pool,budget);}
  return budget.run(read,signal);
}
