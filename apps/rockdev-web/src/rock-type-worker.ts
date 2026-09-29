import {buildRockTypeIndex,colorRockTypeIndex,RockTypeTileV1Schema,OfflineLnegRegionSchema,
  type RockTypeTileV1,type OfflineLnegRegion,type RockTypeUnitGroup} from '@topomare/rockdev-contracts';
let region:OfflineLnegRegion|undefined;
const cache=new Map<string,{indices:Uint16Array;dictionary:RockTypeUnitGroup[]}>();
interface Render {id:number;kind:'render'|'inspect';z:number;x:number;y:number;selection:string[];packet?:RockTypeTileV1;coordinate?:[number,number]}
self.onmessage=async(event:MessageEvent<Render|{kind:'region';region:OfflineLnegRegion}>)=>{
  const message=event.data;
  try{
    if(message.kind==='region'){region=OfflineLnegRegionSchema.parse(message.region);cache.clear();return;}
    const {id,z,x,y,selection}=message;
    const packet=message.packet?RockTypeTileV1Schema.parse(message.packet):undefined;
    const key=`${z}/${x}/${y}/${packet?.sourceDigest??'offline'}`;
    let tile=cache.get(key);
    if(!tile){
      if(packet){
        if(packet.z!==z||packet.x!==x||packet.y!==y)throw Error('Rock-type tile identity changed');
        const bytes=Uint8Array.from(atob(packet.indexPng),c=>c.charCodeAt(0));
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
        try{
          if(bitmap.width!==256||bitmap.height!==256)throw Error('Invalid rock-type tile dimensions');
          const canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d',{willReadFrequently:true});if(!ctx)throw Error('Geology canvas unavailable');
          ctx.drawImage(bitmap,0,0);const rgba=ctx.getImageData(0,0,256,256).data,indices=new Uint16Array(65536);
          for(let i=0;i<indices.length;i++)indices[i]=rgba[i*4]!+rgba[i*4+1]!*256;
          tile={indices,dictionary:packet.dictionary};
        }finally{bitmap.close();}
      }else{
        if(!region)throw Error('Open a v7 saved area to filter its frozen rock types');
        tile=buildRockTypeIndex(z,x,y,region.features);
        const n=2**z,bounds=region.bounds;
        for(let py=0;py<256;py++){
          const lat=Math.atan(Math.sinh(Math.PI*(1-2*(y+(py+.5)/256)/n)))*180/Math.PI;
          for(let px=0;px<256;px++){
            const lon=(x+(px+.5)/256)/n*360-180;
            if(lon<bounds.west||lon>bounds.east||lat<bounds.south||lat>bounds.north)tile.indices[py*256+px]=0;
          }
        }
      }
      cache.set(key,tile);while(cache.size>64)cache.delete(cache.keys().next().value!);
    }
    if(message.kind==='inspect'){
      if(!region||!message.coordinate)throw Error('No saved geology coordinate to inspect');
      const coordinate=message.coordinate,n=2**z,px=Math.floor(((coordinate[0]+180)/360*n-x)*256),
        py=Math.floor(((1-Math.asinh(Math.tan(coordinate[1]*Math.PI/180))/Math.PI)/2*n-y)*256);
      const group=tile.dictionary[tile.indices[py*256+px]!-1];
      const note=group?group.units.map(unit=>`${unit.name} · 1:${unit.scale.toLocaleString()} · ${unit.lithology??'Unspecified lithology'} (${unit.collectionId}/${unit.featureId})`).join('; ').slice(0,800)+` · ${group.typeIds.join(', ')}`:'No mapped unit in this saved area';
      const data=new TextEncoder().encode(JSON.stringify({layerId:'lneg-rock-types',revision:'1',samples:[{coordinate,
        status:group?'COMPLETE':'UNAVAILABLE',value:null,retrievedAt:region.observedAt,note:note.slice(0,1000)}]})).buffer;
      self.postMessage({id,data},{transfer:[data]});return;
    }
    const pixels=colorRockTypeIndex(tile.indices,tile.dictionary,selection,x,y),canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d');
    if(!ctx)throw Error('Geology canvas unavailable');
    ctx.putImageData(new ImageData(new Uint8ClampedArray(pixels),256,256),0,0);
    const data=await (await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
    self.postMessage({id,data}, {transfer:[data]});
  }catch(error){if(message.kind!=='region')self.postMessage({id:message.id,error:error instanceof Error?error.message:'Rock types could not render'});}
};
