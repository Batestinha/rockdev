import {constants} from 'node:fs';
import {open,realpath,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {PMTiles,TileType,Compression} from 'pmtiles';
import sharp from 'sharp';
import {MapPublicationReceiptSchema,PublishedImageryOverviewSchema,ImageryOverviewReceiptSchema,assertImageryOverviewParent,canonicalJson,
  type PublishedImageryOverview,type ImageryOverviewReceipt,type MapPublicationReceipt,type MapProduct,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import type {PublishedImageryCandidate} from './index.js';
export type PublishedMapRow={revision:string;receipt:MapPublicationReceipt;manifest:Record<string,unknown>;source_sha256:string;native_resolution:number;
  overview?:PublishedImageryOverview|null};
type Row=PublishedMapRow;
type MapProductKind=MapProduct['kind'];
const mapRowsSql=(extra='')=>`WITH selected AS (
  SELECT DISTINCT ON (p.native_crs,p.cell_x,p.cell_y,p.modality,p.source_sha256) p.*,s.manifest,
    CASE WHEN overview.revision IS NOT NULL THEN jsonb_build_object('revision',overview.revision::text,'receipt',overview.receipt) END overview
  FROM rockdev.discovery_map_publications p JOIN rockdev.discovery_sources s ON s.manifest_sha256=p.source_sha256
  LEFT JOIN rockdev.imagery_overview_publications overview ON overview.parent_revision=p.revision AND overview.revision<=$1::bigint
  WHERE p.revision<=$1::bigint AND p.modality=$6 AND ($7::text IS NULL OR p.source_sha256=$7)
    ${extra}
    AND ST_Intersects(p.geography,ST_MakeEnvelope($2,$3,$4,$5,4326))
  ORDER BY p.native_crs,p.cell_x,p.cell_y,p.modality,p.source_sha256,p.revision DESC)
  SELECT revision::text,receipt,manifest,source_sha256,native_resolution,overview FROM selected
  ORDER BY native_resolution,(manifest->>'acquiredAt')::timestamptz DESC NULLS LAST,revision::bigint DESC LIMIT $8`;
export const publishedMapRowsSql=mapRowsSql();
export const publishedImageryRowsSql=mapRowsSql(`AND p.receipt->>'status'='COMPLETED' AND EXISTS(
  SELECT 1 FROM jsonb_array_elements(p.receipt->'products') product
  WHERE product->>'kind'='IMAGERY' AND ((product->>'minimumZoom')::integer<=$9 OR overview.revision IS NOT NULL))`);
export function publishedTileBounds(z:number,x:number,y:number){const lat=(row:number)=>Math.atan(Math.sinh(Math.PI*(1-2*row/2**z)))*180/Math.PI;
  return [x/2**z*360-180,lat(y+1),(x+1)/2**z*360-180,lat(y)] as const;}
/** Only already-published display products participate. Request paths never
 * read or process a source TIFF and cannot substitute evidence imagery. */
export function publishedImageryCandidates(rows:readonly PublishedMapRow[],reader:PublishedRasterReader,z:number,x:number,y:number):PublishedImageryCandidate[]{
  const eligible=rows.filter(row=>row.receipt.status==='COMPLETED'&&row.receipt.modality==='VISUAL'&&
    row.receipt.products.some(p=>p.kind==='IMAGERY'&&(p.minimumZoom<=z||row.overview)));
  if(eligible.length>128)throw Error('Published imagery exceeds its bounded source budget');
  return eligible.flatMap(row=>{
    const receipt=MapPublicationReceiptSchema.parse(row.receipt),product=receipt.products.find(p=>p.kind==='IMAGERY');
    if(receipt.status!=='COMPLETED'||receipt.modality!=='VISUAL'||!product)return [];
    let display=product.display;
    if(z<product.minimumZoom){
      if(!row.overview)return [];
      const overview=PublishedImageryOverviewSchema.parse(row.overview);
      assertImageryOverviewParent(overview.receipt.input,row.revision,receipt);
      if(z<overview.receipt.minimumZoom||z>overview.receipt.maximumZoom)return [];
      display=overview.receipt.display;
    }
    const latitude=publishedTileBounds(z,x,y)[1],overzoom=z>product.maximumZoom?
      40075016.68557849*Math.cos(latitude*Math.PI/180)/(256*2**product.maximumZoom):0;
    return [{sourceId:String(row.manifest.sourceId),sourceVersion:String(row.manifest.sourceVersion),
      resolutionMetres:Math.max(row.native_resolution,product.resolutionMetres,overzoom),
      acquiredAt:typeof row.manifest.acquiredAt==='string'?row.manifest.acquiredAt:null,coverage:receipt.footprint,
      pixels:()=>reader.artifactPixels(display,z,x,y)}];
  });
}
export async function retainedMapArtifactPath(root:string,artifact:DiscoveryArtifact){
  const expected=`discovery/artifacts/sha256/${artifact.sha256.slice(0,2)}/${artifact.sha256}`;
  if(artifact.key!==expected)throw Error('Unexpected discovery artifact path');
  const path=resolve(root,expected);if(await realpath(path)!==path)throw Error('Discovery artifact path contains a symlink');
  const info=await stat(path);if(!info.isFile()||info.size!==artifact.byteSize)throw Error('Discovery artifact differs from its retained size');
  return path;
}
export class PublishedRasterReader {
  private readonly archives=new Map<string,PMTiles>();
  constructor(private readonly path:(artifact:DiscoveryArtifact)=>Promise<string>){}
  private async archive(artifact:DiscoveryArtifact) {
    let value=this.archives.get(artifact.sha256);
    if(!value) {
      const path=await this.path(artifact);
      value=new PMTiles({getKey:()=>artifact.sha256,getBytes:async(offset,length)=>{
        if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<1||length>8*1024**2)
          throw Error("Map archive read exceeds its bound");
        // PMTiles prefetches 16 KiB for its header/root even when a valid,
        // highly compressed cell archive is smaller. Only that prefetch may
        // stop at EOF; metadata, directory and tile ranges remain exact.
        const boundedLength=offset===0&&length===16384?Math.min(length,artifact.byteSize):length;
        if(offset+boundedLength>artifact.byteSize)throw Error("Map archive read exceeds its bound");
        const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
        try{const bytes=Buffer.alloc(boundedLength);if((await handle.read(bytes,0,boundedLength,offset)).bytesRead!==boundedLength)throw Error("Incomplete map archive");
          return {data:bytes.buffer as ArrayBuffer};}finally{await handle.close();}
      }});this.archives.set(artifact.sha256,value);
      while(this.archives.size>32)this.archives.delete(this.archives.keys().next().value!);
    }
    return value;
  }
  async verifyRasterArchive(artifact:DiscoveryArtifact,min:number,max:number){
    const archive=await this.archive(artifact),h=await archive.getHeader();
    if(h.tileType!==TileType.Png||h.minZoom!==min||h.maxZoom!==max||h.numAddressedTiles<1||h.numAddressedTiles>100000||h.jsonMetadataLength>65536)
      throw Error('Local raster archive differs from its declared product');
    for(const [offset,length] of [[h.rootDirectoryOffset,h.rootDirectoryLength],[h.jsonMetadataOffset,h.jsonMetadataLength],
      [h.leafDirectoryOffset,h.leafDirectoryLength],[h.tileDataOffset,h.tileDataLength]])
      if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset!<0||length!<0||offset!+length!>artifact.byteSize)
        throw Error('Local raster archive section exceeds its bound');
  }
  async verifyImageryOverview(raw:ImageryOverviewReceipt){
    const receipt=ImageryOverviewReceiptSchema.parse(raw);
    await this.verifyRasterArchive(receipt.display,receipt.minimumZoom,receipt.maximumZoom);
    const archive=await this.archive(receipt.display),header=await archive.getHeader();
    if(header.tileCompression!==Compression.None||header.numAddressedTiles!==receipt.tileCount)
      throw Error('Overview archive differs from its measured tile count');
    const metadata=await archive.getMetadata() as Record<string,unknown>;
    if(metadata.name!=='IMAGERY'||metadata.derivation!==receipt.input.derivation||metadata.encoding!=='DISPLAY_RGBA'||
      canonicalJson(metadata.input)!==canonicalJson(receipt.input))throw Error('Overview archive differs from its immutable input');
  }
  async artifactPixels(artifact:DiscoveryArtifact,z:number,x:number,y:number){
    const archive=await this.archive(artifact),header=await archive.getHeader();
    const tilePixels=async(level:number,column:number,row:number)=>{
      const tile=await archive.getZxy(level,column,row);if(!tile)return;
      if(tile.data.byteLength>2*1024**2)throw Error('Local raster PNG exceeds its bound');
      const image=sharp(Buffer.from(tile.data),{limitInputPixels:256*256,failOn:'warning'}),metadata=await image.metadata();
      if(metadata.width!==256||metadata.height!==256)throw Error('Local raster must contain 256-pixel PNGs');
      return image.ensureAlpha().raw().toBuffer();
    };
    if(z>=header.minZoom&&z<=header.maxZoom)return tilePixels(z,x,y);
    if(z>header.maxZoom){
      const factor=2**(z-header.maxZoom);
      if(factor>256)return;
      const parent=await tilePixels(header.maxZoom,Math.floor(x/factor),Math.floor(y/factor));
      if(!parent)return;
      const size=256/factor;
      return sharp(parent,{raw:{width:256,height:256,channels:4}})
        .extract({left:(x%factor)*size,top:(y%factor)*size,width:size,height:size})
        .resize(256,256,{kernel:'nearest'}).raw().toBuffer();
    }
    // A map's native minimum zoom may be one or two levels above the layer's
    // minimum. Downsample its existing children so the chosen scale persists.
    const factor=2**(header.minZoom-z);
    if(factor>4)throw Error('Local raster minimum zoom exceeds the composite budget');
    const target=Buffer.alloc(256*256*4),size=256/factor;
    for(let row=0;row<factor;row++)for(let column=0;column<factor;column++){
      const source=await tilePixels(header.minZoom,x*factor+column,y*factor+row);
      if(!source)continue;
      const reduced=await sharp(source,{raw:{width:256,height:256,channels:4}})
        .resize(size,size).raw().toBuffer();
      for(let py=0;py<size;py++)reduced.copy(target,((row*size+py)*256+column*size)*4,py*size*4,(py+1)*size*4);
    }
    return target;
  }
  async verifyProduct(receipt:MapPublicationReceipt,product:MapProduct,values=false) {
    const artifact=values?product.values:product.display;
    if(!artifact)throw Error('Numeric map product is missing its archive');
    const archive=await this.archive(artifact),header=await archive.getHeader();
    for(const [offset,length] of [[header.rootDirectoryOffset,header.rootDirectoryLength],[header.jsonMetadataOffset,header.jsonMetadataLength],
      [header.leafDirectoryOffset,header.leafDirectoryLength],[header.tileDataOffset,header.tileDataLength]] as const)
      if(typeof length!=='number'||!Number.isSafeInteger(offset)||!Number.isSafeInteger(length)||offset<0||length<0||offset+length>artifact.byteSize)
        throw Error('Map archive section exceeds its bound');
    if(header.tileType!==TileType.Png||header.tileCompression!==Compression.None||header.minZoom!==product.minimumZoom||
      header.maxZoom!==product.maximumZoom||header.jsonMetadataLength>65536||header.numAddressedTiles>5000||header.numAddressedTiles<1)
      throw Error('Published map archive header differs from its product');
    const metadata=await archive.getMetadata() as Record<string,unknown>;
    if(metadata.name!==product.kind||metadata.source!==receipt.sourceSha256||metadata.raster!==receipt.rasterSha256||
      metadata.derivation!==receipt.derivation||metadata.encoding!==(values?product.encoding:'DISPLAY_RGBA')||
      JSON.stringify(metadata.core)!==JSON.stringify(receipt.coreBounds))throw Error('Published map archive differs from its source binding');
  }
  async pixels(row:Row,kind:MapProductKind,z:number,x:number,y:number,values:boolean) {
    const product=MapPublicationReceiptSchema.parse(row.receipt).products.find(p=>p.kind===kind);
    const artifact=values?product?.values:product?.display;
    if(!product||!artifact||z<product.minimumZoom||z>product.maximumZoom)return;
    const tile=await(await this.archive(artifact)).getZxy(z,x,y);
    if(!tile)return;
    if(tile.data.byteLength>2*1024**2)throw Error("Map PNG exceeds its bound");
    const image=sharp(Buffer.from(tile.data),{limitInputPixels:256*256,failOn:"warning"}),metadata=await image.metadata();
    if(metadata.width!==256||metadata.height!==256)throw Error("Map tile dimensions differ from its contract");
    return image.ensureAlpha().raw().toBuffer();
  }

  async tile(rows:Row[],kind:MapProductKind,z:number,x:number,y:number,values=false){
    if(rows.length>128)throw Error('Map tile exceeds its source budget');
    const result=Buffer.alloc(256*256*4);
    for(const row of rows){const pixels=await this.pixels(row,kind,z,x,y,values);if(!pixels)continue;
      for(let i=0;i<pixels.length;i+=4)if(result[i+3]===0&&pixels[i+3]!>0)pixels.copy(result,i,i,i+4);}
    return sharp(result,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
  }
}
