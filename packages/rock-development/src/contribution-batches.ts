// Builds the offline batches the contribution queue delivers: a place discovered in the field with its photographs,
// and photographs for a place that already exists. Pure, so the exact operations can be tested.
import type {ContributionRequest} from '@rock/contract'

export interface PhotoDeclaration {
  fileName:string; byteSize:number; mimeType:string; width:number; height:number; sha256:string; capturedAt:string
}
export interface DeclaredPhoto {file:Blob; declaration:PhotoDeclaration}
type NewId = () => string
const random: NewId = () => crypto.randomUUID()

function photographs(photos:readonly DeclaredPhoto[], boulder:object, observedAt:string, dependsOn:string[], id:NewId) {
  const operations:Record<string,unknown>[] = []
  const files:NonNullable<ContributionRequest['files']> = []
  for (const {file,declaration} of photos) {
    const operationId=id(), localPhotoId=id()
    operations.push({operationId, observedAt, ...(dependsOn.length ? {dependsOn} : {}), kind:'PHOTO_ADD', localPhotoId, boulder, photo:declaration})
    files.push({localPhotoId, operationId, fileName:declaration.fileName, byteSize:declaration.byteSize, file})
  }
  return {operations, files}
}

/** One batch: the boulder first, then each photograph depending on it. Sent once, whenever a connection returns. */
export function discoveryBatch(input:{
  title:string; name:string; notes:string; location:{type:'Point';coordinates:[number,number]}; positionSource:'MANUAL'|'GPS'
  photos:readonly DeclaredPhoto[]; observedAt:string
}, id:NewId = random): ContributionRequest & {localPlaceId:string} {
  const batchId=id(), create=id(), localPlaceId=id()
  const notes=input.notes.trim()
  const {operations,files}=photographs(input.photos,{referenceKind:'LOCAL_PLACE',localPlaceId},input.observedAt,[create],id)
  return {id:batchId, kind:'BATCH', title:input.title, target:{id:localPlaceId,name:input.name.trim()}, localPlaceId,
    locals:[localPlaceId,...files.map(file=>file.localPhotoId)],
    operations:[{operationId:create, observedAt:input.observedAt, kind:'BOULDER_CREATE', localPlaceId, name:input.name.trim(),
      ...(notes ? {notes} : {}), featureKind:'BOULDER', location:input.location, positionSource:input.positionSource}, ...operations],
    ...(files.length ? {files} : {})}
}

/**
 * Photographs for a place. A place that itself is still waiting on this device is named by its local identity, and
 * the queue holds these photographs until that place exists.
 */
export function photoBatch(input:{
  title:string; place:{id:string; name?:string|undefined; local?:boolean}; photos:readonly DeclaredPhoto[]; observedAt:string
}, id:NewId = random): ContributionRequest {
  if (!input.photos.length) throw Error('No photographs')
  const batchId=id()
  const boulder=input.place.local ? {referenceKind:'LOCAL_PLACE',localPlaceId:input.place.id} : {referenceKind:'PLACE',placeId:input.place.id}
  const {operations,files}=photographs(input.photos,boulder,input.observedAt,[],id)
  return {id:batchId, kind:'BATCH', title:input.title, target:{id:input.place.id,...(input.place.name ? {name:input.place.name} : {})},
    locals:files.map(file=>file.localPhotoId), ...(input.place.local ? {needs:[input.place.id]} : {}), operations, files}
}
