import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Form,Modal,InputNumber,Select,Space,Spin,Typography} from 'antd';
import {z} from 'zod';
import {ImportsError,jsonBody,mode,readImports} from './imports-api.js';
import {useLanguage} from './language.js';

const scopes=z.enum(['page','section','website']);
const defaults=z.object({revision:z.number().int().positive(),sourceDefaults:z.object({scope:scopes,checkIntervalMinutes:z.number().int()})});
const monitoring=z.object({url:z.string().nullable(),minutes:z.number().int().nullable(),retired:z.boolean(),autoPublish:z.boolean(),operationMode:mode});
type Schedule={minutes:number|null;scope:z.infer<typeof scopes>;revision:number};
const units=[{value:1440,label:'Days'},{value:60,label:'Hours'},{value:1,label:'Minutes'}];
const naturalUnit=(minutes:number)=>units.find(unit=>minutes%unit.value===0)!.value;

export function ImportSettings({source,active=true,editable=true,canReview=false,sourceName,onRetired}:{source?:string;active?:boolean;editable?:boolean;canReview?:boolean;sourceName?:string|undefined;onRetired?:()=>void}) {
  const {t,tm}=useLanguage();
  const [withdrawal,setWithdrawal]=useState<string>(),[confirm,setConfirm]=useState(false),[withdrawError,setWithdrawError]=useState(false);
  const [saved,setSaved]=useState<Schedule>(),[detail,setDetail]=useState<z.infer<typeof monitoring>>();
  const [quantity,setQuantity]=useState<number|null>(1),[unit,setUnit]=useState(1440),[enabled,setEnabled]=useState(true);
  const [scope,setScope]=useState<Schedule['scope']>('page'),[reviewAll,setReviewAll]=useState(false);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[reload,setReload]=useState(0);
  useEffect(()=>{
    if(!active)return;
    const controller=new AbortController();
    setSaved(undefined);setDetail(undefined);setError('');
    async function load() {
      let initial:Schedule;
      if(source) {
        const data=await readImports('/sources/'+source+'/monitoring',monitoring,{signal:controller.signal});
        if(controller.signal.aborted)return;
        setDetail(data);setReviewAll(!data.autoPublish);
        initial={minutes:data.minutes,scope:'page',revision:0};
      } else {
        const data=await readImports('/settings',defaults,{signal:controller.signal});
        if(controller.signal.aborted)return;
        initial={minutes:data.sourceDefaults.checkIntervalMinutes,scope:data.sourceDefaults.scope,revision:data.revision};
      }
      const minutes=initial.minutes??1440,displayUnit=naturalUnit(minutes);
      setSaved(initial);setScope(initial.scope);setEnabled(initial.minutes!==null);setUnit(displayUnit);setQuantity(minutes/displayUnit);
    }
    void load().catch(()=>{if(!controller.signal.aborted)setError('Unable to load source information.');});
    return ()=>controller.abort();
  },[source,active,reload]);

  const minutes=enabled&&quantity!==null?quantity*unit:null;
  const valid=!enabled||(minutes!==null&&Number.isInteger(minutes)&&minutes>=5&&minutes<=525600);
  async function save(kind:'schedule'|'review') {
    if(!saved||busy)return;
    setBusy(true);setError('');setNotice('');
    try {
      if(kind==='review'&&detail&&source) {
        const data=await readImports('/sources/'+source+'/auto-publish',z.object({enabled:z.boolean()}),
          jsonBody('PUT',{enabled:!reviewAll,expectedEnabled:detail.autoPublish}));
        setDetail({...detail,autoPublish:data.enabled});
      } else if(source) {
        await readImports('/sources/'+source+'/monitoring',z.object({ok:z.literal(true)}),jsonBody('PUT',{minutes,expectedMinutes:saved.minutes}));
        setSaved({...saved,minutes});
      } else {
        const data=await readImports('/source-defaults',z.object({revision:z.number()}),
          jsonBody('PUT',{expectedRevision:saved.revision,sourceDefaults:{checkIntervalMinutes:minutes,scope}}));
        setSaved({minutes,scope,revision:data.revision});
      }
      setNotice('Settings saved');
    } catch(ex) {
      setError(ex instanceof ImportsError&&ex.status===409?'These settings changed. Reload to see the current values.':'Could not save settings.');
    } finally {setBusy(false);}
  }
  async function retire() {
    if(!source||!withdrawal||busy)return;
    setBusy(true);setWithdrawError(false);
    try {
      await readImports('/sources/'+source+'/remove',z.object({id:z.string().uuid(),sourceId:z.literal(source)}),
        jsonBody('POST',{requestId:withdrawal,confirmSourceId:source}));
      setConfirm(false);setDetail(previous=>previous&&({...previous,retired:true}));onRetired?.();
    } catch {setWithdrawError(true);} finally {setBusy(false);}
  }
  const feedback=<>{error?<Alert type="error" showIcon message={tm(error)} action={<Button onClick={()=>setReload(n=>n+1)}>{t('Reload')}</Button>}/>:null}
    {notice?<Typography.Text role="status">{t(notice)}</Typography.Text>:null}</>;
  if(!saved)return error?feedback:<Spin/>;
  if(detail?.retired)return <Typography.Text>{t('Source retired')}</Typography.Text>;
  return <Space direction="vertical" className="workspace-panel-content">
    {!source||detail?.url?<Form layout="vertical" onFinish={()=>void save('schedule')}>
      {!source?<Form.Item label={t('Default import scope')}><Select aria-label={t('Default import scope')} value={scope} disabled={!editable||busy} onChange={setScope}
        options={scopes.options.map((value,i)=>({value,label:t(['This page','This section','Whole website'][i]!)}))}/></Form.Item>:null}
      {source?<Form.Item><Checkbox checked={enabled} disabled={!editable||busy} onChange={e=>setEnabled(e.target.checked)}>{t('Check this website for updates')}</Checkbox></Form.Item>:null}
      {enabled?<Form.Item label={t('Check every')} {...(!valid?{validateStatus:'error' as const,help:t('Choose an interval from 5 minutes to 365 days.')}: {})}>
        <Space.Compact><InputNumber aria-label={t('Check every')} value={quantity} min={1} precision={0} disabled={!editable||busy} onChange={setQuantity}/>
          <Select aria-label={t('Time unit')} value={unit} disabled={!editable||busy} onChange={setUnit} options={units.map(u=>({...u,label:t(u.label)}))}/></Space.Compact>
      </Form.Item>:null}
      {editable?<Button htmlType="submit" disabled={!valid||(saved.minutes===minutes&&saved.scope===scope)} loading={busy}>{t(source?'Save schedule':'Save source defaults')}</Button>:null}
    </Form>:null}
    {source&&detail?<Space direction="vertical">
      <Typography.Text strong>{t('Climb review')}</Typography.Text>
      {detail.operationMode==='review_all'?<Typography.Text>{t('Every climb requires review under the current import mode.')}</Typography.Text>:<>
        <Checkbox checked={reviewAll} disabled={!canReview||busy} onChange={e=>setReviewAll(e.target.checked)}>{t('Require review for every climb from this source')}</Checkbox>
        <Typography.Text type="secondary">{t(detail.operationMode==='automatic'?'Pending climbs are reviewed in RockDev before publication.':'Reviewers check assembled proposals before delivery.')}</Typography.Text>
        {canReview?<Button disabled={reviewAll===!detail.autoPublish} loading={busy} onClick={()=>void save('review')}>{t('Save review setting')}</Button>:null}
      </>}
    </Space>:null}
    {source&&editable?<><Button danger onClick={()=>{setWithdrawal(value=>value??crypto.randomUUID());setWithdrawError(false);setConfirm(true);}}>{t('Retire source')}</Button>
      <Modal open={confirm} title={t('Retire source')} okText={t('Retire source')} cancelText={t('Cancel')} okButtonProps={{danger:true}}
        confirmLoading={busy} cancelButtonProps={{disabled:busy}} closable={!busy} maskClosable={!busy} onCancel={()=>{if(!busy)setConfirm(false);}} onOk={()=>void retire()}>
        <Typography.Paragraph strong>{sourceName??source}</Typography.Paragraph>
        <Typography.Paragraph>{t('Future checks will stop and the source’s climb contributions will enter withdrawal. Its evidence and history are kept.')}</Typography.Paragraph>
        {withdrawError?<Alert type="error" message={t('Could not confirm retirement. Retry to recover the receipt.')}/>:null}
      </Modal></>:null}
    {feedback}
  </Space>;
}
