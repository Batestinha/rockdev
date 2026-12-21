import { Alert, BodyText, ListRow, ListRowContent, RecordList } from "@topomare/ui";
import {useEffect,useState} from 'react';

import {apiRequest} from '@topomare/rockdev-web-ui';
import {RockdevUndrawnProblemSchema,type RockdevUndrawnProblem} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';

/** What is known about a boulder's problems before anyone has drawn them: names, grades and descriptions from the shared record. */
export function BoulderUndrawnProblems({boulderId,refresh}:{boulderId:string;refresh?:unknown}){
  const {t,tm}=useLanguage(),[problems,setProblems]=useState<RockdevUndrawnProblem[]>(),[error,setError]=useState<string>();
  useEffect(()=>{let active=true;const controller=new AbortController();
    void apiRequest(`/v1/rockdev/problems/without-drawing?placeId=${encodeURIComponent(boulderId)}`,{signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error(t('Could not load problem details'));
      const body=await r.json() as {problems:unknown};
      const values=RockdevUndrawnProblemSchema.array().max(50000).parse(body.problems).filter(problem=>problem.boulderId===boulderId||problem.containerPlaceId===boulderId);
      if(active){setProblems(values.toSorted((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true})));setError(undefined);}
    }).catch(e=>{if(active&&!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));});
    return()=>{active=false;controller.abort();};
  },[boulderId,refresh,t]);
  if(error)return <Alert tone="warning" withIcon title={tm(error)} />;
  if(!problems?.length)return null;
  return <RecordList size="small" header={<BodyText strong>{t('Problems without a topo ({count})',{count:problems.length})}</BodyText>} records={problems} renderRow={problem=><ListRow key={problem.problemId}>
      <ListRowContent title={<>{problem.name}{problem.grade?<span>{problem.grade}</span>:null}</>} description={problem.description||undefined} />
    </ListRow>} />;
}
