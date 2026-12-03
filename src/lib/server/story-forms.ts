/**
 * Story-cast casting rules that are decided in code, never left to the
 * painter (a design block in a prompt means the model PAINTS that character):
 *
 *  - Staged-only names. The names of God, and the visionary figures of
 *    Daniel 7, enter a beat only where the silent [[direction]] stages them.
 *    Only the exact name "THE LORD" used to be guarded; a registry row called
 *    GOD (registered the first time a cast pass listed Him as a character)
 *    rode along into every later render and was matched by the word "God" in
 *    any narration — the unstaged glowing figure the frame audits kept
 *    removing. God is staged the way the scripts write it: "the LORD".
 *
 *  - Denials. A direction that says who is NOT in the shot ("EVE DOES NOT
 *    EXIST YET", "no woman anywhere", "The LORD is NOT in this scene") keeps
 *    that character out — it used to cast them, because only their name was
 *    looked for.
 *
 *  - Forms. One character, more than one locked look — Adam before and after
 *    Eden, a prince in rags. A script declares them as production notes:
 *
 *        # FORM — ADAM (UNFALLEN): <design>
 *
 *    and a beat uses a form only where its direction names the form's key as
 *    a whole word ("…ADAM in his unfallen form…"). Every other beat keeps the
 *    character's default look. The choice is stateless on purpose: a beat that
 *    says nothing gets the default, so a forgotten key can never carry the
 *    wrong look through the rest of a film.
 *
 * Pure functions only — no file system, no database — so the rules can be
 * tested without a render.
 */

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word, case-insensitive containment; only letters delimit a word, so
 *  "eve" is not found in "evening" and "lord" is found in "the LORD's". */
export function wordIn(text: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  return new RegExp(`(^|[^a-z])${escRe(t)}([^a-z]|$)`).test(text.toLowerCase());
}

const upper = (s: string) => s.trim().toUpperCase().replace(/\s+/g, " ");

/** Names of God: one being, however a cast pass happens to list Him. */
const GOD_NAME = /^(?:THE )?(?:LORD(?: GOD)?|GOD(?: ALMIGHTY| MOST HIGH)?|ALMIGHTY|MOST HIGH)$/;
/** Other figures that only a direction may stage. */
const VISION_NAME = /^(?:THE )?(?:ANCIENT OF DAYS|SON OF MAN|HOLY SPIRIT)$/;

export function isGodName(name: string): boolean {
  return GOD_NAME.test(upper(name));
}

export function isStagedOnly(name: string): boolean {
  const n = upper(name);
  return GOD_NAME.test(n) || VISION_NAME.test(n);
}

/** The same figure under two spellings ("ANCIENT OF DAYS", "THE ANCIENT OF
 *  DAYS") is one entry; every name of God is one entry. */
function figureKey(name: string): string {
  const n = upper(name);
  return GOD_NAME.test(n) ? "GOD" : n.replace(/^THE /, "");
}

// What makes "X is not …" a statement that X is ABSENT, as opposed to an
// ordinary negative about someone who is there ("Adam was not afraid", "the
// LORD is never hurried", "DAVID does not appear afraid", "the giant has never
// seen a boy like this"). A place phrase is enough on its own; a bare word
// like "seen" or "here" counts only when the clause ends there.
const PLACE =
  "(?:in\\s+(?:this|the|any)\\s+(?:scene|frame|shot|picture|image|beat)|in\\s+(?:view|frame|shot)|anywhere|exist(?:s|ed)?)";
const VERB = "(?:here|there|present|shown|seen|visible|staged|drawn|painted|appear)";
const END = "(?=\\s*(?:$|[.,;:!?)\\]—–-]))";
const BEING = "(?:is|are|was|were|does|do|did|must|may|shall|will|can)";
// "Eve was not yet made" — absent; "Adam was not made of stone" — not a denial.
const NOT_YET_MADE = "not\\s+yet\\s+(?:been\\s+)?(?:made|born|created|formed)";
// After "no woman", what makes it a denial of presence and not a quantifier
// ("no man could lift it").
const NO_CONTEXT = "(?=\\s+(?:anywhere|at\\s+all|here|in\\s+existence|in\\s+(?:this|the|any)\\s+(?:scene|frame|shot|picture|image|beat)|in\\s+(?:view|frame|shot)))";

/**
 * The direction with its statements that `term` is ABSENT taken out — "the
 * LORD is NOT in this scene", "the LORD God does not appear", "EVE DOES NOT
 * EXIST YET", "no LORD", "without the LORD", "no figure of the LORD",
 * "neither Eve nor the LORD". Case is kept, so capitals still mean something
 * to the caller. Deliberately narrow: only a denial of PRESENCE counts.
 * `strict` (used for a spelling derived by dropping an article — "woman" from
 * "the woman") also asks "no woman" to be followed by a word of place.
 */
