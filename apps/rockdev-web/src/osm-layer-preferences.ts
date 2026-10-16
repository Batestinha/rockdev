export const OSM_LAYER_STORAGE_KEY='rockdev-osm-overlays-v1';
export function parseOsmLayerPreferences(raw:string|null){
  try{const saved=JSON.parse(raw??'{}');
    return {names:typeof saved.names==='boolean'?saved.names:true,roads:typeof saved.roads==='boolean'?saved.roads:!(typeof saved.trails==='boolean'||typeof saved.pois==='boolean'),
      trails:typeof saved.trails==='boolean'?saved.trails:true,
      viaFerratas:typeof saved.viaFerratas==='boolean'?saved.viaFerratas:typeof saved.trails==='boolean'?saved.trails:true,
      pois:typeof saved.pois==='boolean'?saved.pois:true};
  }catch{return {names:true,roads:true,trails:true,viaFerratas:true,pois:true};}
}
