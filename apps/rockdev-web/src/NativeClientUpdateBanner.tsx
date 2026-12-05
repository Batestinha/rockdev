import {Alert,Space,Typography} from 'antd';
import type {z} from 'zod';
import {nativeClientStatusSchema} from './import-provider-settings.js';
import {useLanguage} from './language.js';

type Status=z.infer<typeof nativeClientStatusSchema>;
const affected=new Set(['host_model_catalogue_discrepancy','host_model_not_visible_in_image',
  'installed_source_pin_mismatch','carrying_image_client_missing','official_release_available',
  'client_observation_unavailable','host_catalog_unavailable','host_catalog_aliases_or_partial']);
const names={openai:'OpenAI',anthropic:'Claude',google:'Gemini',xai:'Grok'} as const;

function reasonText(reason:string) {
  if(/pressure|guarded_build/.test(reason))return 'The updater is waiting for safe host capacity.';
  if(/unconfirmed|reconcile|predecessor/.test(reason))return 'A previous release attempt must be reconciled before another is started.';
  if(/stronger|benchmark|independent_replay/.test(reason))return 'A stronger model comparison is pending. Current model assignments are retained.';
  if(/catalog|observation|account|quota|credential/.test(reason))return 'The updater could not verify the required provider catalogue or route.';
  if(/pin|release|runtime/.test(reason))return 'The installed provider clients differ from the verified release or the update was refused.';
  return 'The previous verified release remains in use. Check the release diagnostics.';
}

/** Only rendered in the already authorized import administration surface. */
export function NativeClientUpdateBanner({status,now=Date.now()}:{status?:Status|undefined;now?:number}) {
  const {t,dateLocale}=useLanguage();
  // Older APIs have no status object. An explicit unavailable response
  // from the released API is honest operational information, not failure.
  if(!status)return null;
  if(!status.checkedAt)return <Alert type="info" showIcon role="status"
    message={t('Provider client update status unavailable')}
    description={t('No provider-client check has been recorded yet.')}/>;
  const checked=Date.parse(status.checkedAt);
  const stale=!Number.isFinite(checked)||now-checked>36*3600*1000;
  const issues=status.signals.filter(s=>affected.has(s.code));
  const other=status.signals.filter(s=>s.code==='no_enabled_subscription');
  const blocked=status.state==='blocked'||status.state==='unknown';
  const providerLabels=Array.from(new Set(issues.map(s=>names[s.provider]))).join(', ');
  const models=Array.from(new Set(issues.map(s=>s.model).filter((m):m is string=>Boolean(m))));
  const uncommissioned=Array.from(new Set(other.map(s=>names[s.provider]))).join(', ');
  if(!blocked&&!stale&&!issues.length)return uncommissioned?
    <Typography.Text type="secondary" role="status">{t('No enabled subscription: {providers}',{providers:uncommissioned})}</Typography.Text>:null;
  return <Alert type={blocked||stale?'warning':'info'} showIcon role="status"
    message={t(blocked?'Provider client update blocked':stale?'Provider client check is stale':'Provider client or model visibility differs')}
    description={<Space direction="vertical" size="small">
      <Typography.Text>{t(stale?'The daily provider-client check is older than 36 hours.':blocked?reasonText(status.reason):
        'The workstation and pipeline observations differ. This does not prove that the accounts have the same model entitlement.')}</Typography.Text>
      {providerLabels?<Typography.Text>{t('Affected providers: {providers}',{providers:providerLabels})}</Typography.Text>:null}
      {models.length?<Typography.Text>{t('Observed model names: {models}',{models:models.join(', ')})}</Typography.Text>:null}
      {status.state==='frozen'?<Typography.Text type="secondary">{t('The qualification window is frozen; updates are deferred.')}</Typography.Text>:null}
      {uncommissioned?<Typography.Text type="secondary">{t('No enabled subscription: {providers}',{providers:uncommissioned})}</Typography.Text>:null}
      <Typography.Text type="secondary">{t('Last provider-client check: {time}',{time:new Date(checked).toLocaleString(dateLocale)})}</Typography.Text>
      {blocked?<Typography.Text code>{status.reason}</Typography.Text>:null}
    </Space>}/>;
}
