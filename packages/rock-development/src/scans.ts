export interface Selection {
  id:string
  name:string
  kind:'FRESH'|'MAINTENANCE'
  state:'DRAFT'|'QUEUED'|'PAUSED'|'CANCELLED'|'COMPLETED'
  revision:number
  cellCount:number
  resolvedCount:number
  preparedCount:number
  preparing:boolean
  pauseAfterCompletion:boolean
}
export interface Queue {
  queueGeneration:number
  queuePaused:boolean
  items:Selection[]
  nextCursor:string|null
}
export type ScanCommand = 'PAUSE'|'RESUME'|'QUEUE'|'CANCEL'
export function scanActions(item:Selection): ScanCommand[] {
  switch(item.state) {
    case 'DRAFT': return item.cellCount ? ['QUEUE','CANCEL'] : ['CANCEL']
    case 'QUEUED': return ['PAUSE','CANCEL']
    case 'PAUSED': return ['RESUME','CANCEL']
    default: return []
  }
}

export function changeQueue(queue: Queue) {
  return {expectedGeneration:queue.queueGeneration,paused:!queue.queuePaused}
}

export function changeSelection(item: Selection, action: ScanCommand) {
  if (!scanActions(item).includes(action)) return null
  return {selectionId:item.id,expectedRevision:item.revision,action}
}

export function area(bounds:Record<'west'|'south'|'east'|'north',string>) {
  if (Object.values(bounds).some(s=>!s.trim() || !Number.isFinite(Number(s)))) return null
  const west = Number(bounds.west), south = Number(bounds.south)
  const east = Number(bounds.east), north = Number(bounds.north)
  if (west>=east || south>=north || south< -90 || north>90 || west< -180 || east>180) return null
  return {type:'Polygon',coordinates:[[[west,south],[east,south],[east,north],[west,north],[west,south]]]}
}
