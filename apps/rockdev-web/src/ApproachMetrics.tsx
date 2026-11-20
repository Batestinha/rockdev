import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Button,Modal,Select,Space,Typography,Alert} from 'antd';
import {IngestionDetails,AccessRatingTags,type AccessRating} from '@topomare/rockexplorer';
import {approachGradeSummary,approachExposureStars,approachSteepnessStars,approachDistanceCharacteristic,canonicalJson,type ApproachRecordV3,type ApproachPathRecordV3,
  type ApproachGradeSummary,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {loadApproachElevation,type ApproachElevationEstimate} from './approach-elevation.js';
import {loadApproachGradeEdges} from './approach-network-client.js';
import {useLanguage} from './language.js';
import './approach-metrics.css';

// Visible cards share one bounded reader; queued, cancelled work never starts.
export type ApproachRatingOverrides={distance:1|2|3|null;exposure:'LOW'|'MODERATE'|'HIGH'|null;steepness:1|2|3|null;geometryRevision:number;revision:number};
let pending=Promise.resolve();
export function ApproachMetrics({approach,path,catalog,online,onRatings,afterSummary,details}:{afterSummary?:ReactNode;details?:ReactNode;approach:ApproachRecordV3;path:ApproachPathRecordV3;
  catalog:RockdevMapCatalog|undefined;online:boolean;onRatings?:(values:ApproachRatingOverrides)=>Promise<void>}){
  const {t,dateLocale}=useLanguage(),element=useRef<HTMLDivElement>(null),[visible,setVisible]=useState(false),[retry,setRetry]=useState(0);
  const sections=useMemo(()=>path.segmentIds.flatMap(id=>approach.segments.find(s=>s.segmentId===id)?.sections??[]),[approach,path]);
  const identity=canonicalJson({coordinates:path.coordinates,sections,catalog:catalog?.catalogVersion,online,retry});
  const [result,setResult]=useState<{identity:string;grades:ApproachGradeSummary;elevation?:ApproachElevationEstimate}>();
  const grades=result?.identity===identity?result.grades:approachGradeSummary(sections);
  // The owner's measurement of this walk on the pinned DTM (approach derivations, 2026-11-19) wins over the browser estimate;
  // the browser estimates only a path the owner has not measured yet.
  // Field by field: the zod-inferred optionals are `number|undefined`, and exactOptionalPropertyTypes forbids spreading them.
  const owner=path.metrics,profile=owner?.elevation;
  const ownerElevation:ApproachElevationEstimate|undefined=profile?.status==='COMPLETE'?{status:'COMPLETE',ascentMetres:profile.ascentMetres,descentMetres:profile.descentMetres,
    sampledFraction:profile.sampledFraction,...(profile.steepestGradePercent!==undefined?{steepestGradePercent:profile.steepestGradePercent}:{}),
    ...(profile.gradeWindowMetres!==undefined?{gradeWindowMetres:profile.gradeWindowMetres}:{}),sampleSpacingMetres:10,noiseThresholdMetres:3,method:'MEDIAN3_DEADBAND_V1'}:undefined;
  const elevation=ownerElevation??(result?.identity===identity?result.elevation:undefined);
  useEffect(()=>{if(!element.current)return;if(typeof IntersectionObserver==='undefined'){setVisible(true);return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}},{rootMargin:'200px'});
    observer.observe(element.current);return()=>observer.disconnect();},[]);
  useEffect(()=>{if(!visible||path.classification)return;const controller=new AbortController();
    pending=pending.catch(()=>undefined).then(async()=>{if(controller.signal.aborted)return;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(60_000)]);
      const [edgeResult,elevationResult]=await Promise.allSettled([
        loadApproachGradeEdges(sections,online,signal),path.metrics?Promise.resolve(undefined):loadApproachElevation(path.coordinates,catalog,online,signal)]);
      if(controller.signal.aborted)return;
      setResult({identity,grades:approachGradeSummary(sections,edgeResult.status==='fulfilled'?edgeResult.value:undefined),
        ...(elevationResult.status==='fulfilled'&&elevationResult.value?{elevation:elevationResult.value}:{})});
    });return()=>controller.abort();
  },[visible,identity,path.classification]);
  const [open,setOpen]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState<string>(),[form,setForm]=useState<ApproachRatingOverrides>();
  const exposure=path.exposure,reviewed=exposure?.geometryRevision===path.geometryRevision;
  const steepness=path.characteristics.find(v=>v.key==='APPROACH_STEEPNESS'&&v.status==='ACTIVE'&&v.geometryRevision===path.geometryRevision);
  const distance=path.distanceRating?.geometryRevision===path.geometryRevision?path.distanceRating:undefined;
  const ownerExposure=owner?.safetyStars??undefined,ownerSteepness=owner?.steepnessStars??undefined;
  const estimatedExposure=ownerExposure??approachExposureStars(grades),estimatedSteepness=ownerSteepness??approachSteepnessStars(elevation);
  const values:AccessRating[]=[
    {label:t('Distance'),stars:distance?.stars??approachDistanceCharacteristic(path.distanceMetres).stars,basis:distance?'manual':'calculated',detail:`${Math.round(path.distanceMetres)} m`},
    {label:t('Exposure'),stars:exposure&&reviewed?exposure.rating==='LOW'?3:exposure.rating==='MODERATE'?2:1:estimatedExposure,basis:exposure&&reviewed?'manual':ownerExposure?'calculated':estimatedExposure?'estimated':'unknown',detail:[grades.highestKnownGrade,grades.ungradedMetres>0?`${Math.round(grades.ungradedMetres)} m ${t('ungraded')}`:''].filter(Boolean).join(' · ')},
    {label:t('Steepness'),stars:steepness?.value.stars??estimatedSteepness,basis:steepness?'manual':ownerSteepness?'calculated':estimatedSteepness?'estimated':'unknown'},
  ];
  const choices=[{value:0,label:t('Automatic')},{value:3,label:'★★★'},{value:2,label:'★★'},{value:1,label:'★'}];
  const show=()=>{setError(undefined);setForm({distance:distance?.stars??null,exposure:exposure&&reviewed?exposure.rating:null,steepness:steepness?.value.stars??null,geometryRevision:path.geometryRevision,revision:path.characteristicsRevision});setOpen(true);};
  if(path.classification)return <div ref={element} className="approach-metrics">
    {owner?<AccessRatingTags values={values.map(value=>value.basis==='estimated'?{...value,stars:undefined,basis:'unknown' as const}:value)}/>:null}
    <IngestionDetails classification={path.classification}/>{afterSummary}{details}</div>;
  return <div ref={element} className="approach-metrics">
    <Typography.Text className="approach-metrics__summary">{[`${Math.round(path.distanceMetres)} m`,
      elevation?.status==='COMPLETE'&&elevation.ascentMetres!==null?`↑ ${Math.round(elevation.ascentMetres)} m ↓ ${Math.round(elevation.descentMetres??0)} m`:'',
      elevation?.steepestGradePercent!==undefined?t('max {value}%',{value:Math.round(elevation.steepestGradePercent)}):'',
      grades.highestKnownGrade??'',
      t(values[1]!.stars===3?'low exposure':values[1]!.stars===2?'moderate exposure':values[1]!.stars===1?'high exposure':'exposure unknown')].filter(Boolean).join(' · ')}</Typography.Text>
    {afterSummary}
    <details className="approach-metrics__details"><summary>{t('Details')}</summary>
      <AccessRatingTags values={values}/>
      <Button type="link" size="small" onClick={show}>{t('Ratings')}</Button>
      {details}
    </details>
    <Modal open={open} title={t('Approach ratings')} onCancel={()=>setOpen(false)} confirmLoading={saving} okText={onRatings?t('Save'):t('Close')} onOk={()=>{
      if(!onRatings||!form){setOpen(false);return;}setSaving(true);setError(undefined);void onRatings(form).then(()=>setOpen(false)).catch(cause=>setError(String(cause))).finally(()=>setSaving(false));
    }}>
      {error?<Alert type="error" message={error}/>:null}
      <Typography.Paragraph>{t('Three stars means shorter, less exposed or gentler. Automatic ratings update with the path. Manual overrides need review after its geometry changes.')}</Typography.Paragraph>
      {onRatings&&form?<div className="approach-rating-fields">
        <label>{t('Distance')}<Select value={form.distance??0} options={choices} onChange={v=>setForm({...form,distance:v===0?null:v as 1|2|3})}/></label>
        <label>{t('Exposure')}<Select value={form.exposure==='LOW'?3:form.exposure==='MODERATE'?2:form.exposure==='HIGH'?1:0} options={choices} onChange={v=>setForm({...form,exposure:v===3?'LOW':v===2?'MODERATE':v===1?'HIGH':null})}/></label>
        <label>{t('Steepness')}<Select value={form.steepness??0} options={choices} onChange={v=>setForm({...form,steepness:v===0?null:v as 1|2|3})}/></label>
      </div>:null}
      <table className="approach-rating-table"><thead><tr><th>{t('Rating')}</th><th>★★★</th><th>★★</th><th>★</th></tr></thead><tbody>
        <tr><th>{t('Distance')}</th><td>≤500 m</td><td>≤2 km</td><td>&gt;2 km</td></tr>
        <tr><th>{t('Exposure')} (SAC)</th><td>T1</td><td>T2–T3</td><td>T4–T6</td></tr>
        <tr><th>{t('Steepness')}</th><td>≤8%</td><td>≤15%</td><td>&gt;15%</td></tr>
      </tbody></table>
      <Typography.Paragraph>{t('Exposure is estimated from the highest known SAC grade, not an official SAC star scale. Ungraded sections remain unknown.')}
        {grades.ungradedMetres>0?` ${Math.round(grades.ungradedMetres)} m ${t('ungraded')}.`:''}</Typography.Paragraph>
      <Typography.Paragraph>{t('Steepness uses the steepest sustained terrain gradient over at least 30 m or three sample intervals. Missing coverage leaves it unknown.')}</Typography.Paragraph>
      {elevation?.status==='COMPLETE'?<Typography.Paragraph>↑{Math.round(elevation.ascentMetres!)} m · ↓{Math.round(elevation.descentMetres!)} m · {t('Average gradient')}: {elevation.meanGradePercent?.toFixed(1)}%</Typography.Paragraph>:<Typography.Paragraph>{t('Ascent/descent unknown')}</Typography.Paragraph>}
      <details><summary>{t('Measurement details')}</summary>
        <p>{grades.distribution.map(row=>`${Math.round(row.distanceMetres)} m ${row.grade??t('Strolling')}`).join(' · ')||t('SAC grade unknown')}</p>
        {exposure?<p>{t('Exposure observation')}: {new Date(exposure.observedAt).toLocaleDateString(dateLocale)} · {reviewed?t('Current path'):t('Needs review')}</p>:null}
        {elevation?.source?<p>{elevation.source.title} · {elevation.source.nativeResolutionMetres} m · {elevation.source.verticalDatum}<br/>{t('Sample spacing')}: {Math.round(elevation.sampleSpacingMetres)} m · {Math.round(elevation.sampledFraction*100)}% {t('covered')}</p>:null}
        <Button size="small" onClick={()=>setRetry(v=>v+1)}>{t('Refresh metrics')}</Button>
      </details>
    </Modal>
  </div>;
}
