// What a lead's assessment says, in words. The service explains itself with stable codes; each is said here in both
// languages. A code nobody wrote a sentence for is still shown, as itself, rather than dropped.
import type {Context} from '@rock/contract'

type T = Context['t']
type Pair = [string, string]

const reasons: Record<string, Pair> = {
  NO_EVIDENCE_IN_USE: ['No evidence is in use for this lead.', 'Não há indícios em uso para esta pista.'],
  INDEPENDENT_SOURCES_COMBINED: ['Several independent sources point to it; their scores were combined.', 'Várias fontes independentes apontam para aqui; as pontuações foram combinadas.'],
  REPORTED_AS_SEEN: ['A person reported having seen it.', 'Uma pessoa comunicou que a viu.'],
  REPORTED_AS_SUSPECTED: ['A person suspects it is there, without having seen it.', 'Uma pessoa suspeita que existe, sem a ter visto.'],
  QUALIFIED_DETECTOR_SCORE: ['The score of a detector that passed its evaluation.', 'A pontuação de um detetor que passou a avaliação.'],
  SOURCE_SCORE: ['The score its source gives it.', 'A pontuação dada pela fonte.'],
  MODEL_CALIBRATED_SCORE: ['Its detector’s score, read through the model this region’s findings trained.', 'A pontuação do detetor, lida pelo modelo treinado com as observações desta região.'],
  BELOW_MODEL_BAR: ['Below the bar under which people here mostly found nothing.', 'Abaixo do limiar em que aqui quase nunca se encontrou nada.'],
  NO_GEOLOGY_DATA: ['No geology data covers this ground.', 'Nenhum dado geológico cobre este terreno.'],
  BOULDER_BEARING_CONTEXT_MAPPED: ['Mapped geology here tends to hold boulders.', 'A geologia cartografada aqui costuma ter blocos.'],
  CONDITIONAL_CONTEXT_MAPPED: ['Mapped geology here sometimes holds climbable rock.', 'A geologia cartografada aqui tem por vezes rocha escalável.'],
  ONLY_UNSUITABLE_CONTEXT_MAPPED: ['Only geology that rarely gives climbable rock is mapped here.', 'Aqui só está cartografada geologia que raramente dá rocha escalável.'],
  LITHOLOGY_MAPPED_SUITABILITY_NOT_STATED: ['The rock type is mapped, but nothing says how it climbs.', 'O tipo de rocha está cartografado, mas nada diz como se escala.'],
  GEOLOGY_NOT_COVERED: ['The geology data does not reach this ground.', 'Os dados geológicos não chegam a este terreno.'],
  AREAS_HOLD_OBJECTS_NOT_YET_FOUND: ['An area holds rock nobody has found yet, so its climbing cannot be estimated.', 'Uma área contém rocha que ainda ninguém encontrou; a escalada não pode ser estimada.'],
  HEIGHT_UNKNOWN: ['Its height is not known.', 'A altura não é conhecida.'],
  HEIGHT_BELOW_BOULDER_RANGE: ['Lower than most boulder problems.', 'Mais baixo do que a maioria dos problemas de bloco.'],
  HEIGHT_ABOVE_BOULDER_RANGE: ['Taller than is usual for bouldering.', 'Mais alto do que é habitual para bloco.'],
  HEIGHT_IN_BOULDER_RANGE: ['A height that suits bouldering.', 'Uma altura adequada a bloco.'],
  CLIFF_LOW: ['Low for a cliff.', 'Baixa para uma falésia.'],
  CLIFF_HEIGHT_USABLE: ['High enough for routes.', 'Altura suficiente para vias.'],
  STEEP_FACE: ['The face is steep.', 'A face é íngreme.'],
  MODERATE_FACE: ['The face is moderately steep.', 'A face é moderadamente íngreme.'],
  SHALLOW_FACE: ['The face is shallow.', 'A face é pouco inclinada.'],
  FACE_SLOPE_UNKNOWN: ['How steep the face is is not known.', 'A inclinação da face não é conhecida.'],
  ROCK_CONTEXT_UNFAVOURABLE: ['The mapped rock is unfavourable.', 'A rocha cartografada é desfavorável.'],
  ROCK_QUALITY_UNKNOWN: ['Nothing says how good the rock is.', 'Nada indica a qualidade da rocha.'],
  HEIGHT_ESTIMATED: ['The height is an estimate, not a measurement.', 'A altura é uma estimativa, não uma medição.'],
  SLOPING_BASE_HEIGHT_UNCERTAIN: ['The ground under it slopes, so its height is uncertain.', 'O terreno por baixo é inclinado; a altura é incerta.'],
  BASE_UNRESOLVED: ['Its base could not be made out in the data.', 'A base não se distingue nos dados.'],
  DISTANCE_TO_KNOWN_CLIMBING_NOT_COMPUTED: ['The distance to known climbing was not worked out.', 'A distância à escalada conhecida não foi calculada.'],
  NO_KNOWN_CLIMBING_RECORDED: ['No climbing is recorded anywhere near.', 'Não há escalada registada por perto.'],
  KNOWN_PLACE_VERY_CLOSE_NOT_ASSUMED_SAME: ['A known place is very close. It is not taken to be the same thing: only a person decides that.', 'Há um local conhecido muito perto. Não se assume que seja o mesmo: só uma pessoa o decide.'],
  KNOWN_CLIMBING_NEARBY: ['There is known climbing within 500 m.', 'Há escalada conhecida a menos de 500 m.'],
  KNOWN_CLIMBING_WITHIN_TWO_KILOMETRES: ['There is known climbing within 2 km.', 'Há escalada conhecida a menos de 2 km.'],
  FAR_FROM_KNOWN_CLIMBING: ['Far from any known climbing.', 'Longe de qualquer escalada conhecida.'],
  NO_APPROACH_INFORMATION: ['Nothing is known about the approach: no path, parking or access information reaches this ground.', 'Nada se sabe sobre a aproximação: nenhum caminho, estacionamento ou informação de acesso chega a este terreno.'],
  SEVERAL_INDEPENDENT_SOURCES: ['Several independent sources support it.', 'É apoiada por várias fontes independentes.'],
  SINGLE_SOURCE: ['A single source supports it.', 'É apoiada por uma única fonte.'],
  PEOPLE_HAVE_LOOKED: ['People have looked and recorded what they found.', 'Houve quem fosse ver e registasse o que encontrou.'],
  EXISTENCE_TIMES_QUALITY_TIMES_NOVELTY: ['Ranked by how likely it is to exist, how well it may climb and how new it is.', 'Ordenada pela probabilidade de existir, por quão bem poderá escalar-se e por quão nova é.'],
  WEIGHTED_BY_WHAT_IS_KNOWN: ['The ranking is lowered where little is known.', 'A ordenação baixa onde se sabe pouco.'],
  EXISTENCE_UNKNOWN_NOT_RANKED: ['Nothing says whether it exists, so it is not ranked.', 'Nada diz se existe; por isso não é ordenada.'],
  EXCLUDED: ['It is held back from the default list.', 'Fica fora da lista habitual.'],
  EVIDENCE_AGREES_ON_TARGET: ['The evidence agrees on what it is.', 'Os indícios concordam quanto ao que é.'],
  EVIDENCE_DISAGREES_ON_TARGET: ['The evidence disagrees on whether it is a boulder or a cliff.', 'Os indícios divergem: bloco ou falésia.'],
  AREA_QUALITY_NEUTRAL: ['How the area climbs is unknown and was counted as neither good nor bad.', 'Não se sabe como se escala na área; contou como nem boa nem má.'],
  CLIMBABILITY_NEUTRAL: ['How it climbs is unknown and was counted as neither good nor bad.', 'Não se sabe como se escala; contou como nem bom nem mau.'],
  NOVELTY_NEUTRAL: ['Its distance to known climbing is unknown and was counted as neither near nor far.', 'A distância à escalada conhecida é desconhecida; contou como nem perto nem longe.']
}
const determinations: Record<string, Pair> = {
  PRESENT: ['It is there', 'Está lá'], ABSENT: ['Nothing there', 'Não há nada'], INCONCLUSIVE: ['Could not tell', 'Inconclusivo'],
  INACCESSIBLE: ['Could not reach it', 'Não foi possível chegar'], PARTIAL: ['Looked at part of it', 'Vista só em parte'],
  WRONG_TARGET: ['It is something else', 'É outra coisa'], UNSUITABLE: ['Not suitable for climbing', 'Não serve para escalar'], NOTE: ['Note', 'Nota']
}
const methods: Record<string, Pair> = {
  FIELD: ['In the field', 'No terreno'], IMAGERY: ['From imagery', 'Por imagens'], TERRAIN: ['From terrain data', 'Por dados do terreno'],
  REVIEW: ['Review', 'Revisão'], PLACE_STAGE: ['Stage of its place', 'Fase do local'], CATALOG_SOURCE: ['Catalogue source', 'Fonte do catálogo']
}
const sources: Record<string, Pair> = {
  LIDAR_SCANNER: ['LiDAR detector', 'Detetor LiDAR'], OSM_FEATURES: ['OpenStreetMap features', 'Elementos do OpenStreetMap'],
  HUMAN_REPORT: ['Reported by a person', 'Comunicada por uma pessoa'], ESPELEO_PT: ['Cave register', 'Cadastro de grutas']
}
const kinds: Record<string, Pair> = {DETECTION: ['Detection', 'Deteção'], IMPORT: ['Imported record', 'Registo importado'], REPORT: ['Report', 'Comunicação']}
const currencies: Record<string, Pair> = {
  SUPERSEDED: ['Replaced by a newer edition', 'Substituído por uma edição mais recente'], DISABLED: ['Its source is switched off', 'A fonte está desligada'],
  CALIBRATION: ['Held back to measure the detector', 'Retido para medir o detetor'], REMOVED: ['Removed', 'Removido']
}
const bases: Record<string, Pair> = {
  FIELD_FINDING: ['Someone saw it in the field', 'Alguém a viu no terreno'], REMOTE_FINDING: ['Someone checked imagery or terrain data', 'Alguém verificou imagens ou dados do terreno'],
  DETECTOR: ['A detector', 'Um detetor'], SOURCE: ['An imported source', 'Uma fonte importada'], REPORT: ['A report', 'Uma comunicação'], NONE: ['Nothing', 'Nada']
}
const unknowns: Record<string, Pair> = {
  existence: ['whether it exists', 'se existe'], height: ['height', 'altura'], area: ['area', 'área'], slope: ['steepness', 'inclinação'],
  geology: ['rock', 'rocha'], climbability: ['how it climbs', 'como se escala'], accessibility: ['access', 'acesso'], novelty: ['distance to known climbing', 'distância à escalada conhecida'],
  position: ['exact position', 'posição exata']
}
const suitabilities: Record<string, Pair> = {
  FAVOURABLE: ['Favourable', 'Favorável'], CONDITIONAL: ['Sometimes suitable', 'Por vezes adequada'], UNFAVOURABLE: ['Unfavourable', 'Desfavorável'], UNKNOWN: ['Unknown', 'Desconhecida']
}
const plain = (code: string) => { const text = code.replaceAll('_', ' ').replaceAll(':', ' ').toLowerCase(); return text.charAt(0).toUpperCase() + text.slice(1) }
const say = (table: Record<string, Pair>, code: string, t: T) => table[code] ? t(...table[code]) : plain(code)

