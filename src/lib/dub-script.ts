/**
 * Dub scripts (build 45): the pure text work behind dubbing a script film —
 * splitting a screenplay into what is spoken and what must never change,
 * translating the spoken half, and checking a customer's corrected
 * translation before it is rendered.
 *
 * No imports on purpose: the dub route, the dub-draft job, the Dub tool in the
 * browser and the unit tests all load this same file. The model call is passed
 * in, so nothing here knows about providers or keys.
 */

/** Languages a film can be dubbed into: code → English name (used in prompts and messages). */
export const DUB_LANGS: Record<string, string> = {
  es: "Spanish",
  pt: "Portuguese",
  fr: "French",
  de: "German",
  it: "Italian",
  hi: "Hindi",
  id: "Indonesian",
  ja: "Japanese",
  ko: "Korean",
  tr: "Turkish",
  nl: "Dutch",
  pl: "Polish",
  ru: "Russian",
  th: "Thai",
  vi: "Vietnamese",
  zh: "Simplified Chinese",
  "zh-TW": "Traditional Chinese",
  ar: "Arabic",
};

const DUB_SCHEMA = {
  type: "object",
  properties: { lines: { type: "array", items: { type: "string" } } },
  required: ["lines"],
  additionalProperties: false,
};

/**
 * A speaker label with an optional voice tag (`NAOMI:`, `VOICE(atlas):`). It
 * stays verbatim through translation so casting and voice assignment survive.
 */
const SPEAKER_RE = /^([A-Z][A-Z0-9 _'’-]{0,40}(?:\([a-z0-9_-]{1,24}\))?:\s*)(.*)$/;
const DIRECTION_RE = /\[\[[^\]]*\]\]/g;

/**
 * One line of a screenplay. `keep` lines are never spoken (blank lines, `#`
 * production notes, lines that are only a `[[direction]]`) and pass through
 * untouched. A spoken line is its speaker label, the words, and its
 * `[[directions]]` — the directions stay in English because they feed the
 * art prompts.
 */
export type ScriptSeg = { keep: string } | { prefix: string; text: string; dirs: string };

export function parseScriptLine(line: string): ScriptSeg {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) return { keep: line };
  const dirs = (trimmed.match(DIRECTION_RE) ?? []).join(" ");
  const spoken = trimmed.replace(DIRECTION_RE, " ").replace(/\s{2,}/g, " ").trim();
  if (!spoken) return { keep: line };
  const m = spoken.match(SPEAKER_RE);
  if (m && m[2]) return { prefix: m[1], text: m[2], dirs };
  return { prefix: "", text: spoken, dirs };
}

export function parseScript(script: string): ScriptSeg[] {
  return script.split(/\r?\n/).map(parseScriptLine);
}

/** A spoken line put back together the one way the renderer reads it. */
function buildLine(seg: { prefix: string; dirs: string }, text: string): string {
  return `${seg.prefix}${text}${seg.dirs ? ` ${seg.dirs}` : ""}`;
}

/**
 * Does a line, once built, read back as exactly what was meant — this speaker
 * label, these directions, these words? The renderer reads lines the same way
 * parseScriptLine does, so a line that reads back differently would be PLAYED
 * differently: words that begin `NAOMI(atlas):` on a narration line become a
 * new speaker with a chosen voice.
 */
function readsAs(line: string, seg: { prefix: string; dirs: string }, text: string): boolean {
  const back = parseScriptLine(line);
  return "text" in back && back.prefix === seg.prefix && back.dirs === seg.dirs && back.text === text;
}

/**
 * Words that came back from a model or a text box, made safe to sit on one
 * spoken line: no line breaks (they would shift every line after it), no
 * `[[direction]]` brackets and no leading `#` (either would turn spoken words
 * into something the renderer never says).
 *
 * The strip runs until nothing changes. Once is not enough: taking the
 * brackets out of `[]][castle at night][[]` leaves `[[castle at night]]` — a
 * new direction, made by the cleaning itself — and taking them off the front
 * of `[[# note` leaves a `#`.
 */
