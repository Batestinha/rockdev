import {constants} from 'node:fs';
import {open} from 'node:fs/promises';

export async function nationalOperatorBytes(path:string,max:number,privateFile=false) {
  if(!path.startsWith('/'))throw new Error('operator inputs must be absolute paths');
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const s=await h.stat();
    if(!s.isFile()||s.size<1||s.size>max||(privateFile&&(s.uid!==process.getuid?.()||(s.mode&0o077)!==0)))
      throw new Error('operator input is not a bounded owned file');
    const result=Buffer.alloc(s.size);let at=0;
    while(at<result.length){const r=await h.read(result,at,result.length-at,at);if(!r.bytesRead)throw new Error('operator input changed');at+=r.bytesRead;}
    if((await h.stat()).size!==s.size)throw new Error('operator input changed');
    return result;
  }finally{await h.close();}
}
