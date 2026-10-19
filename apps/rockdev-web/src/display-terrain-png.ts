/** Browser presentation adapter for Rockdev's reviewed RGBA Terrarium tiles.
 * The immutable archive keeps its validity alpha. Canvas decoding otherwise
 * zeros hidden RGB, turning transparent sea-level/nodata into -32768 m.
 * Decode this deliberately narrow PNG format without alpha premultiplication,
 * and supply opaque sea-level pixels only to the display renderer. Analytical
 * sampling, offline archive bytes and source evidence never use this adapter.
 */
export async function rawTerrainPixels(png:Uint8Array,tileSize:256|512=256):Promise<{width:number;height:number;data:Uint8ClampedArray<ArrayBuffer>}> {
  if(png.byteLength<45||png.byteLength>2*1024**2||
    ![137,80,78,71,13,10,26,10].every((byte,index)=>png[index]===byte))throw Error('Invalid display terrain PNG');
  const view=new DataView(png.buffer,png.byteOffset,png.byteLength),chunks:Uint8Array[]=[];
  let offset=8,width=0,height=0,ended=false;
  const crc=(bytes:Uint8Array)=>{
    let value=0xffffffff;
    for(const byte of bytes){value^=byte;for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);}
    return (value^0xffffffff)>>>0;
  };
  while(offset+12<=png.length){
    const length=view.getUint32(offset),end=offset+12+length;
    if(end>png.length)throw Error('Truncated display terrain PNG');
    const type=String.fromCharCode(...png.subarray(offset+4,offset+8)),data=png.subarray(offset+8,end-4);
    if(crc(png.subarray(offset+4,end-4))!==view.getUint32(end-4))throw Error('Invalid display terrain PNG checksum');
    if(type==='IHDR'){
      if(offset!==8||length!==13)throw Error('Invalid display terrain header');
      width=view.getUint32(offset+8);height=view.getUint32(offset+12);
      if(width!==tileSize||height!==tileSize||data[8]!==8||data[9]!==6||data[10]!==0||data[11]!==0||data[12]!==0)
        throw Error('Unsupported display terrain PNG format');
    }else if(type==='IDAT')chunks.push(data);
    else if(type==='IEND'){if(length!==0||end!==png.length)throw Error('Invalid display terrain trailer');ended=true;break;}
    else throw Error('Unexpected display terrain PNG chunk');
    offset=end;
  }
  if(!width||!ended||chunks.length===0)throw Error('Incomplete display terrain PNG');
  const expected=(width*4+1)*height,raw=new Uint8Array(expected);
  // Stop decompression at the exact bounded tile size, including scanline
  // filters. A malformed compressed stream cannot allocate arbitrary output.
  const blob=new Blob(chunks.map(chunk=>new Uint8Array(chunk).buffer));
  const reader=blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader();let received=0;
  try{
    while(true){const next=await reader.read();if(next.done)break;
      if(received+next.value.length>expected)throw Error('Oversized display terrain PNG');
      raw.set(next.value,received);received+=next.value.length;
    }
    if(received!==expected)throw Error('Truncated display terrain scanlines');
  }catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
  const pixels=new Uint8Array(width*height*4),stride=width*4;
  for(let y=0;y<height;y++){
    const filter=raw[y*(stride+1)]!;if(filter>4)throw Error('Unsupported display terrain PNG filter');
    for(let x=0;x<stride;x++){
      const at=y*stride+x,a=x>=4?pixels[at-4]!:0,b=y?pixels[at-stride]!:0,c=y&&x>=4?pixels[at-stride-4]!:0;
      let predictor=0;
      if(filter===1)predictor=a;
      if(filter===2)predictor=b;
      if(filter===3)predictor=Math.floor((a+b)/2);
      if(filter===4){const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);predictor=pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
      pixels[at]=(raw[y*(stride+1)+x+1]!+predictor)&255;
    }
  }
  for(let at=0;at<pixels.length;at+=4){
    if(pixels[at+3]!==0&&pixels[at+3]!==255)throw Error('Unexpected display terrain validity alpha');
  }
  return {width,height,data:new Uint8ClampedArray(pixels.buffer)};
}

export async function displayTerrainPixels(png:Uint8Array){
  const result=await rawTerrainPixels(png),pixels=result.data;
  for(let at=0;at<pixels.length;at+=4){
    if(pixels[at+3]===0){pixels[at]=128;pixels[at+1]=0;pixels[at+2]=0;}
    pixels[at+3]=255;
  }
  return result;
}

export async function displayTerrainImage(png:Uint8Array):Promise<ImageBitmap>{
  const pixels=await displayTerrainPixels(png);
  return createImageBitmap(new ImageData(pixels.data,pixels.width,pixels.height),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
}
