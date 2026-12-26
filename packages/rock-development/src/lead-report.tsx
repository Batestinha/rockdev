// Reporting a lead from the map: a person saw, or suspects, rock where the catalogue has none. One object is a point;
// terrain worth searching is an outline drawn on the map. A report near a lead that is already there joins it as
// more evidence instead of making a second one.
import {useState} from 'react'
import {AdwaitaPreferencesGroup as Group, Button, TextArea} from '@topomare/ui'
import {Check, Map as MapIcon, MapPin} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Row, useSave} from './common.js'
import {useDrawing} from './drawing-canvas.js'
import {DrawingStatus, Refusal} from './geometry.js'
import {Choice} from './lead-actions.js'
import {mapPoint} from './records.js'
import {formatArea} from './shapes.js'

type Receipt = {leadId:string; createdLeadId?:string}
export function LeadReport({ctx}: {ctx:Context}) {
  const {t, lang, navigate, params} = ctx
  const [target, aim] = useState<'BOULDER'|'CLIFF'>('BOULDER')
  const [scope, reach] = useState<'OBJECT'|'AREA'>('OBJECT')
  const [certainty, sure] = useState<'SEEN'|'SUSPECTED'>('SEEN')
  const [uncertainty, within] = useState('10')
  const [note, write] = useState('')
  const [round] = useState(() => crypto.randomUUID())
  const at = mapPoint(params.get('at'))
  const {send, busy, alert, failure} = useSave(ctx)
  const {canvas, drawing} = useDrawing(scope === 'AREA' ? {id:'lead-report:area:' + round, shape:'polygon', initial:null, label:t('Terrain worth searching', 'Terreno a explorar')}
    : {id:'lead-report:point:' + round, shape:'point', initial:at ? {type:'Point', coordinates:at} : null, label:t('Where it is', 'Onde está')})
  // Without the map the tapped point still stands; an outline needs the map.
  const geometry = drawing?.geometry ?? (scope === 'OBJECT' && at ? {type:'Point' as const, coordinates:at} : null)
  const fits = !!geometry && (scope === 'AREA' ? geometry.type === 'Polygon' : geometry.type === 'Point') && !drawing?.issues.length
  function save() {
    if (!fits || !geometry) return
    const body = {target, scope, geometry, uncertaintyMetres:uncertainty === '' ? null : Number(uncertainty), certainty, note:note.trim()}
    void send<Receipt>('/v1/rockdev/leads', body, mutationId => ({...body, mutationId}),
      receipt => navigate('lead', {lead:receipt.leadId, at:null, reported:receipt.createdLeadId ? null : 'joined'}, true), 'POST',
      {title:t('Report a lead', 'Comunicar uma pista'), kept:() => navigate('explore', {at:null}, true)})
  }
  const place = geometry?.type === 'Point' ? geometry.coordinates[1].toFixed(6) + ', ' + geometry.coordinates[0].toFixed(6) : drawing?.areaSquareMetres ? formatArea(drawing.areaSquareMetres, lang) : null
  return <>
    <header><h2>{t('Report a lead', 'Comunicar uma pista')}</h2>
      <small>{t('Rock you saw or suspect, where the catalogue has nothing yet.', 'Rocha que viu ou de que suspeita, onde o catálogo ainda não tem nada.')}</small></header>
    <form className="rd-stack" data-report-form data-unsaved={!!note || !!drawing?.dirty} onSubmit={event => { event.preventDefault(); save() }}>
      <Choice label={t('What it is', 'O que é')} value={target} disabled={busy} choose={aim}
        options={[['BOULDER', t('Boulder', 'Bloco')], ['CLIFF', t('Cliff', 'Falésia')]]}/>
      <Choice label={t('How much', 'Quanto')} value={scope} disabled={busy} choose={reach} options={[
        ['OBJECT', t('One object', 'Um objeto'), t('A single boulder or cliff, at a point.', 'Um só bloco ou falésia, num ponto.')],
        ['AREA', t('Terrain worth searching', 'Terreno a explorar'), t('An outline with rock to look for inside.', 'Um contorno onde procurar rocha.')]]}/>
      <Group>
        <Row icon={scope === 'AREA' ? <MapIcon/> : <MapPin/>} title={place ?? (scope === 'AREA' ? t('No outline drawn yet', 'Ainda sem contorno desenhado') : t('No position chosen yet', 'Ainda sem posição escolhida'))}
          subtitle={!canvas.available ? t('Open the map to draw.', 'Abra o mapa para desenhar.') : scope === 'AREA' ? t('Tap the map to draw the outline.', 'Toque no mapa para desenhar o contorno.')
            : t('Tap the map to move it.', 'Toque no mapa para a mover.')}
          end={<Button icon={<MapIcon/>} onClick={canvas.showMap}>{t('Show map', 'Ver mapa')}</Button>}/>
      </Group>
      <DrawingStatus ctx={ctx} drawing={drawing}/>
      <Choice label={t('How sure', 'Com que certeza')} value={certainty} disabled={busy} choose={sure} options={[
        ['SEEN', t('I saw it', 'Vi-a'), t('With your own eyes, there or from across the valley.', 'Com os próprios olhos, no local ou de longe.')],
        ['SUSPECTED', t('I suspect it', 'Suspeito'), t('From a map, a photograph or what someone said.', 'Por um mapa, uma fotografia ou o que alguém disse.')]]}/>
      {scope === 'OBJECT' && <label>{t('How exact is the position?', 'Quão exata é a posição?')}
        <select value={uncertainty} disabled={busy} onChange={event => within(event.target.value)}>
          {[5, 10, 25, 50, 100, 250].map(metres => <option key={metres} value={metres}>{t('Within', 'Até')} {metres} m</option>)}
          <option value="">{t('I cannot say', 'Não sei dizer')}</option>
        </select></label>}
      <label>{t('Note', 'Nota')}<TextArea rows={3} maxLength={4000} value={note} disabled={busy} onChange={event => write(event.target.value)}/></label>
      {alert}<Refusal failure={failure}/>
      <div className="rd-actions">
        <Button type="submit" variant="primary" icon={<Check/>} busy={busy} disabled={!fits}>{t('Report lead', 'Comunicar pista')}</Button>
      </div>
    </form>
  </>
}
