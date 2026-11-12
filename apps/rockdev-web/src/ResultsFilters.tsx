import {Button,Checkbox,Segmented,Select,Space,Switch,Tag,Typography} from 'antd';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS,type CharacteristicFilterQueryV2,type ContainerBoundaryColors} from '@topomare/rockdev-contracts';
import {CharacteristicFilterControl} from './CharacteristicFilterControl.js';
import {MapVectorSymbol} from './MapVectorSymbol.js';
import {useLanguage} from './language.js';
import {mapVectorKindGroups,mapVectorKinds,mapVectorStages,defaultMapVectorStages,toggleMapVectorGroup,type MapVectorKind,type MapVectorStage} from './map-vector-filter.js';
import {candidateStatusPresentation,lifecyclePresentation} from './presentation-registry.js';
import type {BrowseArchive,BrowseKind,BrowseStage} from './workspace-location.js';

const recordKinds:BrowseKind[]=['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA','PHOTO','PROBLEM','CLIFF','ROUTE','PITCH','CLIMBING_FACILITY','CANDIDATE'];
export function recordKindLabel(kind:BrowseKind):string{
  return kind==='CLIMBING_FACILITY'?'Climbing Gym':kind==='SEARCH_AREA'?'Scouting area':kind==='LOW_CLIFF'?'Climbing feature · earlier scanner':kind==='CLIFF_TO_APRON'?'Rockfall prospect · earlier scanner':kind.toLowerCase().replaceAll('_',' ');
}
const stageLabel=(stage:string)=>stage.toLowerCase().replaceAll('_',' ');
export interface ResultsFilterState {kind:BrowseKind|undefined;stage:BrowseStage|undefined;characteristics:CharacteristicFilterQueryV2;archive:BrowseArchive;
  mapKinds:readonly MapVectorKind[];mapStages:readonly MapVectorStage[];showBustedSearchAreas:boolean}
export interface ResultsFilterActions {onKind:(kind:BrowseKind|undefined)=>void;onStage:(stage:BrowseStage|undefined)=>void;
  onCharacteristics:(value:CharacteristicFilterQueryV2)=>void;onArchive:(archive:BrowseArchive)=>void;
  onMapKinds:(kinds:MapVectorKind[])=>void;onMapStages:(stages:MapVectorStage[])=>void;
  onShowBustedSearchAreas:(visible:boolean)=>void}
const vectorSymbol=(kind:MapVectorKind)=><MapVectorSymbol kind={kind}/>;
const sameSet=(left:readonly string[],right:readonly string[])=>left.length===right.length&&left.every(value=>right.includes(value));

