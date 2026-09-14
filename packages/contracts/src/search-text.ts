/** One locale-independent index form for Portuguese names and aliases. Display text is never changed. */
export function normalizeSearchText(value: string): string {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ").replace(/\s+/gu, " ").trim();
}

/** A nonempty symbol-only query remains literal rather than becoming an empty search. */
export function normalizeSearchQuery(value: string): string {
  return normalizeSearchText(value) || value.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function trigrams(value: string): Set<string> {
  const padded = `  ${value} `, result = new Set<string>();
  for (let index = 0; index < padded.length - 2; index++) result.add(padded.slice(index, index + 3));
  return result;
}

/** Bounded fuzzy matching for downloaded data; query relevance precedes proximity. */
export function geographicTextScore(query: string, name: string, aliases: readonly string[] = []): number {
  const needle = normalizeSearchText(query);
  if (!needle) {
    const literal = normalizeSearchQuery(query);
    return !literal ? 1 : [name, ...aliases].some(value => value.normalize("NFKC").toLowerCase().includes(literal)) ? 85 : 0;
  }
  const names = [name, ...aliases].map(normalizeSearchText);
  let best = 0;
  for (const [index, text] of names.entries()) {
    if (text === needle) best = Math.max(best, index === 0 ? 120 : 115);
    else if (text.startsWith(needle)) best = Math.max(best, 95);
    else if (text.includes(needle)) best = Math.max(best, 85);
    else if (needle.length >= 4) {
      const expected = trigrams(needle);
      for (const candidate of [text, ...text.split(" ")]) {
        const actual = trigrams(candidate);
        let common = 0;
        for (const gram of expected) if (actual.has(gram)) common++;
        const similarity = common / (expected.size + actual.size - common);
        if (similarity >= 0.3) best = Math.max(best, 40 + similarity * 30);
      }
    }
  }
  return best;
}
