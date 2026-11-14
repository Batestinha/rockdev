import type {DiscoverySources} from '@topomare/rockdev-contracts';
import type {MapVectorKind} from './map-vector-filter.js';
// Presentation aliases only. Membership comes from the active source catalogue,
// including detector capabilities and the configured output classes of imports.
const shortSource:Record<string,string>={LIDAR_SCANNER:'LiDAR',OSM_FEATURES:'OSM',ESPELEO_PT:'espeleopt'};
const order=['LIDAR_SCANNER','OSM_FEATURES','ESPELEO_PT'];
export function opportunityClassLabel(kind:MapVectorKind,label:string,catalog:DiscoverySources|undefined,maximum=48){
  const sources=(catalog?.sources??[]).filter(s=>s.enabled&&s.candidateClasses?.some(c=>c===kind))
    .sort((a,b)=>(order.includes(a.key)?order.indexOf(a.key):3)-(order.includes(b.key)?order.indexOf(b.key):3)||a.label.localeCompare(b.label));
  const names=[...new Set(sources.map(s=>shortSource[s.key]??s.label))];
  const full=label+(names.length?' · '+names.join(', '):'');
  let short=full;
  if(names.join(', ').length>maximum){let shown='';let used=0;
    for(const name of names){const next=shown?shown+', '+name:name;if(next.length>maximum-6)break;shown=next;used++;}
    short=label+' · '+(shown||names[0]!.slice(0,maximum-7)+'…')+(names.length>Math.max(1,used)?' +'+(names.length-Math.max(1,used)):'');
  }
  return {short,full,sources:[...new Set(sources.map(s=>s.label))]};
}
