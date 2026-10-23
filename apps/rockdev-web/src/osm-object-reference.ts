/** Accepts node/123, w123, an id with a chosen type, or an openstreetmap.org link. */
export function parseOsmObjectReference(value:string,fallback:'node'|'way'='way'):{type:'node'|'way';id:number}|undefined{
  const text=value.trim(),link=/(node|way)\/(\d+)/iu.exec(text)??/^([nw])\s*(\d+)$/iu.exec(text),plain=/^(\d+)$/u.exec(text);
  const type=link?(link[1]!.toLowerCase().startsWith('n')?'node':'way'):fallback,id=Number(link?link[2]:plain?.[1]);
  return Number.isSafeInteger(id)&&id>0&&(link||plain)?{type,id}:undefined;
}
