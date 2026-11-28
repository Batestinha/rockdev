import {Collapse,Space,Typography} from 'antd';
import {z} from 'zod';
import {ledger} from './imports-api.js';
import {useLanguage} from './language.js';

const reasons:Record<string,string>={
  ambiguous_original:'Multiple source rows match',original_not_located:'Source row needs review',native_coverage_pending:'Source row awaits verification',
  native_identity_needs_binding:'Climb identity awaits verification',native_blocked:'Source processing is blocked',
  native_dependencies_pending:'Waiting for related source evidence',native_work_in_progress:'Reading the source row',
  native_coverage_review:'Source row awaits review',native_review_requested:'Source review requested',translation_review_needed:'Translated source note awaits review',
  native_binding_verified:'Source identity verified',binding_recheck_required:'Source identity needs rechecking',
};
export function ImportLedgerStatus({row}:{row:z.infer<typeof ledger>['entries'][number]}) {
  const {t}=useLanguage();
  const reason=(code:string)=>t(reasons[code]??code.replace(/_/g,' '));
  const version=(n:number|null|undefined)=>n==null?t('Awaiting verification'):t('Revision {number}',{number:n});
  return <><Typography.Text type="secondary">{t(row.receipt?'Delivered':row.blockers.length?'Processing blocked':'Awaiting verification')}</Typography.Text>
    {row.blockers.length?<Typography.Paragraph>{row.blockers.map(reason).join(' · ')}</Typography.Paragraph>:null}
    <Collapse ghost items={[{key:'verification',label:t('Delivery and verification'),children:<Space direction="vertical" size={2}>
      {row.workState?<Typography.Text>{reason(row.workState)}</Typography.Text>:null}
      {row.recovery?<Typography.Text>{reason(row.recovery.state)}</Typography.Text>:null}
      {row.requirements?.length?<Typography.Text>{t('Required evidence')} · {row.requirements.map(reason).join(' · ')}</Typography.Text>:null}
      {row.receipt?<Typography.Text>{t('Owner receipt')} · {row.receipt.id} · {version(row.receipt.revision)}</Typography.Text>:null}
      <Typography.Text>RockExplorer · {version(row.ownerRevision)}</Typography.Text>
      {(['rockdev','rockdb'] as const).map((key,i)=>{const app=row.applications[key];return <Typography.Text key={key}>{['RockDev','RockDB'][i]} · {app&&!app.available?t('Unavailable'):version(app?.revision)}</Typography.Text>;})}
    </Space>}]}/></>;
}
