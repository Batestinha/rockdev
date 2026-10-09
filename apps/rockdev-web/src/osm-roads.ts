// Published Protomaps `roads` kinds. Paths remain the independent trail layer;
// railways, ferries and aerialways must not masquerade as roads.
export const OSM_ROAD_KINDS=['highway','major_road','minor_road'] as const;
export const OSM_ROAD_MIN_ZOOM=6;
export const OSM_ROAD_CASING='#554d43';
export const OSM_ROAD_COLORS={highway:'#eab47b',major_road:'#f4d399',minor_road:'#fffdf5'} as const;
export function isOsmRoad(properties:Record<string,unknown>){return (OSM_ROAD_KINDS as readonly string[]).includes(String(properties.kind));}
export function osmRoadStyle(properties:Record<string,unknown>){
  const kind=properties.kind as keyof typeof OSM_ROAD_COLORS;
  return {color:OSM_ROAD_COLORS[kind]??OSM_ROAD_COLORS.minor_road,width:kind==='highway'?3.5:kind==='major_road'?3:2};
}
