/**
 * Reciprocal Rank Fusion: merge several ranked lists of ids into one.
 * score(id) = sum over lists of weight / (k + rank), rank starting at 1.
 */
export interface RankedList {
  ids: string[];
  weight?: number;
}

export interface FusedResult {
  id: string;
  score: number;
  ranks: (number | null)[];
}

export function reciprocalRankFusion(lists: RankedList[], k = 60): FusedResult[] {
  const byId = new Map<string, FusedResult>();
  lists.forEach((list, li) => {
    const w = list.weight ?? 1;
    const seen = new Set<string>();
    list.ids.forEach((id, i) => {
      if (seen.has(id)) return;
      seen.add(id);
      let r = byId.get(id);
      if (!r) {
        r = { id, score: 0, ranks: lists.map(() => null) };
        byId.set(id, r);
      }
      r.score += w / (k + i + 1);
      r.ranks[li] = i + 1;
    });
  });
  return [...byId.values()].sort((a, b) => b.score - a.score);
}

/**
 * Turn a free-text query into a safe FTS5 MATCH expression.
 * Quoted phrases stay phrases; other words become quoted terms joined by OR,
 * so punctuation in user input can never break the FTS5 syntax.
 */
export function toFtsQuery(query: string): string | null {
  const parts: string[] = [];
  const phraseRe = /"([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = phraseRe.exec(query))) {
    const words = tokenize(m[1]);
    if (words.length) parts.push(`"${words.join(" ")}"`);
  }
  const rest = query.replace(phraseRe, " ");
  for (const w of tokenize(rest)) {
    if (STOPWORDS.has(w.toLowerCase())) continue;
    parts.push(`"${w}"`);
  }
  if (!parts.length) {
    // Query was only stopwords; fall back to all words.
    for (const w of tokenize(rest)) parts.push(`"${w}"`);
  }
  return parts.length ? [...new Set(parts)].join(" OR ") : null;
}

function tokenize(s: string): string[] {
  return s.match(/[\p{L}\p{N}][\p{L}\p{N}_\-.]*[\p{L}\p{N}]|[\p{L}\p{N}]/gu)?.map((w) => w.replace(/"/g, "")) ?? [];
}

const STOPWORDS = new Set(
  "a an and are as at be but by for from has have how i in is it its of on or that the this to was were what when where which who why will with about does do did can".split(" "),
);
