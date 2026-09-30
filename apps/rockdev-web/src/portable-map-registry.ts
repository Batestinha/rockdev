const imagery = new Map<string,{url:string;minimumZoom:number;maximumZoom:number}>();
let mapSources:Set<string>|undefined;
export function replacePortableMapSources(sources:readonly {sourceId:string;sourceVersion:string}[]):void {
  mapSources=new Set(sources.map(source=>`${source.sourceId}\0${source.sourceVersion}`));
}
export function portableMapSourceAvailable(sourceId:string,sourceVersion:string):boolean|undefined {
  return mapSources?.has(`${sourceId}\0${sourceVersion}`);
}
export function clearPortableImagery(): void { imagery.clear(); }
export function mountPortableImagery(sourceId:string,sourceVersion:string,binding:{url:string;minimumZoom:number;maximumZoom:number}):void {
  imagery.clear();imagery.set(`${sourceId}\0${sourceVersion}`,binding);
}
export function portableImagery(sourceId:string,sourceVersion:string) {
  return imagery.get(`${sourceId}\0${sourceVersion}`);
}
