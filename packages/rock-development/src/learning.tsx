// Administration of learning: for each region's detector, what is in use (a learned model or the detector's own
// rules), what people's findings add up to, how the last model did on ground it had never seen, and the one
// decision that is a person's: going back.
import {useEffect, useState} from 'react'
import {AdwaitaBanner, AdwaitaPreferencesGroup as Group, Button} from '@topomare/ui'
import {Pause, Play, RefreshCw, Undo2} from 'lucide-react'
import type {Context} from '@rock/contract'
import {Read, Row, root, useSave} from './common.js'
import {Refusal} from './geometry.js'
import {detectorName} from './detection-texts.js'

type Kind = 'BOULDER'|'CLIFF'
type Category = 'CONFIRMED'|'FALSE_POSITIVE'|'WRONG_CLASS'|'UNSUITABLE'|'MISSED'
interface Counts {positives:number; negatives:number; areas:number}
interface Measured {truePositives:number; falsePositives:number; falseNegatives:number; precision:number; recall:number; f2:number}
interface ClassMetrics extends Measured {positiveObjects:number; negativeObjects:number; negativeSpecificity:number; falsePositiveRate:number|null; areas:number; missed:number}
interface Side {overall:Measured; byClass:Partial<Record<Kind, ClassMetrics>>; byGroup:{group:string; truePositives:number; falsePositives:number; falseNegatives:number}[]}
interface Evaluation {id:string; modelSha256:string; baselineModelSha256:string|null; at:string; gatePassed:boolean; reasonCodes:string[]
  metrics:{current:Side; baseline:Side; exampleCount:number; classes:Kind[]}}
interface Scope {
  regionId:string; regionTitle:string; detector:string; detectorKey:string; detectorVersion:string; paused:boolean
  active:{modelSha256:string; since:string; reason:string; thresholds:Partial<Record<Kind, number>>; datasetSources:string[]}|null; rulesSince:string|null
  classes:{class:Kind; partitions:Record<'TRAIN'|'VALIDATION'|'TEST', Counts>; categories:Record<Category, number>; ready:boolean; missing:string[]}[]
  undecided:number; buffered:number; evaluations:Evaluation[]
  activations:{id:string; at:string; modelSha256:string|null; reason:string; actor:string|null}[]
}
interface Status {
  enabled:boolean; scopes:Scope[]
  needs:{training:Counts; heldOut:{positives:number; areas:number; negatives:number; negativeSpecificity:number; recall:number; precision:number}}
}
interface National {activations:{id:string; modelSha256:string|null; createdAt:string; reason:string}[]; evaluations:{id:string; createdAt:string; gatePassed:boolean}[]
  pointEvaluations?:{sha256:string; kind:string; createdAt:string; accepted:boolean; active:boolean}[]}

export function Learning({ctx}: {ctx:Context}) {
  return <Read<Status> ctx={ctx} path="/v1/rockdev/learning/regional" retain>{(value, reload) => <Models ctx={ctx} original={value} reload={reload}/>}</Read>
}
/** A model is named by the start of its fingerprint: enough to tell two apart, short enough to say aloud. */
const short = (sha:string) => sha.slice(0, 8)