/** The single home for what results include. Map-only visibility is a labelled subsection, not a second filter. */
export function ResultsFilters({value,actions,containerColors=DEFAULT_CONTAINER_BOUNDARY_COLORS}:{value:ResultsFilterState;actions:ResultsFilterActions;containerColors?:ContainerBoundaryColors}){
  const {t}=useLanguage();
  return <Space direction="vertical" size="middle" className="results-filters" style={{width:'100%'}}>
    <section aria-label={t('Results')}>
      <Typography.Text strong>{t('Results')}</Typography.Text>
      <Typography.Paragraph type="secondary">{t('Applies to search, the List and places on the map.')}</Typography.Paragraph>
      <Space wrap>
        <Select allowClear aria-label={t('Filter record type')} placeholder={t('All types')} value={value.kind??null} style={{width:200}}
          onChange={kind=>actions.onKind(kind??undefined)} options={[...recordKinds,...(['LOW_CLIFF','CLIFF_TO_APRON'].includes(value.kind??'')?[value.kind!]:[])]
            .map(kind=>({value:kind,label:t(recordKindLabel(kind))}))}/>
        {value.kind!=='CLIMBING_FACILITY'?<Select allowClear aria-label={t('Filter stage')} placeholder={t('All stages')} value={value.stage??null} style={{width:200}}
          onChange={stage=>actions.onStage(stage??undefined)} options={[...Object.keys(lifecyclePresentation),'UNREVIEWED','ARCHIVED'].map(stage=>({value:stage as BrowseStage,label:t(stageLabel(stage))}))}/>:null}
        <Segmented aria-label={t('Archived records')} value={value.archive} onChange={archive=>actions.onArchive(archive as BrowseArchive)}
          options={[{value:'ACTIVE',label:t('Active')},{value:'ARCHIVED',label:t('Archived')},{value:'ALL',label:t('Active and archived')}]}/>
      </Space>
      {value.kind!=='CLIMBING_FACILITY'?<CharacteristicFilterControl inline value={value.characteristics} onChange={actions.onCharacteristics}/>:null}
    </section>
    <section aria-label={t('Shown on the map')}>
      <Typography.Text strong>{t('Shown on the map')}</Typography.Text>
      <Typography.Paragraph type="secondary">{t('Hides object types or stages on the map only. The List is unaffected.')}</Typography.Paragraph>
      <div className="map-tool-toggle">
        <Typography.Text>{t('Show busted search areas')}</Typography.Text>
        <Switch aria-label={t('Show busted search areas')} checked={value.showBustedSearchAreas} onChange={actions.onShowBustedSearchAreas}/>
      </div>
      <Typography.Paragraph type="secondary">{t('Busted search areas stay off the map until you turn this on. Other busted places stay hidden.')}</Typography.Paragraph>
      <div className="legend-filter-heading"><Button type="link" size="small" onClick={()=>actions.onMapKinds([...mapVectorKinds])}>{t('All')}</Button>
        <Button type="link" size="small" onClick={()=>actions.onMapKinds([])}>{t('None')}</Button></div>
      <div className="legend-vector-filters">{mapVectorKindGroups.map(group=><label className="legend-filter-row" key={group.id}>
        <Checkbox aria-label={t('Show {kind} objects',{kind:t(group.label)})} checked={group.kinds.every(kind=>value.mapKinds.includes(kind))}
          indeterminate={group.kinds.some(kind=>value.mapKinds.includes(kind))&&!group.kinds.every(kind=>value.mapKinds.includes(kind))}
          onChange={event=>actions.onMapKinds(toggleMapVectorGroup(value.mapKinds,group.kinds,event.target.checked))}/>
        {vectorSymbol(group.id)}<span>{t(group.label)}{group.id in containerColors?<i className="legend-container-boundary" aria-hidden="true"
          data-container-boundary={group.id} style={{borderColor:containerColors[group.id as keyof ContainerBoundaryColors]}}/>:null}</span></label>)}</div>
      <div className="legend-stage-filters">{mapVectorStages.map(stage=>{const item=candidateStatusPresentation[stage];return <label className="legend-filter-row" key={stage}>
        <Checkbox aria-label={t('Show {stage}',{stage:t(item.label)})} checked={value.mapStages.includes(stage)}
          onChange={event=>actions.onMapStages(event.target.checked?[...new Set([...value.mapStages,stage])]:value.mapStages.filter(item=>item!==stage))}/>
        <span className="legend-symbol" style={{background:item.color}}>{item.glyph}</span><span>{t(item.label)}</span></label>;})}</div>
    </section>
  </Space>;
}

/** Every applied filter is visible and removable from both Map and List. */
export function AppliedFilterChips({value,actions}:{value:ResultsFilterState;actions:ResultsFilterActions}){
  const {t}=useLanguage();
  const hiddenKinds=mapVectorKindGroups.filter(group=>!group.kinds.some(kind=>value.mapKinds.includes(kind)));
  const stagesChanged=!sameSet(value.mapStages,defaultMapVectorStages);
  const characteristicCount=new Set(value.characteristics.map(filter=>filter.key)).size;
  const chips=[
    ...(value.kind?[{key:'kind',label:t('Type: {value}',{value:t(recordKindLabel(value.kind))}),clear:()=>actions.onKind(undefined)}]:[]),
    ...(value.stage?[{key:'stage',label:t('Stage: {value}',{value:t(stageLabel(value.stage))}),clear:()=>actions.onStage(undefined)}]:[]),
    ...(characteristicCount?[{key:'characteristics',label:t('{count} characteristic filters',{count:characteristicCount}),clear:()=>actions.onCharacteristics([])}]:[]),
    ...(value.archive!=='ACTIVE'?[{key:'archived',label:t(value.archive==='ARCHIVED'?'Archived only':'Including archived'),clear:()=>actions.onArchive('ACTIVE')}]:[]),
    ...(hiddenKinds.length?[{key:'map-kinds',label:t('Map hides {count} object types',{count:hiddenKinds.length}),clear:()=>actions.onMapKinds([...mapVectorKinds])}]:[]),
    ...(stagesChanged?[{key:'map-stages',label:t('Map shows {count} of {total} stages',{count:value.mapStages.length,total:mapVectorStages.length}),clear:()=>actions.onMapStages([...defaultMapVectorStages])}]:[]),
    ...(value.showBustedSearchAreas?[{key:'busted-search-areas',label:t('Busted search areas'),clear:()=>actions.onShowBustedSearchAreas(false)}]:[]),
  ];
  if(!chips.length)return null;
  return <div className="applied-filter-chips" role="group" aria-label={t('Applied filters')}>
    {chips.map(chip=><Tag key={chip.key} closable closeIcon={<span aria-label={t('Remove filter: {label}',{label:chip.label})}>×</span>} onClose={event=>{event.preventDefault();chip.clear();}}>{chip.label}</Tag>)}
    {chips.length>1?<Button type="link" size="small" onClick={()=>{for(const chip of chips)chip.clear();}}>{t('Clear all filters')}</Button>:null}
  </div>;
}
