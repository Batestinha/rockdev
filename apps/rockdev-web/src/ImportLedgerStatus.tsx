import {Collapse,Space,Typography} from 'antd';
import {z} from 'zod';
import {ledger,type sources} from './imports-api.js';
import {useLanguage} from './language.js';

const reasons:Record<string,string>={
  ambiguous_original:'Multiple source rows match',original_not_located:'Source row needs review',native_coverage_pending:'Source row awaits verification',
  native_identity_needs_binding:'Climb identity awaits verification',native_blocked:'Source processing is blocked',
  native_dependencies_pending:'Waiting for related source evidence',native_work_in_progress:'Reading the source row',
  native_coverage_review:'Source row awaits review',native_review_requested:'Source review requested',translation_review_needed:'Translated source note awaits review',
  native_binding_verified:'Source identity verified',binding_recheck_required:'Source identity needs rechecking',
  wait_native_work:'Recovery is waiting for source processing',reassess_current_evidence:'Checking newly available evidence',
  await_changed_evidence:'Recovery reached its bound; further evidence is needed',wait_human_hold:'Waiting for the review hold to be released',
  handler_required:'Processing needs an application update',
};
export function SourceImportStatus({climbs,showReview}:{climbs:NonNullable<z.infer<typeof sources>['items'][number]['climbs']>;showReview:boolean}) {
  const {t}=useLanguage();
  const {listed,imported,open,delivering,awaitingReview,failed}=climbs;
  const outcome=imported===null?t('Import count unavailable'):imported===0?t('No climbs imported'):
    imported===1?t('1 climb imported'):t('{count} climbs imported',{count:imported});
  const details=[
    listed>0&&(listed===1?t('1 climb listed'):t('{count} climbs listed',{count:listed})),
    outcome,
    !!open&&t('Climb work pending'),
    !!delivering&&t('{count} awaiting delivery',{count:delivering}),
    showReview&&awaitingReview>0&&t('{count} awaiting review',{count:awaitingReview}),
    failed>0&&(failed===1?t('1 import issue'):t('{count} import issues',{count:failed})),
  ];
  return <Typography.Text type="secondary">{details.filter(Boolean).join(' · ')}</Typography.Text>;
}

export function ImportLedgerStatus({row}:{row:z.infer<typeof ledger>['entries'][number]}) {
  const {t}=useLanguage();
  const reason=(code:string)=>t(reasons[code]??code.replace(/_/g,' '));
  const version=(n:number|null|undefined)=>n==null?t('Awaiting verification'):t('Revision {number}',{number:n});
  return <><Typography.Text type="secondary">{t(row.receipt?'Delivered':row.blockers.length?'Processing blocked':'Awaiting verification')}</Typography.Text>
    {row.blockers.length?<Typography.Paragraph>{row.blockers.map(reason).join(' · ')}</Typography.Paragraph>:null}
    {[...new Set((row.continuations??[]).map(item=>item.action))].filter(action=>action!=='wait_current_consumer').map(action=>
      <Typography.Paragraph key={action}>{reason(action)}</Typography.Paragraph>)}
    <Collapse ghost items={[{key:'verification',label:t('Delivery and verification'),children:<Space direction="vertical" size={2}>
      {row.workState?<Typography.Text>{reason(row.workState)}</Typography.Text>:null}
      {row.recovery?<Typography.Text>{reason(row.recovery.state)}</Typography.Text>:null}
      {row.requirements?.length?<Typography.Text>{t('Required evidence')} · {row.requirements.map(reason).join(' · ')}</Typography.Text>:null}
      {row.receipt?<Typography.Text>{t('Owner receipt')} · {row.receipt.id} · {version(row.receipt.revision)}</Typography.Text>:null}
      <Typography.Text>RockExplorer · {version(row.ownerRevision)}</Typography.Text>
      {(['rockdev','rockdb'] as const).map((key,i)=>{const app=row.applications[key];return <Typography.Text key={key}>{['RockDev','RockDB'][i]} · {app&&!app.available?t('Unavailable'):version(app?.revision)}</Typography.Text>;})}
    </Space>}]}/></>;
}
