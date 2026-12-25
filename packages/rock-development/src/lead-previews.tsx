// Imagery and terrain around a lead, from the map layers this installation has: a still frame of each, centred on
// the lead, with its outline when it has one. Nothing is fetched that the map itself may not show.
import {useEffect, useState} from 'react'
import {AdwaitaPreferencesGroup as Group} from '@topomare/ui'
import type {Context} from '@rock/contract'

interface TileSet {id:string; title:string; revision:string; minzoom:number; maxzoom:number; kind:string; role:string; attribution:string; rights?:{viewAllowed?:boolean}}
type Ring = number[][]
type Footprint = {type:'Polygon'; coordinates:Ring[]} | {type:'MultiPolygon'; coordinates:Ring[][]}
const roles:Record<string, [string, string]> = {IMAGERY_BASEMAP:['Imagery', 'Imagem'], LIDAR_SLOPE:['Terrain slope', 'Declive do terreno'], GEOLOGY_OVERLAY:['Geology', 'Geologia']}
const order = ['IMAGERY_BASEMAP', 'LIDAR_SLOPE', 'GEOLOGY_OVERLAY']

/** Position in tile units at a zoom: the whole world is 2^z tiles across. */
export function tilePosition([lon, lat]:readonly [number, number] | number[], zoom:number):[number, number] {
  const n = 2 ** zoom, latitude = Math.max(-85.0511, Math.min(85.0511, lat!)) * Math.PI / 180
  return [(lon! + 180) / 360 * n, (1 - Math.log(Math.tan(latitude) + 1 / Math.cos(latitude)) / Math.PI) / 2 * n]
}
const rings = (footprint:Footprint | null):Ring[] => !footprint ? [] : footprint.type === 'Polygon' ? footprint.coordinates : footprint.coordinates.flat()
/** The closest zoom at which the whole outline fits in the middle of a frame three tiles wide. */
export function previewZoom(location:readonly [number, number], footprint:Footprint | null, source:Pick<TileSet, 'minzoom'|'maxzoom'>) {
  let zoom = Math.min(18, source.maxzoom)
  const points = rings(footprint).flat()
  for (; points.length && zoom > source.minzoom; zoom--) {
    const [cx, cy] = tilePosition(location, zoom)
    if (points.every(point => { const [x, y] = tilePosition(point, zoom); return Math.abs(x - cx) < 1.2 && Math.abs(y - cy) < 1.2 })) break
  }
  return Math.max(source.minzoom, zoom)
}

function Frame({source, location, footprint, title}: {source:TileSet; location:readonly [number, number]; footprint:Footprint | null; title:string}) {
  const zoom = previewZoom(location, footprint, source)
  const [x, y] = tilePosition(location, zoom), left = Math.floor(x) - 1, top = Math.floor(y) - 1, world = 2 ** zoom
  const [missing, miss] = useState(0)
  const place = (point:number[]) => { const [px, py] = tilePosition(point, zoom); return ((px - left) / 3 * 300).toFixed(1) + ',' + ((py - top) / 3 * 300).toFixed(1) }
  const tiles = [0, 1, 2].flatMap(row => [0, 1, 2].map(column => ({row, column, x:((left + column) % world + world) % world, y:top + row})))
  return <figure className="rd-preview" data-preview={source.role} data-zoom={zoom} data-missing={missing === 9 || undefined}>
    <div>
      {tiles.map(tile => tile.y < 0 || tile.y >= world ? <span key={tile.row + '-' + tile.column}/> : <img key={tile.row + '-' + tile.column} alt="" loading="lazy" decoding="async" draggable={false}
        src={'/api/v1/explorer/tiles/' + encodeURIComponent(source.id) + '/' + encodeURIComponent(source.revision) + '/' + zoom + '/' + tile.x + '/' + tile.y}
        onError={event => { event.currentTarget.style.visibility = 'hidden'; miss(count => count + 1) }}/>)}
      <svg viewBox="0 0 300 300" aria-hidden="true">
        {rings(footprint).map((ring, index) => <polygon key={index} points={ring.map(place).join(' ')}/>)}
        <circle cx={(x - left) / 3 * 300} cy={(y - top) / 3 * 300} r="7"/>
      </svg>
    </div>
    <figcaption>{title} · {source.title}<small>{source.attribution}</small></figcaption>
  </figure>
}

export function Previews({ctx, location, footprint}: {ctx:Context; location:[number, number]; footprint:Footprint | null}) {
  const {t, request} = ctx
  const [sources, set] = useState<TileSet[]>()
  const [unread, setUnread] = useState(false)
  useEffect(() => {
    let live = true
    void request<{sources?:TileSet[]}>('/v2/explorer/maps').then(maps => { if (live) { set(maps.sources ?? []); setUnread(false) } }, () => { if (live) { set([]); setUnread(true) } })
    return () => { live = false }
  }, [request])
  const shown = (sources ?? []).filter(source => source.kind === 'raster' && order.includes(source.role) && source.rights?.viewAllowed !== false)
    .sort((a, b) => order.indexOf(a.role) - order.indexOf(b.role)).slice(0, 3)
  return <div data-dossier="previews"><Group title={t('Imagery and terrain', 'Imagem e terreno')}
    description={!sources || shown.length ? undefined
      : unread ? t('The imagery and terrain layers could not be read. They need a connection.', 'Não foi possível ler as camadas de imagem e de terreno. Precisam de ligação.')
      : t('No imagery or terrain layer is installed for this ground.', 'Não há camada de imagem ou de terreno instalada para este terreno.')}>
    {shown.length > 0 && <div className="rd-previews">{shown.map(source => <Frame key={source.id} source={source} location={location} footprint={footprint}
      title={roles[source.role] ? t(...roles[source.role]!) : source.title}/>)}</div>}
  </Group></div>
}