function Models({ctx, original, reload}: {ctx:Context; original:Status; reload:() => void}) {
  const {t, lang} = ctx
  const [state, update] = useState(original)
  const action = useSave(ctx)
  const [national, setNational] = useState<National>()
  useEffect(() => {
    let live = true
    // The national scanner keeps its own learning; where this installation has none, the section is simply absent.
    ctx.request<National>(root + '/v5/rockdev/detector/learning/history').then(value => { if (live) setNational(value) }, () => undefined)
    return () => { live = false }
  }, [ctx])
  const take = (next:Status) => update(next)
  const refresh = () => ctx.request<Status>(root + '/v1/rockdev/learning/regional').then(take, () => reload())
  const count = (value:number) => value.toLocaleString(lang)
  const percent = (value:number) => value.toLocaleString(lang, {style:'percent', maximumFractionDigits:0})
  const when = (value:string) => new Date(value).toLocaleString(lang, {dateStyle:'medium', timeStyle:'short'})
  const className = (kind:Kind) => kind === 'BOULDER' ? t('Boulders', 'Blocos') : t('Cliffs', 'Falésias')
  const needs = state.needs
  function round() { void action.send<Status>('/v1/rockdev/learning/regional/rounds', {at:Date.now()}, () => ({}), take) }
  function rollback(scope:Scope) {
    if (!window.confirm(t('Go back to what was in use before this model? Learning for this detector is then held until you let it run again.',
      'Voltar ao que estava em uso antes deste modelo? A aprendizagem deste detetor fica suspensa até a retomar.'))) return
    const body = {regionId:scope.regionId, detector:scope.detector}
    void action.send('/v1/rockdev/learning/regional/rollbacks', body, mutationId => ({...body, mutationId}), () => void refresh())
  }
  function hold(scope:Scope, paused:boolean) {
    const body = {regionId:scope.regionId, detector:scope.detector, paused}
    void action.send('/v1/rockdev/learning/regional/controls', body, () => body, () => void refresh(), 'PUT')
  }
  const reason = (code:string) => {
    const [kind, ...rest] = code.split('_'), own = kind === 'BOULDER' || kind === 'CLIFF', what = own ? rest.join('_') : code, about = own ? className(kind as Kind) + ': ' : ''
    const text:Record<string, [string, string]> = {
      INSUFFICIENT_HELD_OUT_COVERAGE:[`fewer than ${needs.heldOut.positives} confirmed things on ${needs.heldOut.areas} separate areas of test ground`, `menos de ${needs.heldOut.positives} confirmações em ${needs.heldOut.areas} áreas distintas de terreno de teste`],
      INSUFFICIENT_HELD_OUT_NEGATIVES:[`fewer than ${needs.heldOut.negatives} rejected detections on test ground`, `menos de ${needs.heldOut.negatives} deteções rejeitadas em terreno de teste`],
      NEGATIVE_SPECIFICITY_BELOW_80_PERCENT:['it still proposes more than a fifth of what people rejected', 'continua a propor mais de um quinto do que as pessoas rejeitaram'],
      RECALL_BELOW_85_PERCENT:['it finds fewer than 85% of the confirmed things', 'encontra menos de 85% do que foi confirmado'],
      PRECISION_BELOW_60_PERCENT:['fewer than 60% of what it proposes is real', 'menos de 60% do que propõe é real'],
      RECALL_REGRESSION:['it finds fewer confirmed things than what is in use', 'encontra menos confirmações do que o que está em uso'],
      F2_REGRESSION:['it does worse overall than what is in use', 'tem pior resultado global do que o que está em uso'],
      F2_NOT_IMPROVED:['it is no better overall than what is in use', 'não é globalmente melhor do que o que está em uso'],
      OVERALL_RECALL_REGRESSION:['across classes it finds fewer confirmed things than what is in use', 'no conjunto das classes encontra menos confirmações do que o que está em uso'],
      NO_CLASS_TRAINED:['no class had enough to train on', 'nenhuma classe tinha o suficiente para treinar']
    }
    return about + (text[what] ? t(...text[what]) : code.replaceAll('_', ' ').toLowerCase())
  }
  const missing = (item:Scope['classes'][number]) => {
    const train = item.partitions.TRAIN, parts:string[] = []
    if (item.missing.includes('POSITIVES')) parts.push(t(`${needs.training.positives} confirmed detections (has ${count(train.positives)})`, `${needs.training.positives} deteções confirmadas (tem ${count(train.positives)})`))
    if (item.missing.includes('NEGATIVES')) parts.push(t(`${needs.training.negatives} rejected detections (has ${count(train.negatives)})`, `${needs.training.negatives} deteções rejeitadas (tem ${count(train.negatives)})`))
    if (item.missing.includes('AREAS')) parts.push(t(`${needs.training.areas} separate areas (has ${count(train.areas)})`, `${needs.training.areas} áreas distintas (tem ${count(train.areas)})`))
    return parts.join(' · ')
  }
  const activation = (row:Scope['activations'][number]) => row.reason === 'HUMAN_ROLLBACK'
    ? (row.modelSha256 ? t(`Rolled back to model ${short(row.modelSha256)}`, `Revertido para o modelo ${short(row.modelSha256)}`) : t('Rolled back to the detector’s own rules', 'Revertido para as regras do próprio detetor'))
    : t(`Model ${short(row.modelSha256 ?? '')} took over after passing its evaluation`, `O modelo ${short(row.modelSha256 ?? '')} entrou em uso após passar a avaliação`)
  const regions = [...new Set(state.scopes.map(scope => scope.regionId))]
  return <div className="rd-stack" data-learning data-enabled={state.enabled}>
    <header><h2>{t('Learning', 'Aprendizagem')}</h2>
      <small>{t('Each region’s detector learns from what people found where it pointed, and from known places it did not point at. A model takes over only after it does better on ground it never saw.',
        'O detetor de cada região aprende com o que as pessoas encontraram onde ele apontou, e com os locais conhecidos que não apontou. Um modelo só entra em uso depois de fazer melhor em terreno que nunca viu.')}</small></header>
    {!state.enabled && <AdwaitaBanner>{t('Learning is not switched on for this installation. Detectors run on their own rules, and findings are still collected.',
      'A aprendizagem não está ligada nesta instalação. Os detetores usam as suas próprias regras, e as observações continuam a ser recolhidas.')}</AdwaitaBanner>}
    {action.alert}<Refusal failure={action.failure}/>
    {!state.scopes.length && <AdwaitaBanner>{t('No detector that proposes single boulders or cliffs is running on a registered dataset yet.',
      'Ainda nenhum detetor que proponha blocos ou falésias individuais está a correr sobre um conjunto de dados registado.')}</AdwaitaBanner>}
    {regions.map(region => { const scopes = state.scopes.filter(scope => scope.regionId === region); return <Group key={region} title={scopes[0]!.regionTitle}>
      {scopes.map(scope => { const last = scope.evaluations[0]; return <div key={scope.detector} className="rd-pad rd-stack" data-scope={scope.detector} data-active={scope.active?.modelSha256 ?? 'rules'} data-paused={scope.paused}>
        <Row title={<>{detectorName(scope.detectorKey, scope.detectorKey, t)} · {t('version', 'versão')} {scope.detectorVersion}</>}
          subtitle={scope.active
            ? t(`In use: learned model ${short(scope.active.modelSha256)}, since ${when(scope.active.since)}`, `Em uso: modelo aprendido ${short(scope.active.modelSha256)}, desde ${when(scope.active.since)}`)
            : scope.rulesSince ? t(`In use: the detector’s own rules, since the rollback of ${when(scope.rulesSince)}`, `Em uso: as regras do próprio detetor, desde a reversão de ${when(scope.rulesSince)}`)
              : t('In use: the detector’s own rules. No model has passed yet.', 'Em uso: as regras do próprio detetor. Ainda nenhum modelo passou.')}/>
        {scope.active && <small data-qualified>{t('Qualified for', 'Qualificado para')}: {scope.active.datasetSources.map(source => source.split(':').slice(2).join(':') || source).join(', ')}
          {' · '}{Object.entries(scope.active.thresholds).map(([kind, bar]) => className(kind as Kind) + ' ' + t('bar', 'limiar') + ' ' + percent(bar ?? 0)).join(' · ')}</small>}
        {scope.paused && <small role="note" data-held>{t('Learning is held for this detector: nothing new is promoted until it is resumed.', 'A aprendizagem deste detetor está suspensa: nada de novo é promovido até ser retomada.')}</small>}
        {scope.classes.map(item => <div key={item.class} className="rd-stack" data-class={item.class} data-ready={item.ready}>
          <strong>{className(item.class)}</strong>
          <small data-found>{[
            [item.categories.CONFIRMED, t('confirmed', 'confirmadas')], [item.categories.FALSE_POSITIVE, t('nothing there', 'nada no local')],
            [item.categories.WRONG_CLASS, t('something else', 'outra coisa')], [item.categories.UNSUITABLE, t('rock without climbing', 'rocha sem escalada')],
            [item.categories.MISSED, t('known places it missed', 'locais conhecidos que falhou')]
          ].map(([value, label]) => count(value as number) + ' ' + label).join(' · ')}</small>
          <small data-ground>{(['TRAIN', 'VALIDATION', 'TEST'] as const).map(part => (part === 'TRAIN' ? t('Training ground', 'Terreno de treino') : part === 'VALIDATION' ? t('Validation ground', 'Terreno de validação') : t('Test ground', 'Terreno de teste'))
            + ': ' + count(item.partitions[part].positives) + ' ' + t('real', 'reais') + ', ' + count(item.partitions[part].negatives) + ' ' + t('not', 'não') + ', ' + count(item.partitions[part].areas) + ' ' + t('areas', 'áreas')).join(' · ')}</small>
          <small data-readiness>{item.ready ? t('Enough to train.', 'Suficiente para treinar.') : t('Not enough to train yet. Needs ', 'Ainda insuficiente para treinar. Precisa de ') + missing(item) + '.'}</small>
        </div>)}
        {scope.undecided > 0 && <small data-undecided={scope.undecided}>{count(scope.undecided)} {t('known places lie beside a detection. Nobody has said whether they are the same thing, so they teach nothing yet.',
          'locais conhecidos ficam junto a uma deteção. Ninguém disse se são a mesma coisa, por isso ainda não ensinam nada.')}</small>}
        {last && <div className="rd-stack" data-evaluation data-passed={last.gatePassed}>
          <strong>{t('Last evaluation', 'Última avaliação')} · {when(last.at)}</strong>
          <small>{t('Model', 'Modelo')} {short(last.modelSha256)} {t('against', 'contra')} {last.baselineModelSha256 ? t('model', 'o modelo') + ' ' + short(last.baselineModelSha256) : t('the detector’s own rules', 'as regras do próprio detetor')}
            : {last.gatePassed ? t('passed every gate', 'passou todos os critérios') : t('not promoted', 'não promovido')}</small>
          {!last.gatePassed && <ul data-reasons>{last.reasonCodes.map(code => <li key={code}>{reason(code)}</li>)}</ul>}
          {last.metrics.classes.map(kind => { const now = last.metrics.current.byClass[kind], before = last.metrics.baseline.byClass[kind]; if (!now || !before) return null
            const line = (label:string, current:string, earlier:string, name:string) => <Row key={name} title={label} subtitle={t('What is in use', 'O que está em uso') + ': ' + earlier} end={<output data-measure={name}>{current}</output>}/>
            return <div key={kind} data-measures={kind}>
              {line(className(kind) + ' · ' + t('confirmed things it proposes', 'confirmações que propõe'), percent(now.recall), percent(before.recall), 'recall')}
              {line(t('Of what it proposes, real', 'Do que propõe, real'), percent(now.precision), percent(before.precision), 'precision')}
              {line(t('Rejected detections it still proposes', 'Deteções rejeitadas que ainda propõe'), now.falsePositiveRate === null ? t('Unknown', 'Desconhecido') : percent(now.falsePositiveRate),
                before.falsePositiveRate === null ? t('Unknown', 'Desconhecido') : percent(before.falsePositiveRate), 'false-positive-rate')}
              <Row title={t('Known things the detector missed', 'Coisas conhecidas que o detetor falhou')} subtitle={t('No model brings these back: they count against it and against what is in use alike.', 'Nenhum modelo as recupera: contam contra ele e contra o que está em uso.')}
                end={<output data-measure="missed">{count(now.missed)}</output>}/>
            </div> })}
          {!!last.metrics.current.byGroup.length && <details data-by-ground><summary>{t('By area of test ground', 'Por área do terreno de teste')}</summary>
            {last.metrics.current.byGroup.map(group => <Row key={group.group} title={group.group.split(':').slice(-2).join(' · ')}
              subtitle={count(group.truePositives) + ' ' + t('found', 'encontradas') + ' · ' + count(group.falseNegatives) + ' ' + t('missed', 'falhadas') + ' · ' + count(group.falsePositives) + ' ' + t('mistakes proposed', 'erros propostos')}/>)}
          </details>}
        </div>}
        {scope.evaluations.length > 1 && <details data-earlier><summary>{t('Earlier evaluations', 'Avaliações anteriores')}</summary>
          {scope.evaluations.slice(1).map(item => <Row key={item.id} title={when(item.at) + ' · ' + t('model', 'modelo') + ' ' + short(item.modelSha256)}
            subtitle={item.gatePassed ? t('Passed every gate', 'Passou todos os critérios') : t('Not promoted', 'Não promovido') + ': ' + item.reasonCodes.map(reason).join('; ')}/>)}
        </details>}
        {!!scope.activations.length && <details data-history><summary>{t('What has been in use', 'O que esteve em uso')}</summary>
          {scope.activations.map(row => <Row key={row.id} title={activation(row)} subtitle={when(row.at)}/>)}
        </details>}
        <div className="rd-actions">
          {scope.active && <Button size="small" icon={<Undo2/>} disabled={action.busy} onClick={() => rollback(scope)}>{t('Roll back', 'Reverter')}</Button>}
          {scope.paused ? <Button size="small" icon={<Play/>} disabled={action.busy} onClick={() => hold(scope, false)}>{t('Resume learning', 'Retomar aprendizagem')}</Button>
            : <Button size="small" icon={<Pause/>} disabled={action.busy} onClick={() => hold(scope, true)}>{t('Hold learning', 'Suspender aprendizagem')}</Button>}
        </div>
      </div> })}
    </Group> })}
    {national && (national.activations.length > 0 || national.evaluations.length > 0 || !!national.pointEvaluations?.length) && <Group title={t('National scanner', 'Analisador nacional')}
      description={t('Its own learning, as before: it keeps its models and its gates.', 'A sua própria aprendizagem, como antes: mantém os seus modelos e critérios.')}>
      {(national.pointEvaluations ?? []).slice(0, 6).map(item => <Row key={item.sha256} title={t('Ranking model', 'Modelo de ordenação') + ' ' + short(item.sha256) + ' · ' + item.kind.toLowerCase()}
        subtitle={when(item.createdAt) + ' · ' + (item.active ? t('in use', 'em uso') : item.accepted ? t('passed', 'passou') : t('not promoted', 'não promovido'))}/>)}
      {national.activations.slice(0, 6).map(item => <Row key={item.id} title={item.modelSha256 ? t('Model', 'Modelo') + ' ' + short(item.modelSha256) : t('No model', 'Sem modelo')}
        subtitle={when(item.createdAt) + ' · ' + item.reason.replaceAll('_', ' ').toLowerCase()}/>)}
    </Group>}
    <div className="rd-actions">
      <Button onClick={() => void refresh()}>{t('Refresh', 'Atualizar')}</Button>
      {state.enabled && <Button icon={<RefreshCw/>} busy={action.busy} onClick={round}>{t('Run a round now', 'Correr uma ronda agora')}</Button>}
    </div>
  </div>
}
