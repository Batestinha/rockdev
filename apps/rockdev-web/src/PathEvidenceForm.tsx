import {Alert,Collapse,Input,InputNumber,Select,Space,Typography} from 'antd';
import {pathReadiness,PathAttributesSchema,pathTags,PATH_ATTRIBUTE_TAGS,PATH_SAC_SCALES,type PathSectionMetadata} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
export function PathEvidenceForm({value,onChange,kind='path',label}:{value:PathSectionMetadata;onChange:(value:PathSectionMetadata)=>void;kind?:'path'|'point';label?:string}){
 const {t}=useLanguage(),issues=pathReadiness(value).filter(v=>kind==='path'||!v.includes('physical path')&&!v.includes('path type'));
 if(kind==='point'&&value.classification!=='PHYSICAL_PATH')issues.push('Verify the existing physical feature on the ground.');
 const attribute=(key:string,next:unknown)=>{const attributes={...value.attributes,[key]:next},attributeSources={...value.evidence.attributeSources};
  if(next===null||next===undefined||next===''){delete (attributes as Record<string,unknown>)[key];if(attributes.tags){attributes.tags={...attributes.tags};delete attributes.tags[PATH_ATTRIBUTE_TAGS[key as keyof typeof PATH_ATTRIBUTE_TAGS]];}delete attributeSources[key];}
  else attributeSources[key]=['ON_SITE','GPS'].includes(value.evidence.method)?[{sourceId:'own-survey',edition:'original',kind:'SURVEY',permission:'ALLOWED',recordedAt:new Date().toISOString()}]:value.sources;
  onChange({...value,attributes:PathAttributesSchema.parse(attributes),evidence:{...value.evidence,attributeSources}});
 };
 const select=(key:'highway'|'surface'|'trailVisibility'|'sacScale'|'access'|'foot',label:string,values:readonly string[])=><label>{t(label)}<Select allowClear aria-label={t(label)} placeholder={t('Unknown')} value={pathTags(value)[PATH_ATTRIBUTE_TAGS[key]]??null} style={{width:'100%'}} options={values.map(v=>({value:v,label:v.replaceAll('_',' ')}))} onChange={v=>attribute(key,v)}/></label>;
 return <Collapse items={[{key:'facts',label:label??t(kind==='path'?'Path facts and OSM evidence':'Feature facts and OSM evidence'),children:<Space direction="vertical" style={{width:'100%'}}>
  <Typography.Text>{t('These facts are optional for saving in RockDev. Only verified facts with permitted sources can be contributed to OSM.')}</Typography.Text>
  <label>{t('What is on the ground?')}<Select style={{width:'100%'}} value={value.classification} onChange={classification=>onChange({...value,classification})}
    options={[{value:'UNVERIFIED',label:t('Not verified')},{value:'PHYSICAL_PATH',label:t(kind==='path'?'Existing physical path':'Verified physical feature')},...(kind==='path'?[{value:'OFF_PATH',label:t('Off-path movement')}]:[])]} /></label>
  <label>{t('Verification method')}<Select style={{width:'100%'}} value={value.evidence.method} onChange={method=>onChange({...value,evidence:{...value.evidence,method}})} options={['UNKNOWN','ON_SITE','GPS','GPX','PERMITTED_IMAGERY'].map(v=>({value:v,label:t(v.replaceAll('_',' '))}))}/></label>
  <label>{t('Survey date')}<Input type="date" value={value.evidence.surveyedAt??''} onChange={e=>{const evidence={...value.evidence};if(e.target.value)evidence.surveyedAt=e.target.value;else delete evidence.surveyedAt;onChange({...value,evidence});}}/></label>
  <Typography.Text>{t('Facts entered with on-site or GPS verification are recorded as your own field observations. Enter only facts you verified.')}</Typography.Text>
  <label>{t('Name used on the ground (optional)')}<Input value={pathTags(value).name??''} maxLength={240} onChange={e=>attribute('realName',e.target.value)}/></label>
  {kind==='path'?<>{select('highway','Path type',['path','footway','steps','track','pedestrian','bridleway'])}
  {select('surface','Surface',['ground','dirt','rock','gravel','sand','asphalt','paved','concrete','wood','grass'])}
  <label>{t('Width (metres)')}<InputNumber value={value.attributes.widthMetres??null} min={.01} max={100} onChange={v=>attribute('widthMetres',v)}/></label>
  {select('trailVisibility','Trail visibility',['excellent','good','intermediate','bad','horrible','no'])}
  {select('sacScale','Walking difficulty (SAC)',PATH_SAC_SCALES)}
  {select('access','Access',['yes','permissive','private','no','destination'])}{select('foot','Access on foot',['yes','permissive','private','no'])}</>:null}
  <label>{t('Evidence notes')}<Input.TextArea value={value.evidence.notes} maxLength={10000} onChange={e=>onChange({...value,evidence:{...value.evidence,notes:e.target.value}})}/></label>
  <Typography.Text>{t('Geometry sources')}: {value.sources.map(s=>`${s.sourceId} · ${s.edition} · ${s.permission}`).join('; ')}</Typography.Text>
  {issues.length?<Alert type="info" message={t('Needs evidence for OSM')} description={issues.map(v=>t(v)).join(' ')}/>:<Alert type="success" message={t('Ready to request OSM review')}/>}
 </Space>}]} />;
}
