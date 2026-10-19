import {useEffect,useMemo,useRef,useState} from 'react';
import {Button,Space,Tag,Typography} from 'antd';
import {approachGradeSummary,canonicalJson,type ApproachRecordV3,type ApproachPathRecordV3,
  type ApproachGradeSummary,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {loadApproachElevation,type ApproachElevationEstimate} from './approach-elevation.js';
import {loadApproachGradeEdges} from './approach-network-client.js';
import {useLanguage} from './language.js';
import './approach-metrics.css';

// Visible cards share one bounded reader; queued, cancelled work never starts.
let pending=Promise.resolve();
export function ApproachMetrics({approach,path,catalog,online}:{approach:ApproachRecordV3;path:ApproachPathRecordV3;
  catalog:RockdevMapCatalog|undefined;online:boolean}){
  const {t,dateLocale}=useLanguage(),element=useRef<HTMLDivElement>(null),[visible,setVisible]=useState(false),[retry,setRetry]=useState(0);
  const sections=useMemo(()=>path.segmentIds.flatMap(id=>approach.segments.find(s=>s.segmentId===id)?.sections??[]),[approach,path]);
  const identity=canonicalJson({coordinates:path.coordinates,sections,catalog:catalog?.catalogVersion,online,retry});
  const [result,setResult]=useState<{identity:string;grades:ApproachGradeSummary;elevation?:ApproachElevationEstimate}>();
  const grades=result?.identity===identity?result.grades:approachGradeSummary(sections);
  const elevation=result?.identity===identity?result.elevation:undefined;
  useEffect(()=>{if(!element.current)return;if(typeof IntersectionObserver==='undefined'){setVisible(true);return;}
    const observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting)){setVisible(true);observer.disconnect();}},{rootMargin:'200px'});
    observer.observe(element.current);return()=>observer.disconnect();},[]);
  useEffect(()=>{if(!visible)return;const controller=new AbortController();
    pending=pending.catch(()=>undefined).then(async()=>{if(controller.signal.aborted)return;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(60_000)]);
      const [edgeResult,elevationResult]=await Promise.allSettled([
        loadApproachGradeEdges(sections,online,signal),loadApproachElevation(path.coordinates,catalog,online,signal)]);
      if(controller.signal.aborted)return;
      setResult({identity,grades:approachGradeSummary(sections,edgeResult.status==='fulfilled'?edgeResult.value:undefined),
        ...(elevationResult.status==='fulfilled'?{elevation:elevationResult.value}:{})});
    });return()=>controller.abort();
  },[visible,identity]);
  const exposure=path.exposure,reviewed=exposure?.geometryRevision===path.geometryRevision;
  return <div ref={element} className="approach-metrics" aria-label={t('Approach effort and exposure')}>
    <dl className="approach-metrics__grid">
      <div><dt>{t('Distance')}</dt><dd>{t('{value1} metres',{value1:Math.round(path.distanceMetres)})}</dd></div>
      <div><dt>{t('Estimated ascent/descent')}</dt><dd aria-live="polite" aria-busy={result?.identity!==identity}>
        {elevation?.status==='COMPLETE'?<>↑{Math.round(elevation.ascentMetres!)} m · ↓{Math.round(elevation.descentMetres!)} m</>:
          <span className="approach-metrics__unknown">{result?.identity!==identity?t('Calculating elevation…'):t('Ascent/descent unknown')}</span>}</dd></div>
      <div><dt>{t('Difficulty')}</dt><dd><span>{grades.highestKnownGrade?`${t('Highest known SAC')}: ${grades.highestKnownGrade}`:
        grades.highestKnownScale==='strolling'?t('Strolling'):t('SAC grade unknown')}</span>{' '}
        {!grades.complete?<Tag color="orange">{t('{value1}% ungraded',{value1:Math.min(100,Math.max(1,Math.ceil(grades.ungradedMetres/Math.max(1,grades.distanceMetres)*100)))})}</Tag>:null}</dd></div>
    </dl>
    <Space wrap className="approach-metrics__exposure">
      <Tag {...(exposure&&!reviewed?{color:'orange'}:{})}>{t('Exposure')}: {exposure?t(exposure.rating==='LOW'?'Low':exposure.rating==='MODERATE'?'Moderate':'High'):t('Not assessed')}
        {exposure?` · ${reviewed?t('Human confirmed'):t('Needs review')}`:''}</Tag>
    </Space>
    <details className="approach-metrics__details"><summary>{t('Terrain and difficulty details')}</summary>
      <Typography.Paragraph>{grades.distribution.map(row=>`${Math.round(row.distanceMetres)} m ${row.grade??t('Strolling')}`).join(' · ')||t('SAC grade unknown')}
        {grades.ungradedMetres>0?` · ${Math.round(grades.ungradedMetres)} m ${t('ungraded')}`:''}</Typography.Paragraph>
      <Typography.Paragraph>{t('The highest known SAC grade describes the hardest rated section. Exposure requires human assessment.')}</Typography.Paragraph>
      {exposure?<Typography.Paragraph>{t('Exposure observation')}: {new Date(exposure.observedAt).toLocaleDateString(dateLocale)} · {reviewed?t('Current path'):t('The path has changed since this observation.')}</Typography.Paragraph>:null}
      {elevation?.source?<Typography.Paragraph>{elevation.source.title} · {elevation.source.nativeResolutionMetres} m · {elevation.source.verticalDatum}<br/>
        {t('Terrain version')}: {elevation.source.version} · {elevation.source.sha256.slice(0,12)}<br/>
        {t('Sample spacing')}: {Math.round(elevation.sampleSpacingMetres)} m · {Math.round(elevation.sampledFraction*100)}% {t('covered')}
        {elevation.source.displayProduct?` · ${t('Estimate from display terrain')}`:''}</Typography.Paragraph>:null}
      <Typography.Paragraph>{t('Ascent and descent follow the whole path. Small elevation fluctuations are filtered; gaps leave the totals unknown.')}</Typography.Paragraph>
      <Button size="small" onClick={()=>setRetry(value=>value+1)}>{t('Refresh metrics')}</Button>
    </details>
  </div>;
}
