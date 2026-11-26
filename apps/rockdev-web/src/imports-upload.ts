import {z} from 'zod';
import {ImportsError, jsonBody, readImports} from './imports-api.js';

const chunkSize=8*1024*1024;
const status=z.object({uploadId:z.string().uuid(),manifestSha256:z.string(),committedBytes:z.number().int().nonnegative(),
  sizeBytes:z.number().int().positive(),status:z.enum(['active','completed','cancelled','expired'])});
const saved=z.object({requestId:z.string().uuid(),uploadId:z.string().uuid().optional()});
const media:Record<string,string>={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',tif:'image/tiff',
  tiff:'image/tiff',bmp:'image/bmp',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',zip:'application/zip','7z':'application/x-7z-compressed'};
async function digest(value:ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',value)),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export async function addImportFile(file:File,actor:string,signal:AbortSignal,progress:(phase:string,percent:number)=>void) {
  const mediaType=media[file.name.split('.').at(-1)?.toLowerCase()??''];
  if(!mediaType)throw new Error('Unsupported source file');
  if(!file.size||file.size>10_000_000_000)throw new Error('Source file must be between 1 byte and 10 GB');
  const chunkSha256s:string[]=[];
  for(let offset=0;offset<file.size;offset+=chunkSize) {
    signal.throwIfAborted();
    chunkSha256s.push(await digest(await file.slice(offset,offset+chunkSize).arrayBuffer()));
    progress('Checking file',Math.round(100*Math.min(file.size,offset+chunkSize)/file.size));
  }
  const manifest={fileName:file.name,mediaType,sizeBytes:file.size,chunkSizeBytes:chunkSize,chunkSha256s};
  const manifestSha256=await digest(new TextEncoder().encode(JSON.stringify(manifest)).buffer);
  const key='rockdev.import-upload.'+actor+'.'+manifestSha256;
  let checkpoint:z.infer<typeof saved>={requestId:crypto.randomUUID()};
  try {const entry=saved.safeParse(JSON.parse(localStorage.getItem(key)??'null'));if(entry.success)checkpoint=entry.data;}catch{}
  const persist=()=>{try{localStorage.setItem(key,JSON.stringify(checkpoint));}catch{}};
  let session:z.infer<typeof status>|undefined;
  if(checkpoint.uploadId) {
    try {session=await readImports('/uploads/'+checkpoint.uploadId,status,{signal});}
    catch(error){if(!(error instanceof ImportsError&&[404,410].includes(error.status)))throw error;}
  }
  if(!session||session.status==='expired'||session.status==='cancelled') {
    if(checkpoint.uploadId)checkpoint={requestId:crypto.randomUUID()};
    persist();
    session=await readImports('/uploads',status,{...jsonBody('POST',{requestId:checkpoint.requestId,manifest,contentHint:'auto'}),signal});
    checkpoint.uploadId=session.uploadId;persist();
  }
  const id=session.uploadId;
  if(session.manifestSha256!==manifestSha256||session.sizeBytes!==file.size)throw new Error('Source upload changed');
  while(session.status==='active'&&session.committedBytes<file.size) {
    const offset:number=session.committedBytes;
    const bytes=file.slice(offset,offset+chunkSize,'application/octet-stream');
    progress('Uploading file',Math.round(100*offset/file.size));
    session=await readImports('/uploads/'+id+'/chunks/'+offset,status,{method:'PUT',body:bytes,signal,
      headers:{'content-type':'application/octet-stream','x-upload-sha256':chunkSha256s[offset/chunkSize]!}});
    if(session.uploadId!==id||session.manifestSha256!==manifestSha256||session.committedBytes!==offset+bytes.size)
      throw new Error('Source upload changed');
  }
  progress('Verifying file',100);
  const result=await readImports('/uploads/'+id+'/complete',z.object({capture:z.object({id:z.string().uuid()})}),{...jsonBody('POST',{}),signal});
  try{localStorage.removeItem(key);}catch{}
  return result.capture.id;
}
