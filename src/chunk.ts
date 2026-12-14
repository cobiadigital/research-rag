/**
 * Split text into overlapping chunks, preferring paragraph, then sentence,
 * then word boundaries. Sizes are in characters (roughly 4 chars per token).
 */
export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
}

export function chunkText(text: string, opts: ChunkOptions = {}): string[] {
  const maxChars = opts.maxChars ?? 1500;
  const overlap = Math.min(opts.overlapChars ?? 200, Math.floor(maxChars / 3));
  const clean = normalizeText(text);
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  // Break into "units" no longer than maxChars, at the most natural boundary.
  const units: string[] = [];
  for (const para of clean.split(/\n{2,}/)) {
    const p = para.trim();
    if (!p) continue;
    if (p.length <= maxChars) {
      units.push(p);
      continue;
    }
    for (const sentence of splitSentences(p)) {
      if (sentence.length <= maxChars) units.push(sentence);
      else units.push(...hardSplit(sentence, maxChars));
    }
  }

  // Greedily pack units into chunks, carrying an overlap tail forward.
  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    const joiner = current ? "\n\n" : "";
    if (current && current.length + joiner.length + unit.length > maxChars) {
      chunks.push(current);
      const tail = overlapTail(current, overlap);
      current = tail && tail.length + 2 + unit.length <= maxChars ? `${tail}\n\n${unit}` : unit;
    } else {
      current = current + joiner + unit;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export function normalizeText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitSentences(p: string): string[] {
  const parts = p.match(/[^.!?\n]+(?:[.!?]+["')\]]*|\n|$)\s*/g);
  return (parts ?? [p]).map((s) => s.trim()).filter(Boolean);
}

function hardSplit(s: string, maxChars: number): string[] {
  const out: string[] = [];
  let rest = s;
  while (rest.length > maxChars) {
    let cut = rest.lastIndexOf(" ", maxChars);
    if (cut < maxChars / 2) cut = maxChars;
    out.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) out.push(rest);
  return out;
}

function overlapTail(chunk: string, overlap: number): string {
  if (overlap <= 0 || chunk.length <= overlap) return "";
  const start = chunk.length - overlap;
  const space = chunk.indexOf(" ", start);
  return (space === -1 ? chunk.slice(start) : chunk.slice(space + 1)).trim();
}
