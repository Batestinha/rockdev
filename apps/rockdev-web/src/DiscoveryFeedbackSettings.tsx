import {useEffect,useState} from 'react';
import {Alert,Button,Card,InputNumber,Space,Typography} from 'antd';
import {DiscoveryFeedbackSettingsSchema,type DiscoveryFeedbackPolicy} from '@topomare/rockdev-contracts';
import {discoveryJson,discoveryPost} from './detector-review-api.js';
const fields:{key:keyof DiscoveryFeedbackPolicy;label:string;min:number;max:number}[]=[
  {key:'manualMatchDistanceMetres',label:'Manual boulder matching distance (m)',min:0,max:100},
  {key:'rockfallSpacingMetres',label:'Minimum spacing between rockfall search areas (m)',min:5,max:1000},
  {key:'rockfallDirectExclusionMetres',label:'Keep rockfall areas away from direct boulder candidates (m)',min:0,max:1000},
  {key:'rockfallFeedbackRadiusMetres',label:'Count new boulders within this rockfall feedback radius (m)',min:5,max:1000},
  {key:'trainingCooldownMinutes',label:'Minimum time between training runs (minutes)',min:1,max:10080},
];
export function DiscoveryFeedbackSettings() {
  const [settings,setSettings]=useState<ReturnType<typeof DiscoveryFeedbackSettingsSchema.parse>>(),[policy,setPolicy]=useState<DiscoveryFeedbackPolicy>();
  const [error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  useEffect(()=>{const controller=new AbortController();
    void discoveryJson('/v5/rockdev/detector/feedback',{signal:controller.signal}).then(value=>{
      if(!controller.signal.aborted){const parsed=DiscoveryFeedbackSettingsSchema.parse(value);setSettings(parsed);setPolicy(parsed.policy);}
    }).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return()=>controller.abort();
  },[]);
  const save=async()=>{if(!settings||!policy)return;setBusy(true);setError(undefined);
    try {const next=DiscoveryFeedbackSettingsSchema.parse(await discoveryPost('/v5/rockdev/detector/feedback',{expectedRevision:settings.revision,policy}));setSettings(next);setPolicy(next.policy);}
    catch(e){setError(e instanceof Error?e.message:'Could not save feedback settings');}finally{setBusy(false);}};
  return <Card size="small" title="Learning from ordinary use"><Space direction="vertical" style={{width:'100%'}}>
    <Typography.Paragraph>Accepting or busting a physical candidate supplies positive or negative feedback where usable source evidence exists. A manual boulder can match one containing candidate footprint; ambiguous nearby objects supply no duplicate training label. Manual finds farther away supply new positive locations.</Typography.Paragraph>
    <Typography.Paragraph>Rockfall predictions describe places to search. Boulders created afterward within the feedback radius strengthen that area's ranking. No finds means unknown, not a negative example.</Typography.Paragraph>
    {error?<Alert type="warning" message={error}/>:null}
    {policy?fields.map(field=><label key={field.key}><Space wrap>{field.label}<InputNumber aria-label={field.label} disabled={busy} min={field.min} max={field.max}
      value={policy[field.key]} precision={field.key==='trainingCooldownMinutes'?0:1} onChange={value=>{if(value!==null)setPolicy({...policy,[field.key]:value});}}/></Space></label>):null}
    {settings?<Typography.Text type="secondary">{settings.feedback.APPLIED??0} objects supplied source feedback · {settings.feedback.WAITING_SOURCE??0} waiting for sources · {settings.feedback.NEAR_CANDIDATE??0} need a candidate association · {settings.feedback.HELD_OUT??0} need a spatial identity correction</Typography.Text>:null}
    <Button disabled={!policy||busy} loading={busy} onClick={()=>void save()}>Save feedback settings</Button>
  </Space></Card>;
}
