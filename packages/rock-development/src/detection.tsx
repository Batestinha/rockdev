// Administration of analysis: what the schedule is working on, dataset by dataset and detector by detector, and the
// decisions that are an administrator's: pausing, the hourly limit, cancelling and explicit reprocessing.
import {useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button, Input} from '@topomare/ui'
import {CircleSlash, Pause, Play, RefreshCw, RotateCcw} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Read, Row, useSave} from './common.js'
import {Refusal} from './geometry.js'
import {Choice} from './lead-actions.js'
import {segment} from './records.js'
import {detectorName, duration, type PlanView} from './detection-texts.js'

interface Plans {
  controls:{paused:boolean; cellsPerHour:number; attempts:number; revision:number; processedLastHour:number}
  runners:{key:string; version:string}[]; plans:PlanView[]; legacyScanner:Record<string, number>
}
export function Detection({ctx}: {ctx:Context}) {
  return <Read<Plans> ctx={ctx} path="/v1/rockdev/detection/plans" retain>{(value, reload) => <Schedule ctx={ctx} original={value} reload={reload}/>}</Read>
}
function Schedule({ctx, original, reload}: {ctx:Context; original:Plans; reload:() => void}) {
  const {t, lang} = ctx
  const [state, update] = useState(original)
  const [paused, setPaused] = useState(original.controls.paused)
  const [rate, setRate] = useState(String(original.controls.cellsPerHour))
  const controls = useSave(ctx), action = useSave(ctx)
  const take = (next:Plans) => { update(next); setPaused(next.controls.paused); setRate(String(next.controls.cellsPerHour)) }
  const perHour = Number(rate), valid = Number.isInteger(perHour) && perHour >= 1 && perHour <= 100000
  const changed = paused !== state.controls.paused || perHour !== state.controls.cellsPerHour
  function saveControls() {
    if (!valid) return
    const body = {expectedRevision:state.controls.revision, paused, cellsPerHour:perHour}
    void controls.send<Plans>('/v1/rockdev/detection/controls', body, () => body, take, 'PUT')
  }
  function act(plan:PlanView, step:'PAUSE'|'RESUME'|'CANCEL'|'REPROCESS') {
    const sure = step === 'CANCEL' ? t('Cancel this analysis? Finished work is kept; waiting work stops until you resume it.', 'Cancelar esta análise? O trabalho concluído mantém-se; o trabalho em espera para até a retomar.')
      : step === 'REPROCESS' ? t('Run every finished and failed cell of this analysis again? Earlier results stay on record.', 'Repetir todas as células concluídas e falhadas desta análise? Os resultados anteriores ficam registados.') : null
    if (sure && !window.confirm(sure)) return
    const body = {action:step}
    void action.send<Plans>('/v1/rockdev/detection/plans/' + segment(plan.id) + '/actions', {...body, plan:plan.id}, mutationId => ({...body, mutationId}), take)
  }
  const sync = () => void action.send<Plans>('/v1/rockdev/detection/sync', {at:Date.now()}, () => ({}), take)
  const regions = [...new Set(state.plans.map(plan => plan.regionId))]
  const cells = (count:number) => count.toLocaleString(lang)
  function summary(plan:PlanView) {
    if (plan.runner === 'LEGACY_SCANNER') return t('Processed by the national scanner, which keeps its own queue and controls.', 'Processado pelo analisador nacional, com fila e controlos próprios.')
    if (plan.runner === 'UNAVAILABLE') return t('The data qualifies, but this installation has nothing that runs this detector on it. No work is queued.',
      'Os dados são adequados, mas esta instalação não tem como correr este detetor sobre eles. Não há trabalho em fila.')
    const total = plan.cells.waiting + plan.cells.running + plan.cells.completed + plan.cells.failed
    const parts = [cells(plan.cells.completed) + ' ' + t('of', 'de') + ' ' + cells(plan.listed ? total : plan.cellsTotal ?? total) + ' ' + (plan.extent === 'EDITION' ? t('editions', 'edições') : t('cells', 'células'))]
    if (!plan.listed) parts.push(t('cells are being listed', 'células a ser listadas'))
    if (plan.cells.running) parts.push(cells(plan.cells.running) + ' ' + t('running', 'em curso'))
    if (plan.cells.failed) parts.push(cells(plan.cells.failed) + ' ' + t('failed', 'falharam'))
    if (plan.state === 'ACTIVE' && plan.remainingSeconds) parts.push(duration(plan.remainingSeconds, t, lang) + ' ' + (plan.measured ? t('left, as measured', 'restantes, medido') : t('left, estimated', 'restantes, estimado')))
    return parts.join(' · ')
  }
  const stateName = (plan:PlanView) => plan.state === 'PAUSED' ? t('Paused', 'Suspensa') : plan.state === 'CANCELLED' ? t('Cancelled', 'Cancelada') : null
  const legacy = Object.entries(state.legacyScanner)
  return <div className="rd-stack" data-detection>
    <header><h2>{t('Analysis', 'Análise')}</h2>
      <small>{t('Activating a dataset with detectors schedules its ground by itself. Only ground whose data changed is analysed again.',
        'Ativar um conjunto de dados com detetores agenda o seu terreno automaticamente. Só o terreno cujos dados mudaram é analisado de novo.')}</small></header>
    <Group title={t('Schedule', 'Agenda')}>
      <form className="rd-pad rd-stack" data-controls data-unsaved={changed} onSubmit={event => { event.preventDefault(); saveControls() }}>
        <Choice label={t('All analysis', 'Toda a análise')} value={paused ? 'PAUSED' : 'RUNNING'} disabled={controls.busy} choose={value => setPaused(value === 'PAUSED')} options={[
          ['RUNNING', t('Running', 'A decorrer'), t('Waiting work is processed in the background.', 'O trabalho em espera é processado em segundo plano.')],
          ['PAUSED', t('Paused', 'Suspensa'), t('Nothing is processed. Waiting work keeps its place.', 'Nada é processado. O trabalho em espera mantém o lugar.')]]}/>
        <label>{t('Cells an hour at most', 'Células por hora no máximo')}
          <Input type="number" min={1} max={100000} value={rate} onChange={event => setRate(event.target.value)}/></label>
        <small data-last-hour={state.controls.processedLastHour}>{cells(state.controls.processedLastHour)} {t('processed in the last hour', 'processadas na última hora')}</small>
        {controls.alert}<Refusal failure={controls.failure}/>
        <div className="rd-actions">
          <Button icon={<RefreshCw/>} busy={action.busy} onClick={sync}>{t('Read the catalogue now', 'Ler o catálogo agora')}</Button>
          <Button type="submit" variant="primary" busy={controls.busy} disabled={!changed || !valid}>{t('Save', 'Guardar')}</Button>
        </div>
      </form>
    </Group>
    {action.alert}<Refusal failure={action.failure}/>
    {!state.plans.length && <AdwaitaBanner>{t('No active dataset names a detector yet. Detectors are chosen when a dataset is registered.',
      'Nenhum conjunto de dados ativo indica ainda um detetor. Os detetores são escolhidos no registo do conjunto de dados.')}</AdwaitaBanner>}
    {regions.map(region => { const plans = state.plans.filter(plan => plan.regionId === region); return <Group key={region} title={plans[0]!.regionTitle}>
      {plans.map(plan => <div key={plan.id} className="rd-pad rd-stack" data-plan={plan.detector.key} data-plan-state={plan.state} data-runner={plan.runner}>
        <Row title={<>{detectorName(plan.detector.key, plan.detector.title, t)} · {plan.datasetTitle}{stateName(plan) && <> · {stateName(plan)}</>}</>} subtitle={summary(plan)}/>
        {plan.lastFailure && <small role="note">{t('Last failure', 'Última falha')}: {plan.lastFailure}</small>}
        {plan.listingFailure && <small role="note">{t('Its cells could not be listed', 'Não foi possível listar as células')}: {plan.listingFailure}</small>}
        {plan.runner === 'BUILT_IN' && <div className="rd-actions">
          {plan.state === 'ACTIVE' && <Button size="small" icon={<Pause/>} disabled={action.busy} onClick={() => act(plan, 'PAUSE')}>{t('Pause', 'Suspender')}</Button>}
          {plan.state !== 'ACTIVE' && <Button size="small" icon={<Play/>} disabled={action.busy} onClick={() => act(plan, 'RESUME')}>{t('Resume', 'Retomar')}</Button>}
          {plan.state !== 'CANCELLED' && <Button size="small" icon={<CircleSlash/>} disabled={action.busy} onClick={() => act(plan, 'CANCEL')}>{t('Cancel', 'Cancelar')}</Button>}
          {plan.state !== 'CANCELLED' && plan.cells.completed + plan.cells.failed > 0 &&
            <Button size="small" icon={<RotateCcw/>} disabled={action.busy} onClick={() => act(plan, 'REPROCESS')}>{t('Reprocess', 'Reprocessar')}</Button>}
        </div>}
      </div>)}
    </Group> })}
    {!!legacy.length && <Group title={t('National scanner', 'Analisador nacional')} description={t('Its history, in the same words.', 'O seu histórico, nas mesmas palavras.')}>
      {legacy.map(([name, count]) => <Row key={name} title={name.replaceAll('_', ' ').toLowerCase()} end={<output>{cells(count)}</output>}/>)}
    </Group>}
    <div className="rd-actions"><Button onClick={reload}>{t('Refresh', 'Atualizar')}</Button></div>
  </div>
}