export function cleanSpoken(text: string): string {
  let s = String(text);
  for (;;) {
    const next = s
      .replace(/\s*[\r\n]+\s*/g, " ")
      .replace(/\[\[|\]\]/g, "")
      .replace(/^[#\s]+/, "")
      .replace(/\s{2,}/g, " ")
      .trim();
    if (next === s) return s;
    s = next; // every pass that changes anything makes it shorter, so this ends
  }
}

/** The model call `translateScript` needs — `llmComplete` fits it. */
export type DubComplete = (
  system: string,
  prompt: string,
  schema: Record<string, unknown>,
  opts: { tier: "standard"; maxTokens: number; task: string; purpose: string }
) => Promise<{ text: string } | null>;

/**
 * Line-by-line screenplay translation. Only the spoken half of each line is
 * translated: speaker labels and voice tags stay verbatim, `#` production
 * notes and `[[stage directions]]` stay in English because they are never
 * spoken. Chunked so feature-length scripts never hit a token ceiling.
 * Returns null when a chunk could not be translated after three tries.
 */
export async function translateScript(
  script: string,
  language: string,
  complete: DubComplete,
  onProgress?: (done: number, total: number) => void
): Promise<string | null> {
  const segs = parseScript(script);
  const jobs = segs
    .map((s, i) => ({ s, i }))
    .filter((x): x is { s: { prefix: string; text: string; dirs: string }; i: number } => "text" in x.s);

  const CHUNK = 25;
  const out = new Map<number, string>();
  for (let at = 0; at < jobs.length; at += CHUNK) {
    const batch = jobs.slice(at, at + CHUNK);
    // One bad answer (a dropped line, broken JSON, a provider hiccup) used to
    // throw away every chunk already translated. Each chunk gets three tries.
    let lines: unknown[] | null = null;
    for (let attempt = 1; attempt <= 3 && !lines; attempt++) {
      const res = await complete(
        `Translate each line of spoken video dialogue into natural, conversational ${language} — written for the EAR, not the page. Keep every personal name, place name, number, and Bible reference. Never merge, split, add, or drop lines. Return JSON {"lines": [...]} with exactly ${batch.length} strings in the same order.`,
        JSON.stringify(batch.map((b) => b.s.text)),
        DUB_SCHEMA as unknown as Record<string, unknown>,
        { tier: "standard", maxTokens: 4000, task: "llm.translate", purpose: "dub" }
      ).catch(() => null);
      if (!res) continue;
      try {
        const got = (JSON.parse(res.text) as { lines?: unknown }).lines;
        if (Array.isArray(got) && got.length === batch.length) lines = got;
      } catch {
        /* not JSON — try again */
      }
    }
    if (!lines) return null;
    const got = lines;
    batch.forEach((b, j) => out.set(b.i, cleanSpoken(String(got[j] ?? ""))));
    onProgress?.(Math.min(jobs.length, at + CHUNK), jobs.length);
  }

  const rebuilt = segs
    .map((s, i) => {
      if ("keep" in s) return s.keep;
      const text = out.get(i) || s.text;
      const line = buildLine(s, text);
      // A translation that would be read as a speaker label or a direction is
      // not used: the line keeps its original words.
      return readsAs(line, s, text) ? line : buildLine(s, s.text);
    })
    .join("\n");
  return rebuilt.trim().length >= 40 ? rebuilt : null;
}

/** A spoken line as the review screen shows it: which line, who says it, the words. */
export interface SpokenRow {
  /** Index of the line in the script (split on line breaks). */
  i: number;
  /** Speaker label without its colon or voice tag; "" for plain narration. */
  speaker: string;
  text: string;
}

export function spokenRows(script: string): SpokenRow[] {
  const rows: SpokenRow[] = [];
  parseScript(script).forEach((s, i) => {
    if ("keep" in s) return;
    rows.push({ i, speaker: s.prefix.replace(/(\([^)]*\))?:\s*$/, "").trim(), text: s.text });
  });
  return rows;
}

/**
 * The draft with the customer's corrections laid in: `edits` maps a line index
 * to its new spoken words. Everything else — labels, notes, directions, line
 * order — is the draft's own.
 */
export function applySpokenEdits(draft: string, edits: Record<number, string>): string {
  return draft
    .split(/\r?\n/)
    .map((line, i) => {
      if (!(i in edits)) return line;
      const seg = parseScriptLine(line);
      if ("keep" in seg) return line;
      const text = cleanSpoken(edits[i]) || seg.text;
      const built = buildLine(seg, text);
      // An edit that would be read as a label or a direction leaves the line as it was.
      return readsAs(built, seg, text) ? built : line;
    })
    .join("\n");
}

const MAX_SPOKEN_CHARS = 1500;
const MAX_SCRIPT_CHARS = 80000;

/**
 * The longest script the normal script route renders (api/script-video): a
 * screenplay with speaker labels is narrated line by line and may be long; a
 * plain script goes to the voice in one call.
 */
export const SCRIPT_CAPS = { screenplay: 24000, plain: 4800 } as const;

/**
 * How long one corrected line may be: about twice the draft's line. A
 * correction changes words; it does not turn a sentence into a chapter — and
 * every character is narrated, painted and paid for.
 */
export function reviewedLineLimit(draftText: string): number {
  return Math.min(MAX_SPOKEN_CHARS, 2 * draftText.length + 80);
}

/**
 * How long the whole corrected script may be: half as long again as the
 * draft, and never above `routeCap` — the cap the normal script route applies
 * to a script of this kind (SCRIPT_CAPS). One case stands apart: when the
 * server's OWN draft is already longer than that cap (a long film, a wordy
 * language), the corrected script may be as long as the draft and no longer —
 * otherwise a draft could not be rendered even untouched.
 */
export function reviewedScriptLimit(draft: string, routeCap?: number): number {
  const grown = Math.floor(1.5 * draft.length) + 200;
  const hard = Math.min(MAX_SCRIPT_CHARS, routeCap && routeCap > 0 ? Math.max(routeCap, draft.length) : MAX_SCRIPT_CHARS);
  return Math.min(grown, hard);
}

/**
 * Check a reviewed translation against the server's own draft before it is
 * rendered: the same number of lines, every note and direction untouched,
 * every speaker label the same — only spoken words may differ, and only by so
 * much (reviewedLineLimit, reviewedScriptLimit; `routeCap` is the normal
 * script route's cap for this kind of script). On success the script is
 * rebuilt from the draft's structure and the reviewed words, and every
 * rebuilt line is read back to prove that nothing but words came through.
 * The error is written for the customer.
 */
export function validateReviewedScript(
  draft: string,
  reviewed: string,
  opts: { routeCap?: number } = {}
): { ok: true; script: string; changed: number } | { ok: false; error: string } {
  if (typeof reviewed !== "string" || reviewed.length > MAX_SCRIPT_CHARS) {
    return { ok: false, error: "The corrected translation is too long to render." };
  }
  const d = draft.split(/\r?\n/);
  const r = reviewed.split(/\r?\n/);
  if (d.length !== r.length) {
    return {
      ok: false,
      error: `The corrected translation has ${r.length} lines and the draft has ${d.length}. Lines cannot be added, removed or split — correct the words inside each line.`,
    };
  }
  const out: string[] = [];
  let changed = 0;
  for (let i = 0; i < d.length; i++) {
    const ds = parseScriptLine(d[i]);
    const rs = parseScriptLine(r[i]);
    const at = `Line ${i + 1}`;
    if ("keep" in ds) {
      if (r[i] !== d[i]) {
        return { ok: false, error: `${at} is a note or a picture direction and cannot be changed here.` };
      }
      out.push(d[i]);
      continue;
    }
    if ("keep" in rs) {
      return { ok: false, error: `${at} has no spoken words left. Every spoken line needs words — it cannot be emptied or turned into a note.` };
    }
    if (rs.prefix.trim() !== ds.prefix.trim()) {
      return { ok: false, error: `${at}: the speaker label changed. Only the spoken words can be corrected.` };
    }
    if (rs.dirs !== ds.dirs) {
      return { ok: false, error: `${at}: a picture direction changed. Only the spoken words can be corrected.` };
    }
    const text = cleanSpoken(rs.text);
    if (!text) return { ok: false, error: `${at} has no spoken words left.` };
    const maxLine = reviewedLineLimit(ds.text);
    if (text.length > maxLine) {
      return {
        ok: false,
        error: `${at} is too long: it has ${text.length} characters, and a corrected line can be about twice as long as the translated one (${maxLine} characters at most here).`,
      };
    }
    const line = buildLine(ds, text);
    if (!readsAs(line, ds, text)) {
      return {
        ok: false,
        error: `${at}: the words would be read as a speaker label or a picture direction instead of being spoken. Reword the start of the line.`,
      };
    }
    if (text !== ds.text) changed++;
    out.push(line);
  }
  const script = out.join("\n");
  const maxScript = reviewedScriptLimit(draft, opts.routeCap);
  if (script.length > maxScript) {
    return {
      ok: false,
      error: `The corrected translation is too long to render: it has ${script.length} characters and may have ${maxScript} at most. Shorten some of the lines you lengthened.`,
    };
  }
  return { ok: true, script, changed };
}
