import {Typography} from 'antd';
import {AuthorityRoutePropertiesSchema} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function AuthorityRouteDetails({value}:{value:unknown}){
  const {t,dateLocale}=useLanguage(),parsed=AuthorityRoutePropertiesSchema.safeParse(value);if(!parsed.success)return null;const p=parsed.data;
  return <div><dl><dt>{t('Publishing authority')}</dt><dd>{p.authority}</dd><dt>{t('Source checked')}</dt><dd>{new Date(p.checkedAt).toLocaleDateString(dateLocale)}</dd>
    {p.publishedAt?<><dt>{t('Published update')}</dt><dd>{new Date(p.publishedAt).toLocaleDateString(dateLocale)}</dd></>:null}
    {p.homologation?<><dt>{t('Homologation')}</dt><dd><a href={p.homologation.evidenceUrl} target="_blank" rel="noreferrer">{t('Reported by {authority}',{authority:p.homologation.reportedBy})}</a></dd></>:null}</dl>
    <a href={p.evidenceUrl} target="_blank" rel="noreferrer">{t('Authority source')}</a><Typography.Paragraph type="secondary">{p.attribution}</Typography.Paragraph>
    <details><summary>{t('Reuse terms')}</summary><p>{p.reuseTerms}</p><code>{p.snapshotSha256}</code></details></div>;
}
