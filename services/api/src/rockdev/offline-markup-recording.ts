import {createHash} from "node:crypto";
import {RockdevOfflineMarkupV1Schema,ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS,type RockdevOfflineMarkupV1} from "@topomare/rockdev-contracts";

const ARGB={RED:0xffe53935,BLUE:0xff1565c0,GREEN:0xff2e7d32,YELLOW:0xfffdd835} as const;

/** Produce the pinned Drawpile dp:4.25.1 brush recording. Structural commands
 * never come from a device; the native attributed replay owns its destination
 * layer and user context. One absolute dab per message avoids delta overflow. */
export function offlineMarkupRecording(input:RockdevOfflineMarkupV1,style?:{dashed:true}):Buffer{
  const markup=RockdevOfflineMarkupV1Schema.parse(input);
  const messages:Buffer[]=[];
  let dabCount=0;
  const dab=(x:number,y:number,diameter:number,colour:number)=>{
    if(++dabCount>ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS)throw new Error("Markup exceeds the native replay point budget");
    const message=Buffer.alloc(26);
    message.writeUInt16BE(22,0);message[2]=149;message[3]=1; // DrawDabsPixel, context 1
    message[4]=0;message.writeUIntBE(1,5,3); // flags, source layer 1
    message.writeInt32BE(x,8);message.writeInt32BE(y,12);
    message.writeUInt32BE(colour,16);message[20]=1; // NORMAL blend mode
    message[21]=0;message[22]=0;message.writeUInt16BE(diameter,23);message[25]=255;
    messages.push(message);
  };
  for(const stroke of markup.strokes){
    const diameter=Math.max(3,Math.min(256,Math.round(stroke.widthFraction*Math.min(markup.image.width,markup.image.height))));
    const points=stroke.points.map(point=>({x:Math.round(point.x*(markup.image.width-1)),
      y:Math.round(point.y*(markup.image.height-1))}));
    let previous=points[0]!,lastPainted=previous,travelled=0;
    // The same rhythm as the editor's preset: three widths painted, then a gap.
    const paint=diameter*3,period=paint+diameter*2.4;
    const painted=()=>!style?.dashed||travelled%period<paint;
    dab(previous.x,previous.y,diameter,ARGB[stroke.colour]);
    for(const point of points.slice(1)){
      const distance=Math.hypot(point.x-previous.x,point.y-previous.y);
      if(distance===0)continue;
      const steps=Math.ceil(distance/Math.max(1,diameter/3));
      for(let step=1;step<=steps;step++){
        travelled+=distance/steps;
        if(painted()){
          lastPainted={x:Math.round(previous.x+(point.x-previous.x)*step/steps),
            y:Math.round(previous.y+(point.y-previous.y)*step/steps)};
          dab(lastPainted.x,lastPainted.y,diameter,ARGB[stroke.colour]);
        }
      }
      previous=point;
    }
    // A gap may end beyond the brush footprint, hiding the guide's exit.
    // Preserve the actual endpoint of each stroke, including separate branches.
    if(style?.dashed && Math.hypot(previous.x-lastPainted.x,previous.y-lastPainted.y)>diameter/2-1)
      dab(previous.x,previous.y,diameter,ARGB[stroke.colour]);
    const penUp=Buffer.alloc(7);
    penUp.writeUInt16BE(3,0);penUp[2]=140;penUp[3]=1;penUp.writeUIntBE(1,4,3);
    messages.push(penUp);
  }
  const headerJson=Buffer.from('{"version":"dp:4.25.1"}',"utf8");
  const header=Buffer.alloc(8);header.write("DPREC\0",0,"ascii");header.writeUInt16BE(headerJson.length,6);
  return Buffer.concat([header,headerJson,...messages]);
}

export function sourceRecordingChanged(markup:unknown,recordingSha256:string){
  const bytes=offlineMarkupRecording(RockdevOfflineMarkupV1Schema.parse(markup),{dashed:true});
  return createHash("sha256").update(bytes).digest("hex")!==recordingSha256;
}
