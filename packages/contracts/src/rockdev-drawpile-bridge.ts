import {z} from 'zod';
import {Sha256Schema,UuidSchema} from './common.js';
import {RockdevLineColorSchema} from './rockdev-topo-colors.js';
import {RockdevEditorPresentationSchema} from './rockdev-topo.js';
export const ROCKDEV_DRAWPILE_BRIDGE_CONTRACT='topomare.rockdev.drawpile-bridge.v1' as const;
export const ROCKDEV_DRAWPILE_ORIGIN='https://rockdevdraw.topomare.de';
const Common={schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_DRAWPILE_BRIDGE_CONTRACT),workflowId:UuidSchema};
const Target={...Common,launchId:UuidSchema,problemId:UuidSchema};
export const RockdevDrawpileFrameEventSchema=z.union([
  z.object({...Target,type:z.literal('ROUTE_NUMBERS'),routes:z.array(z.object({problemId:UuidSchema,number:z.number().int().min(1).max(1_000_000)}).strict()).max(1000)}).strict().refine(v=>new Set(v.routes.map(r=>r.problemId)).size===v.routes.length&&new Set(v.routes.map(r=>r.number)).size===v.routes.length,'Route identities and numbers must be unique'),
  z.object({...Target,type:z.literal('COLOR_REQUEST'),mutationId:UuidSchema,color:RockdevLineColorSchema}).strict(),
  z.object({...Common,type:z.literal('INITIALIZED')}).strict(),
  z.object({...Target,type:z.enum(['CANVAS_READY','REQUEST_CLOSE','DISCONNECTED'])}).strict(),
  z.object({...Common,type:z.enum(['ERROR','FATAL_ERROR']),launchId:UuidSchema.optional(),problemId:UuidSchema.optional(),message:z.string().min(1).max(1000)}).strict()
    .refine(e=>(e.launchId===undefined)===(e.problemId===undefined),'An error must identify both target identities or neither'),
]);
export type RockdevDrawpileFrameEvent=z.infer<typeof RockdevDrawpileFrameEventSchema>;
export const RockdevDrawpileParentCommandSchema=z.union([
  z.object({...Target,type:z.literal('PRESENTATION'),presentation:RockdevEditorPresentationSchema}).strict(),
  z.object({...Target,type:z.literal('COLOR_RESULT'),mutationId:UuidSchema,saved:z.boolean(),presentation:RockdevEditorPresentationSchema.optional()}).strict(),
  z.object({...Target,type:z.literal('OPEN'),editorUrl:z.string().url().max(2000)}).strict(),
  z.object({...Target,type:z.literal('DISCONNECT')}).strict(),
]);
export type RockdevDrawpileParentCommand=z.infer<typeof RockdevDrawpileParentCommandSchema>;
export const RockdevDrawpileWorkflowAssetsSchema=z.object({schemaVersion:z.literal(1),
  contract:z.literal('topomare.rockdev.drawpile-workflow-assets.v1'),applicationSha256:Sha256Schema,
  entryPath:z.string().regex(/^\/drawpile\/releases\/[a-f0-9]{64}\/index\.html$/u),
  files:z.array(z.object({name:z.enum(['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js']),
    byteSize:z.number().int().positive().max(256*1024**2),sha256:Sha256Schema}).strict()).length(10),
}).strict().superRefine((m,ctx)=>{
  if(m.entryPath!==`/drawpile/releases/${m.applicationSha256}/index.html`||new Set(m.files.map(f=>f.name)).size!==m.files.length)
    ctx.addIssue({code:'custom',message:'Workflow files must identify one immutable application'});
});
