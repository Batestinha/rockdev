import type {LayerSpecification} from 'maplibre-gl';
/** Authoring geometry uses one consistent path colour, independent of provenance. */
export function approachDraftLayers(source:string,prefix:string):LayerSpecification[]{return [
  {id:prefix+'radius',type:'fill',source,filter:['==',['get','kind'],'radius'],paint:{'fill-color':'#37886c','fill-opacity':.16}},
  {id:prefix+'sector',type:'line',source,filter:['==',['get','kind'],'sector'],paint:{'line-color':'#57725d','line-width':2,'line-dasharray':[3,2]}},
  {id:prefix+'outline',type:'line',source,filter:['in',['get','kind'],['literal',['section','anchors','candidate']]],paint:{'line-color':'#fff','line-width':7,'line-opacity':.75}},
  {id:prefix+'lines',type:'line',source,filter:['in',['get','kind'],['literal',['section','anchors']]],paint:{'line-color':'#ff9e3d','line-width':4}},
  {id:prefix+'preview',type:'line',source,filter:['==',['get','kind'],'candidate'],paint:{'line-color':'#ff9e3d','line-width':4,'line-dasharray':[2,1.5]}},
];}
