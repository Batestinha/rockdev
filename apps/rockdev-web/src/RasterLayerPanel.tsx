import {Alert,Button,Collapse,Slider,Space,Switch,Typography} from 'antd';
import type {MapLayerDescriptor,MapLayerState,MapLayerInspection} from '@topomare/rockdev-contracts';

export function RasterLayerPanel({layers,states,onChange,onInspect,inspectLayer,error,inspection,inspecting,online}: {
  layers:readonly MapLayerDescriptor[];states:MapLayerState[];onChange:(s:MapLayerState[])=>void;
  onInspect:(id:string)=>void;inspectLayer:string|undefined;error:string|undefined;
  inspection:MapLayerInspection|undefined;inspecting:boolean;online:boolean;
}) {
  const update=(id:string,patch:Partial<MapLayerState>)=>onChange(states.map(s=>s.id===id?{...s,...patch}:s));
  const move=(index:number,offset:number)=>{const next=[...states],other=next[index+offset];if(!other)return;
    next[index+offset]=next[index]!;next[index]=other;onChange(next);};
  return <section aria-label="Raster overlays" className="raster-layer-panel">
    <Typography.Title level={5}>Raster overlays</Typography.Title>
    <Typography.Paragraph type="secondary">Top layer first. Places, trails and discovery markers remain visible above rasters.</Typography.Paragraph>
    {error?<Alert type="warning" message={error}/>:null}
    {states.map((state,index)=>{const layer=layers.find(l=>l.id===state.id);if(!layer)return null;
      const unavailable=layer.availability!=='READY'||(!online&&!layer.offlineAllowed);
      return <div key={state.id} className="raster-layer-row">
        <div className="map-tool-toggle"><Typography.Text strong>{layer.title}</Typography.Text>
          <Switch size="small" aria-label={`Show ${layer.title}`} checked={state.visible} onChange={visible=>update(state.id,{visible})}/></div>
        {unavailable?<Typography.Text role="status" type="secondary">{!online&&!layer.offlineAllowed?'Online service':layer.availability==='PUBLISHING'?'Publishing retained source data…':layer.availability==='FAILED'?'Publication needs attention':'No published data in this view'}</Typography.Text>:null}
        {state.visible?<><Slider min={0} max={100} value={Math.round(state.opacity*100)} ariaLabelForHandle={`${layer.title} opacity`}
          onChange={opacity=>update(state.id,{opacity:opacity/100})}/>
          <Space wrap><Button size="small" disabled={index===0} aria-label={`Move ${layer.title} up`} onClick={()=>move(index,-1)}>↑</Button>
            <Button size="small" disabled={index===states.length-1} aria-label={`Move ${layer.title} down`} onClick={()=>move(index,1)}>↓</Button>
            <Button size="small" type={inspectLayer===state.id?'primary':'default'} disabled={unavailable}
              onClick={()=>onInspect(state.id)}>Inspect {layer.kind==='GEOLOGY'?'sheet':'layer'}</Button></Space></>:null}
        <Collapse size="small" ghost items={[{key:'legend',label:'Legend & source',children:<>
          {layer.legend.length?<div className="raster-legend">{layer.legend.map(stop=><span key={stop.value}><i style={{background:stop.color}}/>{stop.value}{layer.units}</span>)}</div>:null}
          {layer.provider?<><a href={layer.provider.url} target="_blank" rel="noreferrer">{layer.provider.title} · sheet legends & notes</a><p>{layer.provider.note}</p><small>{layer.provider.attribution}</small></>:null}
          {layer.sources.map(s=><p key={s.sourceSha256}><strong>{s.sourceId}</strong> · {s.nativeResolutionMetres} m native<br/>
            {s.acquiredAt?new Date(s.acquiredAt).toLocaleDateString():'Acquisition date unavailable'} · {s.verticalDatum??'Vertical datum unavailable'}<br/>
            {s.attribution} · {s.license}<br/><small>Version {s.sourceVersion} · {s.sourceSha256.slice(0,12)}</small></p>)}
          {layer.sourcesTruncated?<p>More sources in this view; inspect a point for the exact source.</p>:null}
          <p>Transparent pixels mean no published value. Zoom level does not increase source accuracy.</p>
        </>}]} />
      </div>;
    })}
    {inspectLayer?<Typography.Paragraph role="status">Click the 2D map to inspect the selected layer.</Typography.Paragraph>:null}
    {inspecting?<Typography.Text role="status">Reading layer…</Typography.Text>:null}
    {inspection?<div aria-label="Layer inspection" className="raster-inspection">{inspection.samples.map((sample,i)=><div key={i}>
      <strong>{sample.status==='UNAVAILABLE'?'No published value here':sample.value===null?'Source at this point':`${sample.value.toFixed(2)} ${sample.units??''}`}</strong>
      <p>{sample.coordinate[1].toFixed(6)}, {sample.coordinate[0].toFixed(6)}</p>
      {sample.source?<p>{sample.source.sourceId} · {sample.source.sourceVersion}<br/>
        {sample.source.nativeResolutionMetres} m native · {sample.samplingResolutionMetres?.toFixed(2)} m sampled<br/>
        {sample.source.verticalDatum??'Vertical datum unavailable'} · {sample.source.acquiredAt?new Date(sample.source.acquiredAt).toLocaleDateString():'Acquisition date unavailable'}</p>:null}
      {sample.sheets?.map(sheet=><p key={sheet.code}><a href={sheet.url} target="_blank" rel="noreferrer">{sheet.title}</a><br/>
        {sheet.year??'Year unavailable'} · {sheet.edition??'Edition unavailable'} · {sheet.published?'Published':'Not published'}<br/>
        {sheet.hasExplanatoryNotes?'Legend and explanatory notes on the sheet page':'Legend on the published sheet'}</p>)}
      {sample.note?<p>{sample.note}</p>:null}
    </div>)}</div>:null}
  </section>;
}
