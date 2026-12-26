// The parent side of the embedded Drawpile workflow bridge (topomare.rockdev.drawpile-bridge.v1).
// Everything here is pure: origin, identity and shape checks that decide what the editor frame may tell this page.

export const BRIDGE_CONTRACT = 'topomare.rockdev.drawpile-bridge.v1'
export const LINE_COLORS = ['#2204ff', '#bb0000', '#ff00e3', '#fab500'] as const
export type LineColor = typeof LINE_COLORS[number]
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const SHA256 = /^[a-f0-9]{64}$/

/**
 * The Drawpile origin belonging to this installation: the gateway serves the editor on the `rockdevdraw` sibling of
 * the application host. It is derived from where this page itself is served, never from a link or a response.
 */
export function drawpileOrigin(location: {protocol: string; hostname: string}): string | null {
  const match = /^(?:rockdb|rockdev)\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/.exec(location.hostname)
  return location.protocol === 'https:' && match ? 'https://rockdevdraw.' + match[1] : null
}

export interface Launch {launchId: string; problemId: string; editorUrl: string; expiresAt: string}
export function parseLaunch(value: unknown): Launch {
  const launch = value as Partial<Launch> | null
  if (!launch || typeof launch !== 'object' || !UUID.test(String(launch.launchId)) || !UUID.test(String(launch.problemId)) ||
      typeof launch.editorUrl !== 'string' || launch.editorUrl.length > 2048 || typeof launch.expiresAt !== 'string')
    throw Error('The topo launch is not valid.')
  return {launchId: launch.launchId!, problemId: launch.problemId!, editorUrl: launch.editorUrl, expiresAt: launch.expiresAt}
}

/** A launch may only point at this installation's editor, at exactly the session, problem and layer it was issued for. */
export function validateScopedLaunch(launch: Launch, origin: string): Launch {
  const url = new URL(launch.editorUrl), entries = [...url.searchParams.entries()]
  if (url.origin !== origin || url.username || url.password || url.hash ||
      !/^\/(?:drawpile\/(?:releases\/[a-f0-9]{64}\/index\.html)?)?$/u.test(url.pathname) || entries.length !== 5 ||
      entries.map(entry => entry[0]).join(',') !== 'session,launch,problem,code,layer' ||
      !/^[0-7][0-9a-hjkmnp-tv-z]{25}$/u.test(entries[0]![1]) || entries[1]![1] !== launch.launchId || entries[2]![1] !== launch.problemId ||
      !/^R[0-9]{3,}$/u.test(entries[3]![1]) || !/^[1-9][0-9]{0,6}$/u.test(entries[4]![1]) || Number(entries[4]![1]) > 8388607)
    throw Error('The topo launch does not match its scoped target.')
  return launch
}

export type FrameEvent =
  | {type: 'INITIALIZED'}
  | {type: 'CANVAS_READY' | 'REQUEST_CLOSE' | 'DISCONNECTED'; launchId: string; problemId: string}
  | {type: 'ROUTE_NUMBERS'; launchId: string; problemId: string; routes: {problemId: string; number: number}[]}
  | {type: 'COLOR_REQUEST'; launchId: string; problemId: string; mutationId: string; color: LineColor}
  | {type: 'ERROR' | 'FATAL_ERROR'; launchId?: string; problemId?: string; message: string}

const exact = (value: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(value)
  return own.length === keys.length && keys.every(key => own.includes(key))
}
function parseFrameEvent(data: unknown, workflowId: string): FrameEvent | undefined {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  const value = data as Record<string, unknown>
  if (value.schemaVersion !== 1 || value.contract !== BRIDGE_CONTRACT || value.workflowId !== workflowId) return undefined
  const common = ['schemaVersion', 'contract', 'workflowId', 'type'], target = [...common, 'launchId', 'problemId']
  const targeted = UUID.test(String(value.launchId)) && UUID.test(String(value.problemId))
  const ids = {launchId: String(value.launchId), problemId: String(value.problemId)}
  switch (value.type) {
    case 'INITIALIZED': return exact(value, common) ? {type: 'INITIALIZED'} : undefined
    case 'CANVAS_READY': case 'REQUEST_CLOSE': case 'DISCONNECTED':
      return targeted && exact(value, target) ? {type: value.type, ...ids} : undefined
    case 'ROUTE_NUMBERS': {
      const routes = value.routes
      if (!targeted || !exact(value, [...target, 'routes']) || !Array.isArray(routes) || routes.length > 1000) return undefined
      const parsed: {problemId: string; number: number}[] = []
      for (const route of routes as Record<string, unknown>[]) {
        if (!route || typeof route !== 'object' || !exact(route, ['problemId', 'number']) || !UUID.test(String(route.problemId)) ||
            !Number.isInteger(route.number) || (route.number as number) < 1 || (route.number as number) > 1_000_000) return undefined
        parsed.push({problemId: route.problemId as string, number: route.number as number})
      }
      if (new Set(parsed.map(route => route.problemId)).size !== parsed.length || new Set(parsed.map(route => route.number)).size !== parsed.length) return undefined
      return {type: 'ROUTE_NUMBERS', ...ids, routes: parsed}
    }
    case 'COLOR_REQUEST':
      return targeted && exact(value, [...target, 'mutationId', 'color']) && UUID.test(String(value.mutationId)) &&
        (LINE_COLORS as readonly unknown[]).includes(value.color)
        ? {type: 'COLOR_REQUEST', ...ids, mutationId: value.mutationId as string, color: value.color as LineColor} : undefined
    case 'ERROR': case 'FATAL_ERROR': {
      const identified = value.launchId !== undefined || value.problemId !== undefined
      if (typeof value.message !== 'string' || !value.message || value.message.length > 1000) return undefined
      if (identified ? !targeted || !exact(value, [...target, 'message']) : !exact(value, [...common, 'message'])) return undefined
      return {type: value.type, message: value.message, ...(identified ? ids : {})}
    }
    default: return undefined
  }
}

