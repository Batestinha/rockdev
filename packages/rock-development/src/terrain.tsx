// The terrain canvas: a section line drawn on Explore's map becomes an elevation profile that can be read and measured.
// It is drawn from the elevation layer this installation serves to the map, at that layer's own resolution, and it
// says so: what the data cannot resolve, and what it does not hold, is stated instead of smoothed over.
import {useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react'
import {AdwaitaPreferencesGroup as Group, AdwaitaStatusPage, Button} from '@topomare/ui'
import {ArrowDownRight, Mountain, MoveHorizontal, Ruler} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Read, Row} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {mapPoint, recordPath, segment, type Rock} from './records.js'
import {between, chart, elevationAt, fallBearing, groundResolution, lineLength, measures, nearestStation, sampleProfile, sectionThrough, sectionZoom,
  stationCount, tileKey, tilesFor, type ElevationSource, type ElevationTile, type Pair, type Sample} from './terrain-profile.js'

interface TileSet extends ElevationSource { kind:string; rights?:{viewAllowed?:boolean} }
const lengths = [60, 120, 250, 500]
const WIDTH = 600, HEIGHT = 240

async function loadTile(source:ElevationSource, zoom:number, x:number, y:number):Promise<ElevationTile|null> {
  const response = await fetch('/api/v1/explorer/tiles/' + encodeURIComponent(source.id) + '/' + encodeURIComponent(source.revision) + '/' + zoom + '/' + x + '/' + y, {credentials:'same-origin'})
  // No tile is an answer: this ground has no elevation data.
  if (response.status === 204 || response.status === 404) return null
  if (!response.ok) throw new Error('tile ' + response.status)
  const blob = await response.blob()
  if (!blob.size) return null
  const bitmap = await createImageBitmap(blob, {premultiplyAlpha:'none', colorSpaceConversion:'none'})
  const canvas = document.createElement('canvas')
  canvas.width = bitmap.width; canvas.height = bitmap.height
  const context = canvas.getContext('2d', {willReadFrequently:true})
  if (!context || bitmap.width !== bitmap.height) { bitmap.close(); throw new Error('tile shape') }
  context.drawImage(bitmap, 0, 0)
  bitmap.close()
  return {size:canvas.width, data:context.getImageData(0, 0, canvas.width, canvas.height).data}
}

interface Profile { samples:Sample[]; zoom:number; pixelMetres:number; line:Pair[] }

