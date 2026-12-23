import {z} from 'zod'

// Validate the projections displayed here. The service owns topology, evidence and upload checks.
const id = z.string().uuid()
const revision = z.number().int().positive().safe()
const origin = z.enum(['https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org'])
const user = z.string().regex(/^[1-9]\d*$/)
const kind = z.enum(['PATH_BUNDLE','POINT','EDIT'])
const coordinates = z.array(z.tuple([z.number().min(-180).max(180),z.number().min(-85).max(85)])).min(1).max(4096)
const ref = z.object({segmentId:id, revision})
const sources=z.array(z.object({sourceId:z.string(),edition:z.string()}))
export const section = z.object({
  metadata:ref.extend({sources:sources.optional(),attributes:z.object({
    realName:z.string().nullish(), highway:z.string().nullish(), tags:z.record(z.string(),z.string()).optional()
  })}),
  coordinates:coordinates.min(2)
})
export const currentSection=section.extend({children:z.array(id)})
export const network = z.object({
  sections:z.array(section).max(200),nextCursor:id.nullable(),
  owners:z.record(z.string(),z.array(z.object({name:z.string().nullable()}))).optional()
})
export const capabilities = z.object({canReview:z.boolean(),canPublish:z.boolean(),publishingEnabled:z.boolean(),origin})
export const account = z.object({
  accountMode:z.literal('SHARED'), configured:z.boolean(), connected:z.boolean(),
  origin:origin.optional(),osmUserId:user.optional(),displayName:z.string().max(240).optional()
})
export const summaries = z.object({
  items:z.array(z.object({id,kind,title:z.string(),state:z.string(),verification:z.string().nullable(),
    updatedAt:z.string().datetime(),osmUrl:z.string().nullable()})).max(300),
  limited:z.boolean()
})
const target = z.object({type:z.enum(['way','node']),id:revision})
const comment = z.string().trim().min(10).max(255)
const review = z.object({
  approvalSha256:z.string().regex(/^[a-f0-9]{64}$/), diffXml:z.string().min(1).max(4000000),
  fetchedAt:z.string().datetime(),comment:comment.optional(),origin:origin.optional(),
  input:z.object({comment,target:target.nullable(),publicRelease:z.literal(true),
    junctions:z.array(z.object({vertex:z.number().int().nonnegative(),nodeId:revision})).max(128),
    tagChanges:z.record(z.string(),z.string().nullable())}).optional(),
  sections:z.array(section).max(128).optional(),
  sourceRegistry:z.array(z.object({sourceId:z.string(),edition:z.string(),permissionReference:z.string()})).max(128)
})
export const detail = z.object({
  id,origin,revision,state:z.enum(['NEEDS_EVIDENCE','READY','CHANGES_REQUESTED','APPROVED','PUBLISHING','UNCERTAIN','PUBLISHED']),
  issues:z.array(z.string()).max(128),changesetId:user.optional(),review:review.optional(),
  sections:z.array(ref).min(1).max(128).optional(),
  request:z.object({kind:z.enum(['MODIFY','DELETE']),element:target,notes:z.string(),sources:sources.optional(),tagChanges:z.record(z.string(),z.string().nullable())}).optional(),
  feature:z.object({preset:z.string(),coordinates,metadata:z.object({sources}).optional()}).optional(),publishedObject:target.extend({origin:origin.optional()}).optional()
})
export const candidates = z.array(detail).max(100)
export type Selection = {id:string; kind:z.infer<typeof kind>; title:string}
export type Detail = z.infer<typeof detail>
export type Section = z.infer<typeof section>
export type Capabilities = z.infer<typeof capabilities>
export type Account = z.infer<typeof account>
