/** Which access lines carry a label in the 3D scene (11-21 browser check: two "Acesso Ponta Atlântica" labels drew on top of
 * each other). MapLibre's symbol collision keeps one on the 2D map; Cesium has none. A label is left out when one with the
 * same text already stands within LABEL_CLEARANCE_METRES; better-ranked lines (lower rank: preferred, then current) are
 * placed first, so the label a person reads belongs to the walk the map recommends. */
export const LABEL_CLEARANCE_METRES=250;
type Line={lineId:string;coordinates:readonly (readonly number[])[]};
export const accessLabelPoint=<T extends Line>(line:T):T['coordinates'][number]|undefined=>line.coordinates[Math.floor(line.coordinates.length/2)];
function metres(a:readonly number[],b:readonly number[]){
  const latitude=(a[1]!+b[1]!)/2*Math.PI/180,x=(b[0]!-a[0]!)*Math.cos(latitude),y=b[1]!-a[1]!;
  return Math.hypot(x,y)*111_320;
}
export function labelledAccessLines<T extends Line>(lines:readonly T[],text:(line:T)=>string,rank:(line:T)=>number):Set<string>{
  const placed:{text:string;at:readonly number[]}[]=[],labelled=new Set<string>();
  for(const line of [...lines].sort((a,b)=>rank(a)-rank(b))){
    const at=accessLabelPoint(line),label=text(line);if(!at||!label)continue;
    if(placed.some(other=>other.text===label&&metres(other.at,at)<LABEL_CLEARANCE_METRES))continue;
    placed.push({text:label,at});labelled.add(line.lineId);
  }
  return labelled;
}
