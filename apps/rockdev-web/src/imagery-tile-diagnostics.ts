export type SafeImageryFailure={sourceId:string;sourceVersion:string;reason:string};
export type SafeImageryNotice=SafeImageryFailure&{reason:'outside_reviewed_coverage'|'subpixel_coverage'|'unsupported_scale'};
export type SafeImageryDiagnostics={tile:[number,number,number];failures:SafeImageryFailure[];notices?:SafeImageryNotice[]};
/** No response body or provider URL enters browser diagnostics. */
export function parseImageryDiagnostics(header:string|null):SafeImageryDiagnostics|undefined {
  if(!header||header.length>3500)return;
  try{
    const value=JSON.parse(decodeURIComponent(header)) as {tile?:unknown;failures?:unknown;notices?:unknown};
    if(!value||!Array.isArray(value.tile)||value.tile.length!==3||!value.tile.every(Number.isInteger)||
      value.tile[0]<0||value.tile[0]>24||value.tile[1]<0||value.tile[2]<0||value.tile[1]>=2**value.tile[0]||value.tile[2]>=2**value.tile[0]||
      !Array.isArray(value.failures)||value.failures.length>8)return;
    const failures:SafeImageryFailure[]=[];
    for(const item of value.failures){if(!item||typeof item!=='object')return;
      for(const key of ['sourceId','sourceVersion','reason'])if(typeof item[key]!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/u.test(item[key]))return;
      failures.push({sourceId:item.sourceId,sourceVersion:item.sourceVersion,reason:item.reason});
    }
    const notices:SafeImageryNotice[]=[];
    if(value.notices!==undefined){
      if(!Array.isArray(value.notices)||value.notices.length>8)return;
      for(const item of value.notices){if(!item||typeof item!=='object')return;
        for(const key of ['sourceId','sourceVersion'])if(typeof item[key]!=='string'||!/^[A-Za-z0-9._:-]{1,160}$/u.test(item[key]))return;
        if(!['outside_reviewed_coverage','subpixel_coverage','unsupported_scale'].includes(item.reason))return;
        notices.push({sourceId:item.sourceId,sourceVersion:item.sourceVersion,reason:item.reason});
      }
    }
    return {tile:value.tile as [number,number,number],failures,...(value.notices!==undefined?{notices}:{})};
  }catch{return;}
}
