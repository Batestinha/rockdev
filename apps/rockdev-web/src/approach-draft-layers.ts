import type {LayerSpecification} from 'maplibre-gl';
/** Authoring geometry uses one consistent path colour, independent of provenance. */
export function approachDraftLayers(source:string,prefix:string):LayerSpecification[]{return [
  {id:prefix+'radius',type:'fill',source,filter:['==',['get','kind'],'radius'],paint:{'fill-color':'#37886c','fill-opacity':.16}},
  {id:prefix+'sector',type:'line',source,filter:['==',['get','kind'],'sector'],paint:{'line-color':'#57725d','line-width':2,'line-dasharray':[3,2]}},
  {id:prefix+'outline',type:'line',source,filter:['all',['in',['get','kind'],['literal',['section','anchors','candidate']]],['!=',['get','source'],'connector']],paint:{'line-color':'#fff','line-width':7,'line-opacity':.75}},
  // Match the 4 px foreground dash lengths so the casing cannot fill its gaps.
  {id:prefix+'connector-outline',type:'line',source,filter:['==',['get','source'],'connector'],paint:{'line-color':'#fff','line-width':7,'line-opacity':.75,'line-dasharray':[4/7,8/7]}},
  {id:prefix+'lines',type:'line',source,filter:['all',['in',['get','kind'],['literal',['section','anchors']]],['!=',['get','source'],'connector']],paint:{'line-color':'#ff9e3d','line-width':4}},
  {id:prefix+'connectors',type:'line',source,filter:['==',['get','source'],'connector'],paint:{'line-color':'#ff9e3d','line-width':4,'line-dasharray':[1,2]}},
  {id:prefix+'connector-end',type:'circle',source,filter:['==',['get','kind'],'connector-end'],paint:{'circle-radius':5,'circle-color':'#fff','circle-stroke-color':'#ff9e3d','circle-stroke-width':2}},
  {id:prefix+'preview',type:'line',source,filter:['all',['==',['get','kind'],'candidate'],['!=',['get','source'],'connector']],paint:{'line-color':'#ff9e3d','line-width':4,'line-opacity':.7}},
  {id:prefix+'snap-links',type:'line',source,filter:['==',['get','kind'],'snap-link'],paint:{'line-color':'#ffffff','line-width':1.5,'line-opacity':.9,'line-dasharray':[2,2]}},
];}
