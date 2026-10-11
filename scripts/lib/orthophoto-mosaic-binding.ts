import type {RockdevNationalMapCatalog,RockdevMapSourceV4} from '@topomare/rockdev-contracts';

const tilePath=(revision:string)=>`/api/v4/rockdev/map-tiles/ortofotos/${revision}/{z}/{x}/{y}.png`;

/** Catalogue releases and imagery releases are independent immutable identities. */
export function assertOrthophotoMosaicBindings(catalog:RockdevNationalMapCatalog):void {
  for(const source of catalog.sources) {
    if(source.sourceId!=='ortofotos')continue;
    if(source.kind!=='XYZ_RASTER'||!('mosaic' in source)||!source.mosaic||new URL(source.urlTemplate).pathname!==encodeURI(tilePath(source.sourceVersion))||
      !source.urlTemplate.includes(tilePath(source.sourceVersion)))
      throw Error('Orthophoto mosaic tile URL does not match its source revision');
  }
}

export function reviseOrthophotoMosaicSources<T extends RockdevNationalMapCatalog>(catalog:T,revision:string):T["sources"] {
  assertOrthophotoMosaicBindings(catalog);
  return catalog.sources.map(source=>source.sourceId==='ortofotos'&&source.kind==='XYZ_RASTER'
    ?{...source,sourceVersion:revision,urlTemplate:source.urlTemplate.replace(tilePath(source.sourceVersion),tilePath(revision))}
    :source) as T["sources"];
}