export const determinationName = (code: string, t: T) => say(determinations, code, t)
export const methodName = (code: string, t: T) => say(methods, code, t)
/** A catalogue dataset is named by its key, as its administrator named it; the built-in sources have their own names. */
export const sourceName = (code: string, t: T) => code.startsWith('DATASET:') ? t('Dataset', 'Conjunto de dados') + ' ' + code.split(':').at(-1) : say(sources, code, t)
export const evidenceKindName = (code: string, t: T) => say(kinds, code, t)
export const currencyName = (code: string, t: T) => code === 'CURRENT' ? null : say(currencies, code, t)
export const basisName = (code: string, t: T) => say(bases, code, t)
export const unknownName = (code: string, t: T) => say(unknowns, code, t)
export const suitabilityName = (code: string, t: T) => say(suitabilities, code, t)
/** One explanation code as a sentence. A finding that decided the matter names how and what. */
export function reason(code: string, t: T) {
  const finding = /^(FIELD|IMAGERY|TERRAIN|REVIEW|PLACE_STAGE|CATALOG_SOURCE)_FINDING_([A-Z_]+)$/.exec(code)
  if (finding) return methodName(finding[1]!, t) + ': ' + determinationName(finding[2]!, t).toLowerCase() + '.'
  return say(reasons, code, t)
}
export const percent = (value: number | null, t: T) => value === null ? t('Unknown', 'Desconhecido') : Math.round(value * 100) + ' %'
export function distance(metres: number, lang: string) {
  return metres >= 1000 ? (metres / 1000).toLocaleString(lang, {maximumFractionDigits: 1}) + ' km' : Math.round(metres).toLocaleString(lang) + ' m'
}
