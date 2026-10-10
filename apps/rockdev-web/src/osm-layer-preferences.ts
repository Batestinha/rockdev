export const OSM_LAYER_STORAGE_KEY='rockdev-osm-overlays-v1';
export function parseOsmLayerPreferences(raw:string|null){
  try{const saved=JSON.parse(raw??'{}');
    return {roads:typeof saved.roads==='boolean'?saved.roads:false,
      trails:typeof saved.trails==='boolean'?saved.trails:true,pois:typeof saved.pois==='boolean'?saved.pois:true};
  }catch{return {roads:false,trails:true,pois:true};}
}
