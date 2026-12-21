import { Alert, Button, Slider, Space } from "@topomare/ui";
import {useEffect,useRef,useState} from 'react';

import type {DiscoveryCandidate} from '@topomare/rockdev-contracts';
import {discoveryJson} from './detector-review-api.js';
import {useLanguage} from './language.js';
import {z} from 'zod';
const Excerpt=z.object({points:z.array(z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().int(),z.number().int(),z.number().int()])).max(16000),scaleMetres:z.literal(.001)}).passthrough();
const measurementLabels:Record<string,string>={surfacePoints:'Surface points',facePoints:'Face points',capPoints:'Cap points',toePoints:'Toe points',basePoints:'Base points',
  supportedProfiles:'Supported profiles',elongation:'Elongation',medianPlanarity:'Median planarity',medianScattering:'Median scattering',medianCurvature:'Median curvature',
  baseConnectionFraction:'Base connection fraction',competingClassFraction:'Competing class fraction',multipleReturnFraction:'Multiple return fraction'};
export function PointCloudEvidence({candidate}:{candidate:DiscoveryCandidate}){
  const {t}=useLanguage(),canvas=useRef<HTMLCanvasElement>(null);
  const [data,setData]=useState<z.infer<typeof Excerpt>>(),[error,setError]=useState<string>(),[requested,setRequested]=useState(false),[angle,setAngle]=useState(30);
  const excerpt=candidate.pointExcerpt;
  useEffect(()=>{setData(undefined);setError(undefined);setRequested(false);},[candidate.candidateId]);
  useEffect(()=>{
    if(!requested||!excerpt)return;const controller=new AbortController();
    void discoveryJson(`/v6/rockdev/detector/candidates/${encodeURIComponent(candidate.candidateId)}?detail=point-excerpt&sha256=${excerpt.artifact.sha256}`,{signal:controller.signal})
      .then(value=>{if(!controller.signal.aborted)setData(Excerpt.parse(value));}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});
    return()=>controller.abort();
  },[requested,candidate.candidateId,excerpt?.artifact.sha256]);
  useEffect(()=>{
    const element=canvas.current,context=element?.getContext('2d');if(!element||!context||!data?.points.length)return;
    const draw=()=>{
      const width=element.clientWidth,height=260,dpr=Math.min(2,window.devicePixelRatio||1);element.width=width*dpr;element.height=height*dpr;
      context.setTransform(dpr,0,0,dpr,0,0);context.fillStyle='#152326';context.fillRect(0,0,width,height);
      const a=angle*Math.PI/180,points=data.points.map(([x,y,z,c])=>({x:Math.cos(a)*x-Math.sin(a)*y,y:(Math.sin(a)*x+Math.cos(a)*y)*.45-z,c}));
      let w=Infinity,s=Infinity,e=-Infinity,n=-Infinity;
      for(const p of points){w=Math.min(w,p.x);e=Math.max(e,p.x);s=Math.min(s,p.y);n=Math.max(n,p.y);}
      const scale=Math.min((width-24)/Math.max(1,e-w),(height-24)/Math.max(1,n-s));
      for(const p of points){context.fillStyle=p.c===2?'#bcb089':p.c===1?'#8edee8':p.c>=3&&p.c<=5?'#67b976':'#c9a3dc';context.fillRect((p.x-(w+e)/2)*scale+width/2,(p.y-(s+n)/2)*scale+height/2,1.5,1.5);}
    };
    draw();const resize=new ResizeObserver(draw);resize.observe(element);return()=>resize.disconnect();
  },[data,angle]);
  return <Space direction="vertical" style={{width:'100%'}}>
    {candidate.pointEvidence?<details><summary>{t('Measured point support')}</summary><dl className="point-evidence-measurements">{Object.entries(candidate.pointEvidence).map(([name,value])=><div key={name}><dt>{t(measurementLabels[name]??name)}</dt><dd>{Number.isInteger(value)?value:value.toFixed(3)}</dd></div>)}</dl></details>:null}
    {excerpt?<>
      <p>{t('Point excerpt retained: {retained} of {original} points.',{retained:excerpt.retainedPoints,original:excerpt.originalPoints})}</p>
      {excerpt.thinned?<p>{t('Excerpt thinned; measurements use the full observed support.')}</p>:null}
      {!requested?<Button onClick={()=>setRequested(true)}>{t('View point excerpt')}</Button>:null}
      {requested&&!data&&!error?<p role="status">{t('Loading point excerpt…')}</p>:null}
      {data?<><canvas ref={canvas} style={{width:'100%',height:260}} role="img" aria-label={t('Observed points around this candidate. Rotate with the control below.')}/>
        <label>{t('Rotate point excerpt')}<Slider min={0} max={360} value={angle} onChange={setAngle} aria-label={t('Rotate point excerpt')} /></label>
        <p>{t('Brown: ground · blue: unclassified · green: vegetation · purple: other source classes')}</p></>:null}
    </>:candidate.pointExcerptOmission?<p>{t(candidate.pointExcerptOmission==='CELL_BYTE_LIMIT'?'Excerpt omitted to respect the cell storage limit.':'No excerpt: insufficient observed points.')}</p>:null}
    {error?<Alert tone="warning" title={error} />:null}
  </Space>;
}
