import {z} from "zod";
import {Sha256Schema,UuidSchema} from "./common.js";

export const ROCKDEV_UPLOAD_CHUNK_BYTES=1_048_576;
export const ROCKDEV_PROTECTED_UPLOAD_CONTRACT="topomare.rockdev.protected-upload.v1" as const;
export const RockdevProtectedUploadStatusV1Schema=z.object({schemaVersion:z.literal(1),
  contract:z.literal(ROCKDEV_PROTECTED_UPLOAD_CONTRACT),uploadId:UuidSchema,
  chunkByteSize:z.literal(ROCKDEV_UPLOAD_CHUNK_BYTES),
  totalByteSize:z.number().int().positive().max(1_073_741_824),
  staged:z.boolean(),received:z.array(z.object({index:z.number().int().min(0).max(1023),
    byteSize:z.number().int().positive().max(ROCKDEV_UPLOAD_CHUNK_BYTES),sha256:Sha256Schema}).strict()).max(1024),
}).strict().superRefine((status,context)=>{
  const seen=new Set<number>();
  for(const [ordinal,chunk] of status.received.entries()){
    const expected=Math.min(ROCKDEV_UPLOAD_CHUNK_BYTES,status.totalByteSize-chunk.index*ROCKDEV_UPLOAD_CHUNK_BYTES);
    if(seen.has(chunk.index)||chunk.byteSize!==expected)context.addIssue({code:"custom",path:["received",ordinal],
      message:"A chunk must identify one complete, nonoverlapping part of the declared upload"});
    seen.add(chunk.index);
  }
});
export type RockdevProtectedUploadStatusV1=z.infer<typeof RockdevProtectedUploadStatusV1Schema>;
