/**
 * Unsaved work of one Explore tool, kept in this browser tab while its form says it has unsaved work. It is there for
 * a reload, a crashed page or a tab the phone put away; it goes when the work is saved or discarded. Photographs are
 * not kept: a page cannot hand a chosen file back to its form.
 */
export interface DraftField { key: string; value?: string; checked?: boolean }
export interface ToolDraft {
  version: 1
  savedAt: number
  fields: DraftField[]
  /** The shape being drawn on the map canvas, with the canvas request it belongs to. */
  drawing: null | { id: string; geometry: unknown }
}
export interface ControlShape { tag: string; type: string; label: string }

export const DRAFT_PREFIX = 'rock-draft:'
export const DRAFT_MAX_AGE = 14 * 24 * 3600_000
export const DRAFT_MAX_CHARACTERS = 256 * 1024

/** One draft per person and tool address: another account in the same tab is never offered it. */
export const draftKey = (user: string, identity: string) => DRAFT_PREFIX + user + ':' + identity

/** Names for a form's controls: what each is and how it is labelled, numbered where two look alike. */
export function controlKeys(controls: ControlShape[]): string[] {
  const seen = new Map<string, number>()
  return controls.map(control => {
    const base = control.tag + ':' + control.type + ':' + control.label.replace(/\s+/g, ' ').trim().slice(0, 80)
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count ? base + '#' + count : base
  })
}

/** Text for storage, or null when the draft is too large to keep. */
export function encodeDraft(draft: ToolDraft): string | null {
  const text = JSON.stringify(draft)
  return text.length > DRAFT_MAX_CHARACTERS ? null : text
}

/** A stored draft, or null when it is missing, damaged, from the future or older than two weeks. */
export function decodeDraft(text: string | null | undefined, now: number): ToolDraft | null {
  if (!text || text.length > DRAFT_MAX_CHARACTERS) return null
  let value: unknown
  try { value = JSON.parse(text) } catch { return null }
  if (!value || typeof value !== 'object') return null
  const draft = value as Partial<ToolDraft>
  if (draft.version !== 1 || typeof draft.savedAt !== 'number' || !Number.isFinite(draft.savedAt)) return null
  if (draft.savedAt > now + 60_000 || now - draft.savedAt > DRAFT_MAX_AGE) return null
  if (!Array.isArray(draft.fields)) return null
  const fields: DraftField[] = []
  for (const field of draft.fields as unknown[]) {
    if (!field || typeof field !== 'object') return null
    const {key, value: text, checked} = field as DraftField
    if (typeof key !== 'string' || !key) return null
    if (typeof text === 'string') fields.push({key, value: text})
    else if (typeof checked === 'boolean') fields.push({key, checked})
    else return null
  }
  const drawing = draft.drawing
  if (drawing != null && (typeof drawing !== 'object' || typeof drawing.id !== 'string' || !drawing.id || drawing.geometry == null)) return null
  return {version: 1, savedAt: draft.savedAt, fields, drawing: drawing ? {id: drawing.id, geometry: drawing.geometry} : null}
}

/** What a restore still has to put back: kept entries whose control is on the page and shows something else. */
export function pendingFields(kept: DraftField[], shown: DraftField[]): DraftField[] {
  const now = new Map(shown.map(field => [field.key, field]))
  return kept.filter(field => {
    const current = now.get(field.key)
    if (!current) return false
    return field.checked !== undefined ? current.checked !== undefined && current.checked !== field.checked
      : current.value !== undefined && current.value !== field.value
  })
}

/** Is there anything in the draft a person would miss? Empty text and unticked boxes alone are not. */
export function hasContent(draft: ToolDraft): boolean {
  return !!draft.drawing || draft.fields.some(field => field.checked === true || !!field.value?.trim())
}