export function withoutDenials(direction: string, term: string, strict = false): string {
  const n = escRe(term.trim().toLowerCase());
  if (!n) return direction;
  return direction
    .replace(
      new RegExp(
        `(^|[^a-z])${n}(?:\\s+(?:god|himself|herself|itself|themselves))?\\s+${BEING}\\s+(?:${NOT_YET_MADE}|(?:not|never)\\s+(?:yet\\s+)?(?:to\\s+be\\s+)?(?:${PLACE}(?![a-z])|${VERB}(?:\\s+(?:here|there|anywhere|yet|at\\s+all))?${END}))(?:\\s+yet(?![a-z]))?`,
        "gi"
      ),
      "$1 "
    )
    .replace(
      new RegExp(
        `(^|[^a-z])(?:no|not|never|without|neither|nor)\\s+(?:(?:sign|figure|trace|form|shape|glimpse)\\s+of\\s+)?(?:the\\s+)?${n}(?![a-z])${strict ? NO_CONTEXT : ""}`,
        "gi"
      ),
      "$1 "
    );
}

/** A name and its article-less spelling: "the woman" also answers to "woman",
 *  so "no woman anywhere" denies her. */
function spellings(terms: readonly string[]): { s: string; derived: boolean }[] {
  const out = new Map<string, boolean>();
  for (const t of terms) {
    const s = t.trim().toLowerCase().replace(/\s+/g, " ");
    if (s.length <= 2) continue;
    out.set(s, false);
    const bare = s.replace(/^(?:the|a|an)\s+/, "");
    if (bare.length > 2 && !out.has(bare)) out.set(bare, true);
  }
  return [...out.entries()].map(([s, derived]) => ({ s, derived }));
}

/**
 * Does this direction say the character (under any of these names) is NOT in
 * the shot? True only when it denies them and names them nowhere else — a
 * direction that keeps someone out of the first half of a beat and brings
 * them on in the second still has them.
 */
export function deniedByDirection(direction: string, terms: readonly string[]): boolean {
  const names = spellings(terms);
  let rest = direction;
  let denied = false;
  for (const n of names) {
    const next = withoutDenials(rest, n.s, n.derived);
    if (next !== rest) denied = true;
    rest = next;
  }
  return denied && !names.some((n) => !n.derived && wordIn(rest, n.s));
}

/**
 * Does this direction itself put the staged-only figure `name` in the shot?
 * God is staged the way every script writes it — "the LORD" (or LORD in
 * capitals: "the approaching LORD of light") — under whichever of His names
 * the cast lists Him; a passing "God's presence is warm light, no figure",
 * "the staff of God" or "a man of God" stages no one, and neither does "my
 * LORD the king" or a character called LORD CAPULET. The visions of Daniel 7
 * answer to their own name, with or without the article ("one like a son of
 * man"). Pass the direction in its original case.
 */
export function stagedByDirection(direction: string, name: string): boolean {
  const own = name.trim();
  if (isGodName(own)) {
    const d = withoutDenials(withoutDenials(direction, "the lord"), "lord");
    return (
      wordIn(d, "the lord") ||
      /(^|[^A-Za-z])(?<![Mm][Yy]\s)LORD(?![A-Za-z])(?!\s+(?!GOD\b|OF\b|HIMSELF\b)[A-Z]{2,})/.test(d)
    );
  }
  const bare = own.replace(/^the\s+/i, "");
  return wordIn(withoutDenials(direction, bare), bare);
}

/**
 * One figure, one design in a prompt. Keeps the first entry of each
 * staged-only figure (the film's own cast precedes recalled characters), and
 * for God prefers the entry named exactly THE LORD — the approved sheet.
 */
