import {useEffect,useState} from 'react';
import {z} from 'zod';
import {readImports} from './imports-api.js';

export function useImportData<S extends z.ZodTypeAny>(path:string|undefined,schema:S,refresh=0) {
  const [state,setState]=useState<{path:string;data?:z.output<S>;error?:Error}>();
  useEffect(()=>{
    if(!path)return;
    const controller=new AbortController();
    void readImports(path,schema,{signal:controller.signal}).then(data=>{if(!controller.signal.aborted)setState({path,data});})
      .catch((error:Error)=>{if(!controller.signal.aborted)setState({path,error});});
    return ()=>controller.abort();
  },[path,schema,refresh]);
  return path&&state?.path===path?state:undefined;
}
