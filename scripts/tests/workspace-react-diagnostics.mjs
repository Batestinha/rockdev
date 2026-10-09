// Optional synthetic-browser diagnostics only. No provider access or production
// application/library files are modified; transformed bundles are diagnostic.
export function instrumentReactNestedUpdates(code){
  const marker='function getRootForUpdatedFiber(sourceFiber) {';
  if(code.split(marker).length!==2)throw Error('The diagnostic React boundary changed');
  return code.replace(marker,marker+`
    if (nestedUpdateCount >= 30 && typeof window !== 'undefined') {
      const log = window.workspaceNestedReactUpdates ||= [];
      if (log.at(-1)?.depth !== nestedUpdateCount) {
        const ids = window.workspaceNestedReactIdentities ||= new WeakMap();
        const describe = value => {
          if (!value || typeof value !== 'object') return typeof value === 'function' ? 'function' : value;
          if (!ids.has(value)) ids.set(value, (window.workspaceNestedReactSequence = (window.workspaceNestedReactSequence || 0) + 1));
          return {identity: ids.get(value), ...(Array.isArray(value) ? {length:value.length} : {keys:Object.keys(value).slice(0,10)})};
        };
        let fiber = sourceFiber; const components = [];
        for (let ancestry = 0; fiber && ancestry < 40; ancestry++, fiber = fiber.return) {
          if (![0,11,15].includes(fiber.tag)) continue;
          const state = []; let hook = fiber.memoizedState, previous = fiber.alternate?.memoizedState, index = 0;
          while (hook && index < 700) {
            if (hook.queue) state.push({index, value:describe(hook.memoizedState), changed:!Object.is(hook.memoizedState,previous?.memoizedState), before:describe(previous?.memoizedState)});
            hook = hook.next; previous = previous?.next; index++;
          }
          if (components.length === 0 || index > 150) components.push({name:fiber.type?.name ?? fiber.type?.render?.name,hooks:index,state});
        }
        log.push({at:performance.now(),depth:nestedUpdateCount,components});if(log.length>30)log.shift();
      }
    }
  `);
}

export function installWorkspaceReactDiagnostics(){
  const commits=[],componentCommits=[],identities=new WeakMap();let sequence=0;
  const identity=value=>value&&typeof value==='object'?(identities.has(value)?identities.get(value):(identities.set(value,++sequence),sequence)):value;
  const describe=value=>{
    if(!value||typeof value!=='object')return typeof value==='function'?'function':value;
    if(Array.isArray(value))return {identity:identity(value),length:value.length,items:value.slice(0,3).map(item=>typeof item==='object'?Object.keys(item??{}).slice(0,6):item)};
    return {identity:identity(value),fields:Object.fromEntries(Object.entries(value).slice(0,12).map(([key,item])=>[key,item&&typeof item==='object'?identity(item):typeof item==='function'?'function':item]))};
  };
  window.workspaceReactCommits=commits;
  window.workspaceReactComponentCommits=componentCommits;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__={supportsFiber:true,inject:()=>1,onCommitFiberUnmount(){},onCommitFiberRoot(_id,root){
    const components=[];
    const visit=fiber=>{
      if(!fiber)return;
      if([0,11,15].includes(fiber.tag)&&fiber.memoizedState){
        let next=fiber.memoizedState,previous=fiber.alternate?.memoizedState,index=0;const changed=[];
        while(next&&index<1000){
          if(next.queue&&(!previous||!Object.is(next.memoizedState,previous.memoizedState)))changed.push({index,before:describe(previous?.memoizedState),after:describe(next.memoizedState)});
          next=next.next;previous=previous?.next;index++;
        }
        if(index>150&&changed.length){commits.push({at:performance.now(),name:fiber.type?.name,hooks:index,changed});if(commits.length>100)commits.shift();}
        if(changed.length&&components.length<80){
          let parent=fiber.return;const ancestry=[];
          while(parent&&ancestry.length<6){const name=typeof parent.type==='string'?parent.type:parent.type?.name??parent.type?.render?.name;if(name)ancestry.push(name);parent=parent.return;}
          components.push({name:fiber.type?.name??fiber.type?.render?.name,hooks:index,ancestry,changed});
        }
      }
      visit(fiber.child);visit(fiber.sibling);
    };visit(root.current);
    if(components.length){componentCommits.push({at:performance.now(),components});if(componentCommits.length>60)componentCommits.shift();}
  }};
}