/**
 * A message is trusted only when it comes from the editor frame itself, at the editor's origin, for this workflow,
 * and (once a drawing is open) names exactly the launch and problem that are open.
 */
export function trustedFrameEvent(event: Pick<MessageEvent, 'origin' | 'source' | 'data'>, frame: unknown, origin: string,
  workflowId: string, launch?: Pick<Launch, 'launchId' | 'problemId'>): FrameEvent | undefined {
  if (!frame || event.source !== frame || event.origin !== origin) return undefined
  const message = parseFrameEvent(event.data, workflowId)
  if (!message) return undefined
  if (message.type === 'INITIALIZED') return message
  if ((message.type === 'ERROR' || message.type === 'FATAL_ERROR') && !message.launchId) return launch ? undefined : message
  if (!launch || message.launchId !== launch.launchId || message.problemId !== launch.problemId) return undefined
  return message
}

const FILES = ['assets.bundle', 'drawpile.css', 'drawpile.js', 'drawpile.svg', 'drawpile.wasm', 'drawpile.worker.js', 'favicon.ico', 'index.html', 'init.js', 'qtloader.js']
/** The signed description of the editor application: ten named files and the digest that names their release. */
export function parseWorkflowAssets(value: unknown): {applicationSha256: string; entryPath: string; files: unknown[]} {
  const manifest = value as Record<string, unknown> | null
  if (!manifest || typeof manifest !== 'object' || !exact(manifest, ['schemaVersion', 'contract', 'applicationSha256', 'entryPath', 'files']) ||
      manifest.schemaVersion !== 1 || manifest.contract !== 'topomare.rockdev.drawpile-workflow-assets.v1' ||
      !SHA256.test(String(manifest.applicationSha256)) || manifest.entryPath !== `/drawpile/releases/${manifest.applicationSha256}/index.html` ||
      !Array.isArray(manifest.files) || manifest.files.length !== 10) throw Error('The topo application manifest is not valid.')
  const names = new Set<string>()
  for (const file of manifest.files as Record<string, unknown>[]) {
    if (!file || typeof file !== 'object' || !exact(file, ['name', 'byteSize', 'sha256']) || !FILES.includes(String(file.name)) ||
        !Number.isInteger(file.byteSize) || (file.byteSize as number) <= 0 || (file.byteSize as number) > 256 * 1024 ** 2 || !SHA256.test(String(file.sha256)))
      throw Error('The topo application manifest is not valid.')
    names.add(file.name as string)
  }
  if (names.size !== 10) throw Error('The topo application manifest is not valid.')
  return {applicationSha256: manifest.applicationSha256 as string, entryPath: manifest.entryPath as string, files: manifest.files}
}

/** Fetch and verify the editor's manifest, then return the immutable entry document it names. */
export async function loadWorkflowEntry(origin: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<string> {
  const response = await fetcher(origin + '/drawpile/workflow-assets.json',
    {credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer', signal})
  if (!response.ok) throw Error('The topo editor application is unavailable.')
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length > 16384) throw Error('The topo application manifest is too large.')
  const manifest = parseWorkflowAssets(JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes)))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(manifest.files))))
  if ([...digest].map(byte => byte.toString(16).padStart(2, '0')).join('') !== manifest.applicationSha256)
    throw Error('The topo application manifest failed its integrity check.')
  return new URL(manifest.entryPath, origin).toString()
}
