import { Alert, BodyText, Button, ListRow, RecordList, Space, Tag } from "@topomare/ui";
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import {ClimbLinePending,SourceAssessmentStatus,sourceAssessmentPending,climbLinePendingReason,fieldVerification,GradeChip,UnverifiedTag,unverifiedAccessibleName} from '@topomare/rockexplorer';
import {useCallback,useMemo} from "react";

import {characteristicFiltersRequireRemoteSubjects,type CharacteristicFilterQueryV2,type RockdevBrowseNodeV2} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV5} from './current-places.js';
import {loadUnifiedSearch} from "./place-api.js";
import {useBrowsePage} from "./use-browse-page.js";
import {offlineBrowseNodes} from "./PlaceInventory.js";
import {useLanguage} from "./language.js";

export function UnifiedSearchResults({q,kind,stage,includeBusted=false,archive,filters,online,offlinePlaces,refreshVersion,onPlace,onCandidate}:{
  q:string;kind?:string;stage?:string;includeBusted?:boolean;archive:"ACTIVE"|"ARCHIVED"|"ALL";filters:CharacteristicFilterQueryV2;
  online:boolean;offlinePlaces:RockdevPlaceV5[];refreshVersion:number;onPlace:(id:string)=>void;onCandidate:(id:string)=>void;
}){
  const {t,tm}=useLanguage();
  const load=useCallback(async(cursor:string|undefined,signal:AbortSignal)=>{
    const page=await loadUnifiedSearch({mode:"FLAT",q,kind,stage,includeBusted,archive,sort:"PATH_ASC",characteristicFilters:filters,
      limit:50,...(cursor?{cursor}:{})},signal);
    return {items:page.nodes,nextCursor:page.nextCursor};
  },[q,kind,stage,includeBusted,archive,filters,refreshVersion]);
  const {items,error,next,loading,loadMore,retry}=useBrowsePage(load,online);
  const unavailable=characteristicFiltersRequireRemoteSubjects(filters)||archive!=="ACTIVE";
  const offlineItems=useMemo(()=>!online&&!unavailable?offlineBrowseNodes({offlinePlaces,query:q,
    ...(kind?{kind:kind as "BOULDER"}:{}),...(stage?{stage}:{}),includeBusted,archive,sort:"path",characteristicFilters:filters}):[],
    [online,unavailable,offlinePlaces,q,kind,stage,includeBusted,archive,filters]);
  const results=online?items:offlineItems;
  const open=(node:RockdevBrowseNodeV2)=>{
    if(node.candidateId)return onCandidate(node.candidateId);
    const target=fieldVerification(node,'climb','rockId')||sourceAssessmentPending(node,node.path).some(p=>p.element==='location')?node.problemId:node.mapPlaceId;
    if(target)onPlace(target);
  };
  return <section aria-label={t("Matching Rockdev records")}>
    <BodyText strong>{t("Matching records")}</BodyText>
    {!online?<Alert tone="info" title={unavailable?t("Reconnect for problem, approach or archive filters"):
      t("Showing matching downloaded places. Reconnect for photos, problems and candidates.")} />:null}
    {error?<Alert tone="error" title={tm(error)} action={<Button onClick={retry}>{t("Retry")}</Button>} />:null}
    <RecordList loading={loading} records={results??[]} size="small" emptyMessage={t("No matching records")} renderRow={node=><ListRow><Space direction="vertical" size={0}>
        <Button variant="link" aria-label={unverifiedAccessibleName(node.name,fieldVerification(node,'name'),t)} onClick={()=>open(node)}>{node.name} <Tag>{t(node.kind.toLowerCase())}</Tag></Button>
        <UnverifiedTag entry={fieldVerification(node,'name')}/>
        <BodyText type="secondary">{node.path.slice(0,-1).map((part,index)=>{
          const verification='verification' in part?VerificationSchema.safeParse(part.verification).data:undefined;
          return <span key={part.nodeId}>{index?' › ':null}{part.name}
            <UnverifiedTag entry={fieldVerification({verification},'name')??fieldVerification({verification},'printedLabel')} subject={t('Name')}/></span>;
        })}</BodyText>
        <UnverifiedTag entry={fieldVerification(node,'climb','rockId')} subject={t('Physical cliff placement')}/>
        {node.grade?<><GradeChip grade={node.grade}/><UnverifiedTag entry={fieldVerification(node,'grade')}/></>:null}
        <ClimbLinePending reason={climbLinePendingReason(node)}/><SourceAssessmentStatus items={sourceAssessmentPending(node,node.path)}/>
        {'review' in node&&node.review==='MARKED_PENDING'?<Tag>{t('Awaiting human review')}</Tag>:null}
      </Space></ListRow>} />
    {next?<Button busy={loading} onClick={loadMore}>{t("Load more matches")}</Button>:null}
  </section>;
}
