export const formats = ['image/jpeg','image/png','image/webp']
export const maxBytes = 32 * 1024 * 1024

export function validPhoto(file:File) {
  return formats.includes(file.type) && file.size > 0 && file.size <= maxBytes &&
    file.name.trim().length > 0 && file.name.trim().length <= 255
}

export function localCaptureTime(millis:number) {
  const local = new Date(millis)
  return new Date(millis - local.getTimezoneOffset()*60_000).toISOString().slice(0,19)
}

export function movePhoto(ids:string[], id:string, offset:-1|1) {
  const index = ids.indexOf(id)
  const to = index + offset
  if (index < 0 || to < 0 || to >= ids.length) return ids
  const next = ids.slice()
  next.splice(index,1)
  next.splice(to,0,id)
  return next
}

interface Intent {
  uploadId:string
  uploadUrl:string
  uploadMethod:'PUT'
  requiredHeaders:Record<string,string>
  expiresAt:string
}
interface Receipt {uploadId:string; photoId:string; blobSha256:string}
interface Transport {
  authorize:(body:object,signal:AbortSignal)=>Promise<Intent>
  complete:(uploadId:string,signal:AbortSignal)=>Promise<Receipt>
  put:typeof fetch
}
export type Stage = 'prepare'|'authorize'|'transfer'|'verify'

/** What the service is told about a photograph before its bytes: name, size, format, dimensions, digest and time. */
export async function declarePhoto(file:File,capturedAt:string) {
  if (!validPhoto(file)) throw Error('invalid_photo')
  const bitmap = await createImageBitmap(file)
  const {width,height} = bitmap
  bitmap.close()
  const digest = await crypto.subtle.digest('SHA-256',await file.arrayBuffer())
  const sha256 = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('')
  return {fileName:file.name.trim(),byteSize:file.size,mimeType:file.type,
    width,height,sha256,capturedAt:new Date(capturedAt).toISOString()}
}
const describe = async (file:File,capturedAt:string) => ({mutationId:crypto.randomUUID(),...await declarePhoto(file,capturedAt)})

// The gateway authenticates the signed URL. Never forward a browser session or follow a redirect.
// Keep a single declaration per selection and retry an unconfirmed completion without another PUT.
export function photoUpload(file:File, capturedAt:string, transport:Transport) {
  let declaration:Awaited<ReturnType<typeof describe>>|undefined
  let transferred:string|undefined
  return async (signal:AbortSignal,progress:(stage:Stage)=>void) => {
    signal.throwIfAborted()
    progress('prepare')
    declaration ??= await describe(file,capturedAt)
    signal.throwIfAborted()
    if (!transferred) {
      progress('authorize')
      const intent = await transport.authorize(declaration,signal)
      const target = new URL(intent.uploadUrl)
      if (target.protocol!=='https:' || target.username || target.password || target.hash ||
          intent.uploadMethod!=='PUT' || !(Date.parse(intent.expiresAt)>Date.now())) throw Error('invalid_upload')
      signal.throwIfAborted()
      progress('transfer')
      const result = await transport.put(target.href,{method:'PUT',body:file,headers:intent.requiredHeaders,
        credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal})
      if (!result.ok) throw Error('upload_incomplete')
      transferred = intent.uploadId
    }
    signal.throwIfAborted()
    progress('verify')
    const receipt = await transport.complete(transferred,signal)
    if (receipt.uploadId!==transferred || receipt.blobSha256!==declaration.sha256) throw Error('invalid_receipt')
    return receipt.photoId
  }
}
