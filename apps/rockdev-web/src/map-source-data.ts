import type {GeoJSONSource} from 'maplibre-gl';

const rendered=new WeakMap<GeoJSONSource,string>();
/** Repeated viewport/status responses must not rebuild identical map tiles. */
export function setMapSourceData(source:GeoJSONSource|undefined,data:GeoJSON.FeatureCollection) {
  if(!source)return;
  const identity=JSON.stringify(data);
  if(rendered.get(source)===identity)return;
  source.setData(data);rendered.set(source,identity);
}