function Section({ctx, at, uncertainty}: {ctx:Context; at:Pair; uncertainty:number|null}) {
  const {t, lang, request} = ctx
  const [sources, setSources] = useState<TileSet[]>()
  const [sourceId, choose] = useState<string>()
  const [length, setLength] = useState(120)
  const [profile, setProfile] = useState<Profile|null>()
  const [failed, fail] = useState(false)
  const [hover, setHover] = useState<number>()
  const [cursors, setCursors] = useState<number[]>([])
  const tiles = useRef(new Map<string, Promise<ElevationTile|null>>())
  const oriented = useRef(false)
  const shown = useRef<{line:Pair[]; zoom:number; count:number}|undefined>(undefined)
  useEffect(() => {
    let live = true
    request<{sources?:TileSet[]}>('/v2/explorer/maps').then(maps => { if (live) setSources((maps.sources ?? []).filter(source => source.kind === 'dem' && source.rights?.viewAllowed !== false)) },
      () => { if (live) setSources([]) })
    return () => { live = false }
  }, [request])
  const source = sources?.find(entry => entry.id === sourceId) ?? sources?.[0]
  const initial = useMemo(() => sectionThrough(at, 90, 120), [at[0], at[1]])
  const {canvas, drawing} = useDrawing({id:'terrain:' + at.join(','), shape:'line', label:t('Section line', 'Linha de corte'),
    initial:{type:'LineString', coordinates:initial}, reference:[{type:'Point', coordinates:at}]})
  const drawn = drawing?.geometry?.type === 'LineString' ? drawing.geometry.coordinates : null
  // Without the map (the list is showing) the section is still cut: east to west through the place.
  const [fallback, setFallback] = useState<Pair[]>(initial)
  const line = canvas.available ? drawn : fallback
  const lineKey = line ? JSON.stringify(line) : ''
  const read = (zoom:number) => (point:Pair, loaded:Map<string, ElevationTile|null>) => elevationAt(point, zoom, (x, y) => loaded.get(tileKey(zoom, x, y)))
  useEffect(() => {
    // While the line is being redrawn there is briefly none: the last profile stays until the next one is cut.
    if (!source || !line || line.length < 2 || !(lineLength(line) > 0)) return
    let live = true
    const timer = window.setTimeout(() => {
      const zoom = sectionZoom(line, source), wanted = tilesFor(line, zoom)
      const fetchTile = (x:number, y:number) => {
        const key = source.id + '@' + source.revision + ':' + tileKey(zoom, x, y)
        let pending = tiles.current.get(key)
        if (!pending) { pending = loadTile(source, zoom, x, y); tiles.current.set(key, pending); pending.catch(() => tiles.current.delete(key)) }
        return pending.then(tile => [tileKey(zoom, x, y), tile] as const)
      }
      Promise.all(wanted.map(tile => fetchTile(tile.x, tile.y))).then(entries => {
        if (!live) return
        const loaded = new Map(entries), size = entries.find(entry => entry[1])?.[1]?.size ?? 256
        const pixelMetres = groundResolution(at[1], zoom, size)
        const samples = sampleProfile(line, zoom, stationCount(lineLength(line), pixelMetres), (x, y) => loaded.get(tileKey(zoom, x, y)))
        const show = () => {
          // Marked points belong to a section. They go when the section changes, and stay when the same line is only
          // cut again (the map handing the line back, a late tile).
          const before = shown.current, same = !!before && before.zoom === zoom && before.count === samples.length && before.line.length === line.length &&
            before.line.every((point, index) => Math.abs(point[0] - line[index]![0]) < 1e-7 && Math.abs(point[1] - line[index]![1]) < 1e-7)
          shown.current = {line, zoom, count:samples.length}
          fail(false); setProfile({samples, zoom, pixelMetres, line})
          if (!same) { setCursors([]); setHover(undefined) }
        }
        // The first section is turned to run down the slope, where a face shows best. Only once, and never over the user's own line.
        if (!oriented.current && !drawing?.dirty) {
          oriented.current = true
          const bearing = fallBearing(at, Math.max(pixelMetres * 2, 8), point => read(zoom)(point, loaded))
          const next = bearing === null ? null : sectionThrough(at, bearing, length)
          if (next && JSON.stringify(next) !== lineKey) {
            if (canvas.available) canvas.replace({type:'LineString', coordinates:next}); else setFallback(next)
            // The profile of the line that is being turned away is not shown: points marked on it would be lost a
            // moment later, when the turned section arrives. Should the turn not take, it is shown after all.
            window.setTimeout(() => { if (live) show() }, 1500)
            return
          }
        }
        show()
      }, () => { if (live) { fail(true); setProfile(null) } })
    }, 180)
    return () => { live = false; window.clearTimeout(timer) }
  }, [source?.id, source?.revision, lineKey])

  function cut(turn:number, metres = length) {
    if (!profile) return
    const loadedBearing = async () => {
      const zoom = profile.zoom, loaded = new Map<string, ElevationTile|null>()
      for (const [key, pending] of tiles.current) { const [, tile] = key.split(':'); if (tile) loaded.set(tile, await pending.catch(() => null)) }
      return fallBearing(at, Math.max(profile.pixelMetres * 2, 8), point => read(zoom)(point, loaded))
    }
    void loadedBearing().then(bearing => {
      const next = sectionThrough(at, ((bearing ?? 90) + turn) % 360, metres)
      if (canvas.available) canvas.replace({type:'LineString', coordinates:next}); else setFallback(next)
    })
  }
  const number = (value:number, digits = 0) => value.toLocaleString(lang, {minimumFractionDigits:digits, maximumFractionDigits:digits})
  const metres = (value:number) => (Math.abs(value) < 10 ? number(value, 1) : number(value)) + ' m'
  const unknown = t('Not known', 'Desconhecido')

  if (!sources) return <p role="status">{t('Loading…', 'A carregar…')}</p>
  if (!source) return <AdwaitaStatusPage icon={<Mountain/>} title={t('No elevation data here', 'Sem dados de elevação aqui')}
    description={t('This installation serves no elevation layer that may be viewed, so the terrain cannot be cut or measured. An administrator can register one under Geographical datasets.',
      'Esta instalação não disponibiliza uma camada de elevação que possa ser vista, pelo que o terreno não pode ser cortado nem medido. Um administrador pode registar uma em Conjuntos de dados geográficos.')}/>

  const samples = profile?.samples ?? [], summary = profile ? measures(samples) : null, drawnChart = profile ? chart(samples, WIDTH, HEIGHT) : null
  const station = profile ? nearestStation(samples, at) : null
  // The place is marked on the profile only while the section passes through it.
  const marker = station && profile && station.offsetMetres <= Math.max(profile.pixelMetres * 2, 5) ? samples[station.index]! : null
  const picked = cursors.map(index => samples[index]).filter((sample):sample is Sample => !!sample)
  const cutBetween = picked.length === 2 ? between(picked[0], picked[1]) : null
  const pointed = hover === undefined ? undefined : samples[hover]
  const indexAt = (event:PointerEvent<SVGSVGElement>) => {
    if (!drawnChart || !summary) return undefined
    const box = event.currentTarget.getBoundingClientRect(), x = (event.clientX - box.left) / box.width * WIDTH
    const distance = (x - drawnChart.x(0)) / (drawnChart.x(summary.lengthMetres) - drawnChart.x(0)) * summary.lengthMetres
    return Math.max(0, Math.min(samples.length - 1, Math.round(distance / summary.lengthMetres * (samples.length - 1))))
  }
  const pick = (index:number|undefined) => { if (index !== undefined) setCursors(current => current.length >= 2 ? [index] : [...current, index]) }
  const keys = (event:KeyboardEvent<SVGSVGElement>) => {
    if (!samples.length) return
    const step = event.shiftKey ? 10 : 1, now = hover ?? Math.floor(samples.length / 2)
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); setHover(Math.max(0, Math.min(samples.length - 1, now + (event.key === 'ArrowLeft' ? -step : step)))) }
    else if (event.key === 'Home') { event.preventDefault(); setHover(0) }
    else if (event.key === 'End') { event.preventDefault(); setHover(samples.length - 1) }
    else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(now) }
    else if (event.key === 'Escape' && cursors.length) { event.preventDefault(); setCursors([]) }
  }
  const band = marker && uncertainty && drawnChart && summary ? [Math.max(0, marker.distance - uncertainty), Math.min(summary.lengthMetres, marker.distance + uncertainty)] : null

  return <div className="rd-stack" data-terrain={profile ? 'ready' : profile === null ? 'empty' : 'loading'} data-source={source.id} data-zoom={profile?.zoom}
    data-stations={samples.length || undefined} data-known={summary ? Math.round(summary.known * 100) : undefined}>
    <div className="rd-actions" role="group" aria-label={t('Section', 'Corte')}>
      <Button icon={<ArrowDownRight/>} disabled={!profile} onClick={() => cut(0)}>{t('Down the slope', 'Pela linha de maior declive')}</Button>
      <Button icon={<MoveHorizontal/>} disabled={!profile} onClick={() => cut(90)}>{t('Along the slope', 'Ao longo da encosta')}</Button>
    </div>
    <div className="rd-actions" role="group" aria-label={t('Section length', 'Comprimento do corte')}>
      {lengths.map(value => <Button key={value} variant={value === length ? 'tonal' : 'text'} aria-pressed={value === length} disabled={!profile}
        onClick={() => { setLength(value); cut(0, value) }}>{value} m</Button>)}
    </div>
    <small>{canvas.available ? t('Drag the ends of the line on the map, or add points to it, to cut the terrain anywhere.', 'Arraste as extremidades da linha no mapa, ou acrescente pontos, para cortar o terreno em qualquer lugar.')
      : t('Show the map to move the section line.', 'Mostre o mapa para mover a linha de corte.')}</small>
    {failed && <p role="alert">{t('The elevation data could not be read. Check the connection and move the line to try again.', 'Não foi possível ler os dados de elevação. Verifique a ligação e mova a linha para tentar novamente.')}</p>}
    {profile === undefined && !failed && <p role="status">{t('Reading the terrain…', 'A ler o terreno…')}</p>}
    {profile && !drawnChart && <p role="status" data-terrain-empty>{t('The elevation layer has no data along this line.', 'A camada de elevação não tem dados ao longo desta linha.')}</p>}
    {profile && drawnChart && summary && <>
      <figure className="rd-terrain">
        <svg viewBox={'0 0 ' + WIDTH + ' ' + HEIGHT} role="slider" tabIndex={0} aria-label={t('Elevation profile along the section. Arrow keys move along it; Enter marks a point.', 'Perfil de elevação ao longo do corte. As setas percorrem-no; Enter marca um ponto.')}
          aria-valuemin={0} aria-valuemax={Math.round(summary.lengthMetres)} aria-valuenow={Math.round(pointed?.distance ?? 0)}
          aria-valuetext={pointed ? metres(pointed.distance) + ', ' + (pointed.elevation === null ? unknown : metres(pointed.elevation)) : undefined}
          onPointerMove={event => setHover(indexAt(event))} onPointerLeave={() => setHover(undefined)} onPointerDown={event => pick(indexAt(event))} onKeyDown={keys}>
          {[drawnChart.floor, (drawnChart.floor + drawnChart.ceiling) / 2, drawnChart.ceiling].map((level, index) => <g key={index} className="rd-terrain-grid">
            <line x1={drawnChart.x(0)} x2={drawnChart.x(summary.lengthMetres)} y1={drawnChart.y(level)} y2={drawnChart.y(level)}/>
            <text x={drawnChart.x(0) - 6} y={drawnChart.y(level) + 4} textAnchor="end">{number(level)}</text>
          </g>)}
          {[0, .5, 1].map(share => <text key={share} className="rd-terrain-grid" x={drawnChart.x(summary.lengthMetres * share)} y={HEIGHT - 6}
            textAnchor={share === 0 ? 'start' : share === 1 ? 'end' : 'middle'}>{number(summary.lengthMetres * share)} m</text>)}
          {band && <rect className="rd-terrain-band" x={drawnChart.x(band[0]!)} width={drawnChart.x(band[1]!) - drawnChart.x(band[0]!)} y={drawnChart.y(drawnChart.ceiling)} height={drawnChart.y(drawnChart.floor) - drawnChart.y(drawnChart.ceiling)}/>}
          {drawnChart.runs.map((run, index) => <polyline key={index} className="rd-terrain-ground" points={run.map(point => point[0].toFixed(1) + ',' + point[1].toFixed(1)).join(' ')}/>)}
          {marker && <line className="rd-terrain-place" x1={drawnChart.x(marker.distance)} x2={drawnChart.x(marker.distance)} y1={drawnChart.y(drawnChart.ceiling)} y2={drawnChart.y(drawnChart.floor)}/>}
          {picked.map((sample, index) => sample.elevation !== null && <g key={index} className="rd-terrain-cursor" data-cursor={index === 0 ? 'A' : 'B'}>
            <circle cx={drawnChart.x(sample.distance)} cy={drawnChart.y(sample.elevation)} r="5"/>
            <text x={drawnChart.x(sample.distance)} y={drawnChart.y(sample.elevation) - 9} textAnchor="middle">{index === 0 ? 'A' : 'B'}</text>
          </g>)}
          {picked.length === 2 && picked.every(sample => sample.elevation !== null) && <line className="rd-terrain-cut" x1={drawnChart.x(picked[0]!.distance)} y1={drawnChart.y(picked[0]!.elevation!)}
            x2={drawnChart.x(picked[1]!.distance)} y2={drawnChart.y(picked[1]!.elevation!)}/>}
          {pointed && <line className="rd-terrain-hover" x1={drawnChart.x(pointed.distance)} x2={drawnChart.x(pointed.distance)} y1={drawnChart.y(drawnChart.ceiling)} y2={drawnChart.y(drawnChart.floor)}/>}
        </svg>
        <figcaption>
          <output data-terrain-readout>{pointed ? metres(pointed.distance) + ' · ' + (pointed.elevation === null ? t('no elevation data', 'sem dados de elevação') : number(pointed.elevation, 1) + ' m ' + t('above sea level', 'de altitude'))
            : t('Point at the profile to read it. Press two points to measure between them.', 'Aponte para o perfil para o ler. Marque dois pontos para medir entre eles.')}</output>
          <small>{drawnChart.exaggeration > 1.15
            ? t(`Heights are drawn ${number(drawnChart.exaggeration, 1)} times taller than lengths.`, `As alturas estão desenhadas ${number(drawnChart.exaggeration, 1)} vezes maiores do que os comprimentos.`)
            : drawnChart.exaggeration < .87
            ? t(`Lengths are drawn ${number(1 / drawnChart.exaggeration, 1)} times longer than heights, so slopes look gentler than they are.`, `Os comprimentos estão desenhados ${number(1 / drawnChart.exaggeration, 1)} vezes maiores do que as alturas, pelo que as encostas parecem mais suaves do que são.`)
            : t('Heights and lengths are drawn to the same scale.', 'Alturas e comprimentos estão desenhados à mesma escala.')}
            {marker ? ' ' + (band ? t(`The vertical line is this place; the shaded band is how uncertain its position is (± ${number(uncertainty!)} m).`, `A linha vertical é este local; a faixa sombreada é a incerteza da sua posição (± ${number(uncertainty!)} m).`)
              : t('The vertical line is this place.', 'A linha vertical é este local.')) : ''}</small>
        </figcaption>
      </figure>
      {picked.length > 0 && <Group title={t('Between A and B', 'Entre A e B')}>
        {picked.length === 1 ? <Row icon={<Ruler/>} title={t('Press a second point on the profile', 'Marque um segundo ponto no perfil')}/> : cutBetween ? <>
          <Row title={t('Ground distance', 'Distância no terreno')} end={<output data-measure="distance">{metres(cutBetween.distanceMetres)}</output>}/>
          <Row title={t('Height difference', 'Diferença de altura')} end={<output data-measure="height">{(cutBetween.heightMetres > 0 ? '+' : '') + metres(cutBetween.heightMetres)}</output>}/>
          <Row title={t('Straight line between them', 'Linha reta entre eles')} end={<output>{metres(cutBetween.directMetres)}</output>}/>
          <Row title={t('Angle', 'Ângulo')} end={<output data-measure="angle">{cutBetween.degrees === null ? unknown : number(cutBetween.degrees) + '°'}</output>}/>
        </> : <Row title={t('One of the points has no elevation data', 'Um dos pontos não tem dados de elevação')}/>}
        <div className="rd-actions"><Button variant="text" onClick={() => setCursors([])}>{t('Clear the points', 'Limpar os pontos')}</Button></div>
      </Group>}
      <Group title={t('Along this section', 'Ao longo deste corte')}>
        <Row title={t('Length', 'Comprimento')} end={<output data-measure="length">{metres(summary.lengthMetres)}</output>}/>
        <Row title={t('Lowest and highest ground', 'Terreno mais baixo e mais alto')} end={<output data-measure="range">{number(summary.lowest!)} – {number(summary.highest!)} m</output>}/>
        <Row title={t('From one end to the other', 'De uma ponta à outra')} end={<output>{summary.endToEnd === null ? unknown : (summary.endToEnd > 0 ? '+' : '') + metres(summary.endToEnd)}</output>}/>
        <Row title={t('Steepest stretch', 'Troço mais inclinado')} subtitle={summary.steepest ? t(`Measured over ${metres(summary.steepest.overMetres)} of ground, ${metres(summary.steepest.at)} along`, `Medido em ${metres(summary.steepest.overMetres)} de terreno, aos ${metres(summary.steepest.at)}`) : undefined}
          end={<output data-measure="steepest">{summary.steepest ? number(summary.steepest.degrees) + '°' : unknown}</output>}/>
        <Row title={t(`Greatest height change within ${summary.stepWindowMetres} m`, `Maior desnível em ${summary.stepWindowMetres} m`)}
          subtitle={t('The nearest this data comes to the height of a face. A face narrower than the data resolves is taller than this says.', 'O mais perto que estes dados chegam da altura de uma parede. Uma parede mais estreita do que os dados distinguem é mais alta do que isto indica.')}
          end={<output data-measure="step">{summary.step ? metres(summary.step.heightMetres) : unknown}</output>}/>
        {summary.known < 1 && <Row title={t('Ground without elevation data', 'Terreno sem dados de elevação')}
          subtitle={t('Shown as gaps in the profile. Nothing is assumed about it.', 'Aparece como falhas no perfil. Nada é presumido sobre ele.')} end={<output data-measure="unknown">{number((1 - summary.known) * 100)}%</output>}/>}
      </Group>
    </>}
    <Group title={t('Where this comes from', 'De onde vêm estes dados')}>
      {sources.length > 1 ? <label className="rd-pad">{t('Elevation layer', 'Camada de elevação')}
        <select value={source.id} onChange={event => { oriented.current = true; choose(event.target.value) }}>{sources.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}</select></label>
        : <Row icon={<Mountain/>} title={source.title} subtitle={source.attribution}/>}
      {sources.length > 1 && source.attribution && <Row title={source.attribution}/>}
      {profile && <Row title={t('Resolution on the ground', 'Resolução no terreno')}
        subtitle={t(`One value about every ${metres(profile.pixelMetres)}. Anything smaller than about ${metres(profile.pixelMetres * 2)} across, a boulder or a narrow face, is smoothed away.`,
          `Um valor aproximadamente a cada ${metres(profile.pixelMetres)}. O que tiver menos de cerca de ${metres(profile.pixelMetres * 2)}, um bloco ou uma parede estreita, fica suavizado.`)}
        end={<output data-measure="resolution">{metres(profile.pixelMetres)}</output>}/>}
      <Row title={t('Vertical accuracy', 'Exatidão vertical')} subtitle={t('The layer does not state it.', 'A camada não a indica.')} end={<output>{unknown}</output>}/>
      <Row title={t('Point cloud', 'Nuvem de pontos')} subtitle={t('No point cloud is kept for viewing here. What a point-cloud detector measured for a lead is in that lead’s evidence.',
        'Não é guardada aqui nenhuma nuvem de pontos para visualização. O que um detetor de nuvem de pontos mediu para uma pista está nas evidências dessa pista.')} end={<output>{t('Not available', 'Indisponível')}</output>}/>
    </Group>
  </div>
}

/** Terrain around a place, a lead or a marked location. The position comes in the address, or from the selected record. */
export function Terrain({ctx}: {ctx:Context}) {
  const {t, params} = ctx
  const at = mapPoint(params.get('at')), spread = Number(params.get('u')), uncertainty = params.get('u') && Number.isFinite(spread) && spread > 0 && spread <= 5000 ? spread : null
  const nowhere = <AdwaitaStatusPage icon={<Mountain/>} title={t('No position to inspect', 'Sem posição para inspecionar')}
    description={t('Open terrain from a place, a lead or a location on the map.', 'Abra o terreno a partir de um local, de uma pista ou de uma localização no mapa.')}/>
  if (at) return <Section key={at.join(',')} ctx={ctx} at={at} uncertainty={uncertainty}/>
  const selected = segment(params.get('selected') ?? '')
  if (!selected) return nowhere
  return <Read<Rock> ctx={ctx} path={recordPath + '/' + selected}>{record => record.spatial?.point
    ? <Section key={record.id} ctx={ctx} at={record.spatial.point.coordinates} uncertainty={null}/> : nowhere}</Read>
}
