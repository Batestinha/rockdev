import {ThematicLayersPanel} from '@topomare/rockexplorer';
import type {useThematicLayers} from './use-thematic-layers.js';
export function OverlayLayersPanel({model,online,canAdmin}:{model:ReturnType<typeof useThematicLayers>;online:boolean;canAdmin:boolean}){
 const layer=(id:string)=>model.layers.find(l=>l.id===id)!;
 return <ThematicLayersPanel online={online} canAdmin={canAdmin} model={{...model,states:model.panelStates,setCategories:(l,v)=>model.setCategories(layer(l.id),v),categories:l=>model.categories(layer(l.id)),availableCategories:l=>new Set([...model.availableCategories(layer(l.id))].filter((v):v is string=>typeof v==='string'))}}/>;
}