export function oneEntryPerFigure<T extends { name: string }>(present: T[]): T[] {
  const lord = present.find((c) => upper(c.name) === "THE LORD");
  const seen = new Set<string>();
  return present.filter((c) => {
    if (!isStagedOnly(c.name)) return true;
    const key = figureKey(c.name);
    if (key === "GOD" && lord && c !== lord) return false;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A cast pass may decorate a name ("ADAM (the first man)", "Adam, the first
 *  man"): the registry and the forms know it by the plain name. Only a
 *  descriptor is dropped — a group named with a comma ("HANANIAH, MISHAEL AND
 *  AZARIAH") keeps its whole name. */
export function plainCastName(name: string): string {
  return name
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s*[,;:—–]\s*(?:the|a|an)\s+.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The writer's `# CAST — NAME: …` / `# GROUP — NAME: …` lines, in script order. */
export function scriptCastLines(script: string): { name: string; design: string; group: boolean }[] {
  const out: { name: string; design: string; group: boolean }[] = [];
  const seen = new Set<string>();
  for (const m of script.matchAll(/^#[ \t]*(CAST|GROUP)[ \t]*[—–-]+[ \t]*([^:\r\n]{2,60}):[ \t]*(.+?)[ \t]*\r?$/gim)) {
    const name = plainCastName(m[2]).toUpperCase();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    // A CAST profile reads "Physical — … Personality — …": the painter needs the physical part.
    const body = m[3].trim();
    const physical = /Physical\s*[—–-]+\s*([\s\S]*?)(?:\s+Personality\s*[—–-]+|$)/i.exec(body)?.[1] ?? body;
    out.push({ name, design: physical.trim().replace(/\s+/g, " ").slice(0, 600), group: m[1].toUpperCase() === "GROUP" });
  }
  return out;
}

// The LLM writes ages in WORDS ("a teenager of about fifteen"), so a
// digits-only parse returned null for nearly every registered design — which
// collapsed the era gate and let E38's 85-year-old Daniel reuse the E36
// teenager's face sheet. Words count. (One rule for the renderer's registry
// lookup and the script-cast fallback.)
const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18,
  nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100,
};
/** The age a design states ("of about 33", "eighty years old", "aged about fifteen"), or null. */
export function ageOfDesign(d: string): number | null {
  const dig = d.match(/(?:about|of about|aged?)\s+(\d{1,3})/i) ?? d.match(/\b(\d{1,3})[\s-]*years?[\s-]*old/i);
  if (dig) return Number(dig[1]);
  const w = d.toLowerCase().match(/(?:about|aged?)\s+([a-z]+(?:[-\s][a-z]+){0,2})/);
  if (!w) return null;
  let n = 0;
  let any = false;
  for (const p of w[1].replace(/\s+/g, "-").split("-")) {
    const v = WORD_NUM[p];
    if (v === undefined) break; // ignore non-number tail ("fifty warm…")
    any = true;
    n = v === 100 ? (n || 1) * 100 : n + v;
  }
  return any && n > 0 && n < 150 ? n : null;
}
/** The registry's rule: the same person at the same age, give or take ten years (an unknown age matches). */
export function sameAge(a: number | null, b: number | null): boolean {
  return a === null || b === null || Math.abs(a - b) <= 10;
}

/**
 * The story cast without the LLM (build 44): when every provider fails the
 * cast pass, the film is still cast from the writer's own `# CAST` / `# GROUP`
 * lines — S1E05's re-render lost its cast to a timed-out call and painted
 * all 118 pictures with no sheet and no cast in any prompt.
 *  - A character registered at the CAST line's age (±10 years, the renderer's
 *    own rule — boy Isaac never gets grown Isaac's sheet) keeps the
 *    registry's design and aliases: the registered look is authoritative.
 *  - Anyone else is designed from their CAST line — and only when `beats`
 *    name them in at least `minBeats` pictures (default 2): each one costs a
 *    fresh paid turnaround sheet. (The renderer never registers them: a
 *    fallback cast writes no registry row.)
 *  - JESUS is cast only where He speaks: in an Old Testament film He appears
 *    in the lamp's vignettes, never by a name-match.
 */
export function castFromScript(
  script: string,
  registry: readonly { charname: string; design: string; aliases?: string[] }[],
  o: { beats?: readonly string[]; minBeats?: number } = {}
): { name: string; design: string; aliases: string[]; registered: boolean }[] {
  const speaksJesus = /^[ \t]*JESUS\b[^:\r\n]{0,30}:/im.test(script);
  const minBeats = o.minBeats ?? 2;
  const out: { name: string; design: string; aliases: string[]; registered: boolean }[] = [];
  for (const c of scriptCastLines(script)) {
    if (c.name === "JESUS" && !speaksJesus) continue;
    const age = ageOfDesign(c.design);
    const hit = registry.find((r) => r.charname === c.name && sameAge(age, ageOfDesign(r.design)));
    if (hit) {
      out.push({ name: c.name, design: hit.design, aliases: [...(hit.aliases ?? [])], registered: true });
      continue;
    }
    if (!c.design) continue;
    if (o.beats) {
      const term = c.name.replace(/^THE\s+/, "");
      const seen = o.beats.filter((t) => wordIn(t, term)).length;
      if (seen < minBeats) continue;
    }
    out.push({ name: c.name, design: c.design, aliases: [], registered: false });
  }
  return out;
}

export interface StoryForm {
  /** The character's name, upper-cased, as the cast list has it. */
  name: string;
  /** The word a direction uses to call for this form, lower-cased. */
  key: string;
  design: string;
}

const FORM_LINE = /^#[ \t]*FORM\b.*$/gim;

/** `# FORM — NAME (KEY): design` production notes, in script order. */
export function parseForms(script: string): StoryForm[] {
  const out: StoryForm[] = [];
  const re = /^#[ \t]*FORM[ \t]*[—–-]+[ \t]*([^:()\r\n]{2,40}?)[ \t]*\(([^)\r\n]{2,30})\)[ \t]*:[ \t]*(.{10,1500}?)[ \t]*\r?$/gim;
  for (const m of script.matchAll(re)) {
    const name = upper(m[1]);
    const key = m[2].trim().toLowerCase().replace(/\s+/g, " ");
    const design = m[3].trim();
    if (!name || !key || out.some((f) => f.name === name && f.key === key)) continue;
    out.push({ name, key, design });
    if (out.length >= 12) break;
  }
  return out;
}

/** How many `# FORM` lines the script has — more than parseForms returns
 *  means a line was malformed (or a duplicate) and its look will not be used. */
export function countFormLines(script: string): number {
  return (script.match(FORM_LINE) ?? []).length;
}

/** The script without its FORM notes — for passes that should read only the
 *  default looks (the cast pass would fold two forms into one design). */
export function withoutFormNotes(script: string): string {
  return script.replace(/^#[ \t]*FORM\b.*(?:\r?\n|$)/gim, "");
}

/** The form this beat's direction calls for: the first declared form of the
 *  character whose key the direction names as a whole word; null = default.
 *  A key that is only denied ("no longer unfallen") does not call the form. */
export function formFor<T extends StoryForm>(forms: readonly T[], charName: string, direction: string): T | null {
  const n = upper(charName);
  return (
    forms.find((f) => {
      if (f.name !== n) return false;
      const d = direction.replace(
        new RegExp(`(?:no\\s+longer|not|never)\\s+(?:in\\s+)?(?:(?:his|her|its|their|the)\\s+)?${escRe(f.key)}(?![a-z])`, "gi"),
        " "
      );
      return wordIn(d, f.key);
    }) ?? null
  );
}

/** Registry key of a form: its own row beside the character's, never recalled
 *  as a character. */
export function formRegistryKey(f: { name: string; key: string }): string {
  return `FORM:${f.name}:${f.key.toUpperCase()}`;
}

/**
 * A FORM design that makes its character shine — "a soft holy glow", "clothed
 * in light", "a mantle of golden-white light". The inspector must not take
 * that light for the unstaged luminous figure it is told to fail, and the
 * painter must not be told to leave it out. Deliberately strict: "with light
 * brown hair", "in a light blue robe", "a radiant smile" and "in the evening
 * light" are not glows.
 */
export function designGlows(design: string): boolean {
  return (
    /\b(?:holy|heavenly|golden|golden-white|white-gold|soft|gentle|warm)\s+(?:glow|radiance|halo)\b/i.test(design) ||
    /\b(?:clothed|wrapped|robed|mantled|veiled)\s+in\s+(?:[a-z-]+\s+){0,3}(?:light|radiance|glory)\b/i.test(design) ||
    /\b(?:garment|mantle|robe|wrap|figure|being|face)\s+(?:made\s+)?of\s+(?:[a-z-]+\s+){0,3}light\b/i.test(design)
  );
}

// What says a figure IS light: a face or figure made of light, no features,
// wholly light. Checked match by match, so a design that says what the
// character is NOT ("never a figure made of light" — Adam's unfallen form)
// does not count.
const LIGHT_BEING =
  /\bangel(?:s|ic)?\b|featureless|\bno (?:drawn )?(?:face|features)\b|\bfaces? (?:is |are )?(?:only |made )?(?:of )?(?:pure |soft |warm |golden |white-gold )*light\b|\bfigures? of [a-z, -]{0,30}\blight\b|\b(?:made|rendered) (?:wholly |entirely )?(?:of|as) [a-z, -]{0,30}\blight\b|\bwholly (?:overwhelming )?light\b|\b[a-z]+-shaped [a-z ]{0,20}\blight\b/gi;

/**
 * A being of light — God under any of His names, an angel, a figure whose
 * design makes face or body of light — as opposed to a human being, who keeps
 * human skin even when a soft glow rests on them (designGlows). The 3D
 * re-rendering of a sheet asks for one or the other: told about both, it gave
 * Joseph of Nazareth glowing pale skin in three panels of his 3D sheet.
 */
export function beingOfLight(name: string, design: string): boolean {
  if (isGodName(name) || /\b(?:angels?|heavenly host|cherub(?:im)?|seraph(?:im)?)\b/i.test(name)) return true;
  for (const m of design.matchAll(LIGHT_BEING)) {
    const before = design.slice(Math.max(0, (m.index ?? 0) - 28), m.index);
    if (!/\b(?:never|not|nor|no|without)\b[^,;.:]*$/i.test(before)) return true;
  }
  return false;
}

/**
 * What a multi-image edit is told about its references (xAI addresses them as
 * <IMAGE_0>, <IMAGE_1> … in the order sent): the place's plate first when
 * there is one, then each person's sheet. A sheet only says who someone is —
 * img2img from line-up sheets has handed back "storybook pages" with the
 * line-up still in them, so the brief forbids every trace of a sheet's layout.
 * `others` = people the picture names who have no reference here.
 */
export function referenceBrief(people: readonly string[], place: string | null, others: number): string {
  const tag = (k: number) => `<IMAGE_${k}>`;
  const off = place ? 1 : 0;
  const roles = [
    ...(place ? [`${tag(0)} is the set, ${place}`] : []),
    ...people.map((n, k) => `${tag(k + off)} is the character reference sheet of ${n}`),
  ];
  return (
    ` The reference images: ${roles.join("; ")}.` +
    " Paint ONE new scene for exactly this moment, as one continuous full-bleed cinematic frame." +
    (place
      ? ` The place is the place of ${tag(0)}: the same buildings, objects, shapes, materials and colours — each object in it is that very object, never another one like it — seen from whatever view and distance this moment calls for.`
      : "") +
    ` ${people.map((n, k) => `${n} is the person of ${tag(k + off)}`).join("; ")} — the same face, age, skin tone, hair, build, clothes and colours as on that sheet, now posed, lit and placed for this moment.` +
    (others ? " Anyone else this scene names is painted from the words above." : "") +
    " A sheet only shows who a person is: never copy its layout — no side-by-side views, no repeated copies of anyone, no panels, no line-up, no plain studio backdrop; each person appears EXACTLY ONCE. NOT a storybook page, no page borders, no margins, no caption area, and ABSOLUTELY NO text, letters, or words anywhere; if any text, panel or page layout would appear, replace it with plain scenery instead."
  );
}

/** A design that must be framed at the waist: the rotating framing words of a
 *  style ("wide establishing shot", "low-angle wonder shot") must not undo it. */
export function designIsWaistUp(design: string): boolean {
  return /\bwaist[- ]up\b|\bfrom the waist up\b/i.test(design);
}

/**
 * Song runs. Four or more consecutive short fireside lines traded between two
 * or more speakers are a sung verse (karaoke captions, a song bed) — but ONLY
 * if they rhyme. Quick spoken banter is also short lines traded back and
 * forth, and it used to be set to music by mistake, which forced every
 * fireside exchange to be padded with long lines. One rhymed pair of
 * neighbouring lines (or a repeated closing word, as in a chant) marks a song.
 * Returns, for each line, whether it is sung.
 */
export function songLines(
  lines: { frame: boolean; speaker: string; text: string }[],
  /** The last word of a line, folded (lang.ts lastWord); English when absent. */
  lastWordOf?: (text: string) => string
): boolean[] {
  const out = lines.map(() => false);
  const lastWord = lastWordOf ?? ((t: string) => {
    const w = t.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").toLowerCase().match(/[a-z']+/g);
    return w ? w[w.length - 1].replace(/'/g, "") : "";
  });
  const rhymes = (a: string, b: string) => {
    if (!a || !b) return false;
    if (a === b) return true;
    const n = Math.min(a.length, b.length) <= 3 ? 2 : 3;
    return a.length >= n && b.length >= n && a.slice(-n) === b.slice(-n);
  };
  const short = (l: (typeof lines)[number]) => l.frame && l.text.length < 100;
  let start = 0;
  for (let i = 0; i <= lines.length; i++) {
    if (i < lines.length && short(lines[i])) continue;
    const run = lines.slice(start, i);
    if (run.length >= 4 && new Set(run.map((l) => l.speaker)).size >= 2) {
      const ends = run.map((l) => lastWord(l.text));
      // neighbours, or alternate lines (A-B-A-B verses rhyme on the even lines)
      const sung = ends.some((e, k) => rhymes(e, ends[k + 1] ?? "") || rhymes(e, ends[k + 2] ?? ""));
      if (sung) for (let k = start; k < i; k++) out[k] = true;
    }
    start = i + 1;
  }
  return out;
}
