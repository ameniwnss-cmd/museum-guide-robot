const PUNCTUATION = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;
const SENTENCE_END = /(?<=[.!?…])\s+(?=["“']?[A-Z0-9])/;

function year(match: string): string {
  const value = Number.parseInt(match.slice(0, 4), 10);
  if (value < 1100 || value % 1000 < 10) return match;
  const plural = match.endsWith("s") ? "s" : "";
  const century = match.slice(0, 2);
  const rest = Number.parseInt(match.slice(2, 4), 10);
  if (rest === 0) return `${century} hundred${plural}`;
  if (rest < 10) return `${century} oh ${rest}${plural}`;
  return `${century} ${rest}${plural}`;
}

export function normalize(text: string): string {
  return text
    .replace(/[‘’]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[‐‑‒–]/g, "-")
    .replace(/\b(\d{4})[-–](\d{2,4})\b/g, "$1 to $2")
    .replace(/\b\d{4}s?\b/g, year)
    .replace(/(?<=\d),(?=\d)/g, "")
    .replace(/(?<=\d)-(?=\d)/g, " to ")
    .replace(/\bDr\.(?= [A-Z])/g, "Doctor")
    .replace(/\bMr\.(?= [A-Z])/g, "Mister")
    .replace(/\bMrs\.(?= [A-Z])/g, "Missus")
    .replace(/\bSt\.(?= [A-Z])/g, "Saint")
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

export interface Piece {
  readonly text: string;
  readonly punctuation: boolean;
}

export function pieces(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const match of text.matchAll(PUNCTUATION)) {
    const index = match.index ?? 0;
    if (index > last) out.push({ text: text.slice(last, index), punctuation: false });
    if (match[0].length > 0) out.push({ text: match[0], punctuation: true });
    last = index + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), punctuation: false });
  return out;
}

export function sentences(text: string, shortest = 4): string[] {
  const parts = text
    .split(SENTENCE_END)
    .map((part) => part.trim())
    .filter(Boolean);
  const merged: string[] = [];
  for (const part of parts) {
    const previous = merged.at(-1);
    if (previous !== undefined && previous.split(/\s+/).length < shortest) {
      merged[merged.length - 1] = `${previous} ${part}`;
    } else merged.push(part);
  }
  return merged;
}

export function fixPhonemes(phonemes: string): string {
  return phonemes
    .replace(/ʲ/g, "j")
    .replace(/r/g, "ɹ")
    .replace(/x/g, "k")
    .replace(/ɬ/g, "l")
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, " ")
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, "z")
    .replace(/(?<=nˈaɪn)ti(?!ː)/g, "di")
    .trim();
}

export const CHUNK_CHARS = 280;

export function speechChunks(text: string, maxChars = CHUNK_CHARS): string[] {
  const [first, ...rest] = sentences(text);
  if (first === undefined) return [];
  const chunks = [first];
  let current = "";
  for (const sentence of rest) {
    if (current && current.length + sentence.length + 1 > maxChars) {
      chunks.push(current);
      current = sentence;
    } else current = current ? `${current} ${sentence}` : sentence;
  }
  if (current) chunks.push(current);
  return chunks;
}
