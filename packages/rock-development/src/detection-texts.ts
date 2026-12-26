// How analysis is named and described, for the area tool in Explore and for Administration.
import type {Context} from '@rock/contract'

type T = Context['t']
export interface PlanView {
  id:string; regionId:string; regionTitle:string; datasetId:string; datasetTitle:string; datasetKind:string
  /** The name this dataset's evidence carries on a lead. Absent from an API older than 2026-12-26. */
  source?:string
  detector:{key:string; version:string; title:string}; runner:'BUILT_IN'|'LEGACY_SCANNER'|'UNAVAILABLE'; state:'ACTIVE'|'PAUSED'|'SUPERSEDED'|'CANCELLED'; stoppedBy:string|null
  extent:'CELL'|'EDITION'; resolutionMetres:number|null; listed:boolean; cellsTotal:number|null; listingFailure:string|null
  cells:{waiting:number; running:number; completed:number; failed:number; superseded:number; cancelled:number}
  secondsPerCell:number|null; measured:boolean; remainingSeconds:number|null; lastFailure:string|null; createdAt:string
}
export type DetectionState = 'UNAVAILABLE_DATA'|'INSUFFICIENT_QUALITY'|'NOT_RUNNABLE'|'EXTERNAL'|'WAITING'|'RUNNING'|'COMPLETED'|'FAILED'|'SUPERSEDED'
export interface Overview {
  areaSquareMetres:number; regions:{id:string; title:string}[]; controls:{paused:boolean; cellsPerHour:number}
  detectors:{key:string; title:string; maximumResolutionMetres:number|null; regionId:string; regionTitle:string; state:DetectionState
    datasets:{datasetId:string; title:string; kind:string; resolutionMetres:number|null; eligible:boolean; reason:string|null; selected:boolean; plan:PlanView|null}[]}[]
  remaining:{cells:number; seconds:number; completed:number; failed:number}
  queue:{waiting:number; running:number; prioritisedElsewhere:number}
}
const names:Record<string, [string, string]> = {
  'lidar-objects':['LiDAR object detection', 'Deteção de objetos em LiDAR'],
  'elevation-escarpments':['Elevation analysis', 'Análise de elevação'],
  'terrain-morphology':['Terrain morphology', 'Morfologia do terreno'],
  'exposed-rock':['Exposed-rock analysis', 'Análise de rocha exposta'],
  'geology-interpretation':['Geology interpretation', 'Interpretação geológica'],
  'feature-import':['Geographic feature import', 'Importação de elementos geográficos']
}
export const detectorName = (key:string, fallback:string, t:T) => names[key] ? t(...names[key]) : fallback
const metres = (value:number, lang:string) => value.toLocaleString(lang, {maximumFractionDigits:2}) + ' m'
/** About how long, from seconds. Never more exact than the estimate behind it. */
export function duration(seconds:number, t:T, lang:string) {
  if (seconds < 90) return t('about a minute', 'cerca de um minuto')
  if (seconds < 5400) return t('about', 'cerca de') + ' ' + Math.round(seconds / 60).toLocaleString(lang) + ' min'
  if (seconds < 172800) return t('about', 'cerca de') + ' ' + Math.round(seconds / 3600).toLocaleString(lang) + ' h'
  return t('about', 'cerca de') + ' ' + Math.round(seconds / 86400).toLocaleString(lang) + ' ' + t('days', 'dias')
}
/** One detector on one piece of ground, in a sentence. */
export function stateText(detector:Overview['detectors'][number], t:T, lang:string) {
  const plans = detector.datasets.flatMap(dataset => dataset.plan && dataset.plan.state !== 'CANCELLED' ? [dataset.plan] : [])
  const sum = (key:'waiting'|'running'|'completed'|'failed') => plans.reduce((total, plan) => total + plan.cells[key], 0)
  const cells = (count:number) => count.toLocaleString(lang) + ' ' + (count === 1 ? t('cell', 'célula') : t('cells', 'células'))
  switch (detector.state) {
    case 'UNAVAILABLE_DATA': return t('No installed dataset has the kind of data this needs.', 'Nenhum conjunto de dados instalado tem o tipo de dados necessário.')
    case 'INSUFFICIENT_QUALITY': {
      const coarse = detector.datasets.find(dataset => dataset.reason === 'TOO_COARSE')
      if (coarse?.resolutionMetres != null && detector.maximumResolutionMetres != null)
        return coarse.title + ': ' + metres(coarse.resolutionMetres, lang) + ' · ' + t('this needs', 'isto requer') + ' ' + metres(detector.maximumResolutionMetres, lang) + ' ' + t('or finer', 'ou mais fino')
      if (detector.datasets.some(dataset => dataset.reason === 'UNKNOWN_RESOLUTION')) return t('The resolution of the installed data is not known.', 'A resolução dos dados instalados não é conhecida.')
      return t('The installed data may not be processed.', 'Os dados instalados não podem ser processados.')
    }
    case 'NOT_RUNNABLE': return t('Qualifying data is installed, but this installation has nothing that runs this detector on it.',
      'Há dados adequados instalados, mas esta instalação não tem como correr este detetor sobre eles.')
    case 'EXTERNAL': return t('Processed by the national scanner, which keeps its own queue.', 'Processado pelo analisador nacional, que tem a sua própria fila.')
    case 'RUNNING': return t('Running', 'Em curso') + ' · ' + cells(sum('completed')) + ' ' + t('done', 'concluídas') + ' · ' + cells(sum('waiting') + sum('running')) + ' ' + t('to go', 'por fazer')
    case 'WAITING': return plans.length && !plans.some(plan => plan.listed) ? t('Waiting · its cells are being listed', 'Em espera · as células estão a ser listadas')
      : t('Waiting', 'Em espera') + ' · ' + cells(sum('completed')) + ' ' + t('done', 'concluídas') + ' · ' + cells(sum('waiting')) + ' ' + t('to go', 'por fazer')
    case 'FAILED': return t('Failed', 'Falhou') + ' · ' + cells(sum('failed'))
    case 'COMPLETED': return t('Completed', 'Concluído') + ' · ' + cells(sum('completed')) + (sum('failed') ? ' · ' + cells(sum('failed')) + ' ' + t('failed', 'falharam') : '')
    default: return t('Superseded', 'Substituído')
  }
}
