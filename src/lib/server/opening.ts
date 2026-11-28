/**
 * The first five minutes (owner, 2026-11-27: "implement the rendering style
 * that will hold viewers in the first 5 minutes").
 *
 * The series' first films kept viewers for about a sixth of their length, and
 * the opening is where they were lost: a cold open of ~3.5 s cut from ONE
 * still, a title card over a blurred 2D cast sheet (one 3D film's card even
 * showed a sheet with a watermark), long holds on one picture, music holes.
 * This file holds what the renderer (render.ts), the opening repair tool
 * (scripts/server/preroll.mjs) and the master pass (tools/master-pass.mjs)
 * share, so all three cut the same opening and the same scenes:
 *  - the cold open: 2–3 of the film's own most striking MOVING shots;
 *  - the title, ≤ 2 s over the last of them, in the channel's thumbnail style
 *    (Anton, solid red with a thick white outline and a soft dark shadow);
 *  - a second framing in every long story scene of the first five minutes;
 *  - the thumbnail in the same channel style;
 *  - a clip shorter than its scene slowed to fit, never looped.
 *
 * Plain TypeScript with node: imports only and erasable syntax: the server
 * tools import this very file (Node strips the types), so there is one recipe,
 * not a renderer recipe and a drifting copy in a repair script — the copy is
 * how the cold open once kept showing frames the audits had already fixed.
 */
import fs from "node:fs";
import path from "node:path";

/** Runs a command in a directory; stderr comes back (ffmpeg reports there). */
export type Runner = (cmd: string, args: string[], cwd: string) => Promise<{ code: number; err: string }>;

/** The slice of a film plan's beat this file reads (render.ts FilmBeat). */
export interface OpeningBeat {
  i: number;
  text: string;
  start: number;
  dur: number;
  kind: string;
  file: string;
  frame?: boolean;
  song?: boolean;
  lip?: boolean;
  cue?: { kind: string; key?: string };
  fx?: { grade?: string; speed?: number; freeze?: boolean; kb?: unknown };
  /** The premium move this scene was animated with (render.ts animation pass). */
  motion?: "dolly" | "bloom";
  /** Seconds into the scene where its second framing starts (markSecondFramings). */
  reframe?: number;
}
export interface OpeningPlan {
  beats: OpeningBeat[];
  wide?: boolean;
  hook?: string;
}

/** What a cold open was cut from, kept in plan.json so it can be re-cut. */
export interface ColdOpen {
  shots: { i: number; file: string; from: number; frames: number }[];
  xfade: number;
  titleFrames: number;
  title: string;
  size: number;
}

/** The channel's thumbnail red (look book, 2026-11-27). */
export const CHANNEL_RED = "0xE1121E";
/** The title holds 1.8 s (≤ 2 s) over the last cold-open shot. */
export const TITLE_FRAMES = 54;
/** Cross-fade between cold-open shots: 0.3 s. */
const XFADE = 9;
// The opening title sits high in the frame like the thumbnail line, not across
// the middle where the hero's faces are (S2E01's centred title covered Mary).
const OPEN_TITLE_Y = "h*0.06";

// Cutting Room grade presets — shared by the scene segments and the cold open,
// so a golden-graded scene is golden in the teaser too.
export const GRADE_FILTERS: Record<string, string> = {
  warm: "eq=gamma_r=1.05:gamma_b=0.94:saturation=1.12",
  cool: "eq=gamma_b=1.06:gamma_r=0.95:saturation=0.95",
  // NB colorbalance options are rs/gs/bs (shadows), rm/gm/bm (midtones),
  // rh/gh/bh (highlights) — an invalid name fails the whole filtergraph
  // ("Option not found"), which is how E00 caught the old 'ms=' typo here.
  night: "eq=brightness=-0.07:saturation=0.72,colorbalance=bs=0.12:bm=0.06",
  golden: "colorbalance=rs=0.10:rm=0.05:bs=-0.08,eq=saturation=1.1",
  dream: "gblur=sigma=1.2,eq=brightness=0.04:saturation=1.08",
  // Picture cues: a remembered night glows amber (colour only — a second
  // vignette on top of the still's own blacked the frame out); a night still
  // to come is cooler, like the sky before dawn.
  memory: "colorbalance=rs=0.10:rm=0.07:bs=-0.09,eq=saturation=0.88:brightness=0.03",
  ahead: "colorbalance=bs=0.09:bm=0.05:rh=0.03,eq=saturation=0.9:brightness=0.04",
};

// The premium moves of the animation pass (render.ts): one dolly zoom per
// film on the most towering reveal, up to two scenes that paint themselves
// into being. They are the film's most striking shots by design.
export const DOLLY_RE = /\b(giant|towered|towering|loomed|enormous|vast|mighty|wall of)\b/i;
export const BLOOM_RE =
  /\b(light (burst|broke|bloomed)|burst (from|out|across)|grass unrolling|land rose up|rolling the dark(ness)? back|bloom(ed|ing) into|sowing sparks|glowed to life|came alive|out of nothing)\b/i;

/**
 * A picture directed with NOBODY in it — the animation pass keeps it a still
 * (the animator invents a visitor in an empty place), the cold open skips it.
 * Only wording that empties the picture counts: "no people" (anywhere), "no
 * one / nobody / no person / no figure anywhere", "nobody is in the picture",
 * "no one in the scene." — and never a safety sentence about people who ARE
 * there: build 40's "no (one|person|figures?) in" also caught "no one in the
 * picture is hit", and S1E05's whole feast sequence would have played as stills.
 */
export const EMPTY_PICTURE =
  /\bno people\b|\b(?:nobody|no one|no person|no figures?) anywhere\b|\b(?:nobody|no one|no person|no figures?) (?:is |are )?in (?:the|this) (?:picture|scene|frame|shot)\s*(?:[.;!]|$)/i;

// ---- Pictures with nobody in them (build 44) -----------------------------------
//
// Used ONLY to choose the animation prompt of a picture and to have its clip
// checked for invented people afterwards — never to fail or repaint a still
// (the QA gate's no-people rule keeps the explicit EMPTY_PICTURE wording). So
// the rule leans hard towards "someone is there": any sign of a person, and
// the picture is not empty.

// Body parts count as a person — except "the face of the deep", "the foot of the ramp", "forty feet high".
const BODY =
  "(?:faces?|heads?|arms?|hands?|eyes?|mouths?|lips?|fingers?|knuckles?|shoulders?|foreheads?|brows?|cheeks?|beards?|knees?|toes?|hair)(?!\\s+of\\b)|feet(?!\\s+(?:of|high|tall|long|wide|deep|across|away)\\b)";
const PERSON_NOUN = new RegExp(
  "\\b(?:" +
    [
      "people|persons?|human|humans|man|men|woman|women|boys?|girls?|child(?:ren)?|kids?|bab(?:y|ies)|infants?|toddlers?|grown-ups?|adults?",
      "elders?|youths?|lads?|maidens?|lad(?:y|ies)|gentlem[ae]n|family|families|household|crowds?|multitudes?|throngs?|hosts?|arm(?:y|ies)",
      "guests?|townspeople|townsfolk|folk|villagers?|neighbou?rs|strangers?|onlookers?|bystanders?|passers-by|figures?|silhouettes?",
      "someone|somebody|anyone|anybody|everyone|everybody|father|mother|parents?|sons?|daughters?|wife|wives|husbands?|brothers?|sisters?",
      "uncles?|aunts?|cousins?|grand(?:father|mother|parent|child|son|daughter)s?|grandchildren|bride|groom|kings?|queens?|princes?|princess(?:es)?",
      "lords?|nobles?|officials?|officers?|chiefs?|captains?|commanders?|generals?|governors?|rulers?|shepherds?|soldiers?|guards?|sentr(?:y|ies)",
      "warriors?|archers?|spearm[ae]n|horsem[ae]n|riders?|charioteers?|chariots?|priests?|prophets?|apostles?|disciples?|pharisees?|scribes?|levites?",
      "servants?|slaves?|maids?|stewards?|overseers?|taskmasters?|forem[ae]n|herdsm[ae]n|herders?|fisherm[ae]n|fishers?|hunters?|farmers?|sailors?",
      "merchants?|traders?|sellers?|buyers?|travell?ers?|wanderers?|pilgrims?|nomads?|messengers?|heralds?|smiths?|masons?|carpenters?|potters?",
      "weavers?|builders?|workers?|labou?rers?|bakers?|cooks?|leaders?|teachers?|preachers?|singers?|dancers?|musicians?|players?|mourners?",
      "followers?|believers?|worshipp?ers?|prisoners?|captives?|robbers?|thie(?:f|ves)|invaders?|raiders?|settlers?|bearers?|porters?|drivers?",
      "keepers?|gatekeepers?|innkeepers?|shopkeepers?|collectors?|owners?|members?|customers?|clients?|coach(?:es)?|staff|team|students?|pupils?",
      "doctors?|nurses?|patients?|angels?|cherub(?:im|s)?|seraph(?:im|s)?|giants?|enem(?:y|ies)|widows?|orphans?|lepers?|beggars?|twins?|couples?",
      "tribes?|israelites|hebrews|egyptians|philistines|romans|crew|congregation|assembly|choir|company|party",
      // what someone wears or holds — and an inhabited camp — puts them in the picture too
      "robes?|cloaks?|mantles?|tunics?|turbans?|veils?|garments?|sandals?|carried|carrying|held(?! breath)|holding|cupped|handful|clutch(?:ed|ing)",
      // …and so does a place people fill: a camp, a town, its streets, a ship at sea, a marching column
      "camp|cookfires?|campfires?|towns?|city|cities|villages?|market(?:place)?s?|streets?|rooftops|courtyards?|ships?|procession|caravans?|head of the column",
      "he|she|him|his|her|hers|himself|herself|they|them|their|theirs|themselves|we|us|our|i|me|my|you|your",
      BODY,
    ].join("|") +
    ")\\b",
  "i"
);
// Capital words that are emphasis or framing, not a person.
const CAPS_OK = new Set(
  "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE FORTY HUNDRED THOUSAND NOT NO ONLY EXACTLY ALL EVERY NEVER ALONE EMPTY STILL SAME HUGE TINY BIG SMALL FULL CLOSED OPEN WIDE CLOSE DETAIL MEDIUM SHOW HOLD KEEP AHEAD RECALL"
    .split(" ")
);

/** A direction without cue words, keys and place labels ("SHOW: THE ARK: wide: …" → "wide: …"), Music:/Motion: clauses and the script's place names. */
function pictureWords(dir: string, places: readonly string[]): string {
  let t = dir
    .replace(/\b(?:Music|Motion):\s*[^.;\]]*/gi, " ")
    .replace(/\b(?:SHOW|HOLD|(?:KEEP|AHEAD|RECALL)\s+[^\s:]+)\s*:/g, " ")
    .replace(/\b(?:KEEP|AHEAD|RECALL)\s+[a-z0-9][a-z0-9/_-]{2,63}\b/gi, " ")
    .replace(/\b[A-Z][A-Z'’ -]{2,40}:/g, " ");
  for (const p of places) if (p.trim().length > 2) t = t.split(p.trim()).join(" ");
  return t;
}

/** The direction without the phrases that keep someone OUT ("No Noah in this scene", "with no sandals", "not a living thing", "no hand"). */
export function withoutNegatedPhrases(text: string): string {
  return text.replace(
    /\b(?:no one|nobody|not (?:a|one|any)|not|none of|none|no|never|without(?: any)?|nothing|neither|nor|unseen|invisible)\b(?:[ \t]+(?!(?:in|on|at|is|are|was|were|be|and|but|or|with|as|to|from|of|for|by|anywhere|here|there|alone|else|yet|in sight|at all)\b)[\w'’-]+){0,3}/gi,
    " "
  );
}

/** Does this picture text name a person (a person word, an occupation, a pronoun, a cast or GROUP name, a capital name)? */
export function namesAPerson(text: string, names: readonly string[] = [], places: readonly string[] = []): boolean {
  const t = withoutNegatedPhrases(pictureWords(text, places));
  if (PERSON_NOUN.test(t)) return true;
  // An ALL-CAPS name (THE GUARDS, NOAH) or a Capitalised word inside a sentence (Oholiab).
  for (const m of t.matchAll(/\b[A-Z][A-Z'’-]{1,}\b/g)) if (!CAPS_OK.has(m[0])) return true;
  if (/[^.;:!?—–\s"“(][ \t]+[A-Z][a-z'’]{2,}\b/.test(t)) return true;
  const low = ` ${t.toLowerCase()} `;
  return names.some((n) => {
    const x = n.trim().toLowerCase().replace(/^the\s+/, "");
    return x.length > 2 && new RegExp(`(^|[^a-z])${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`).test(low);
  });
}

/** The clauses of a direction that say what IS in the picture (for a motion prompt: no denial in it at all). */
export function positiveClauses(text: string): string {
  return text
    .split(/[.;:!?—–]|,\s/)
    .filter((c) => c.trim() && !/\b(?:no|not|nobody|never|none|without|nothing|nor|neither)\b|n't\b/i.test(c))
    .join(". ");
}

/**
 * Build 44: is this a picture with NOBODY in it? S1E05's re-render animated
 * 16 people-free pictures (the flood, the door, the dove) with the character-
 * performance prompt — they were not written with "no people" — and they
 * came back with a crying woman, a girl, women in the water and a golden
 * figure walking out of the door. A picture is empty only when it has a
 * [[direction]] (never from spoken words), the renderer cast nobody into it,
 * and what its direction says IS there names no one: no person word or
 * occupation ("herders", "leaders", "the multitude"), no pronoun, no body
 * part, no cast or GROUP name, no ALL-CAPS or capitalised name — only the
 * phrase that keeps someone out ("with no sandals", "No Noah in this
 * scene") is set aside. The sign-off and the end card are empty; a lamp-room
 * picture never is.
 */
export function isEmptyPicture(
  text: string,
  o: {
    frame?: boolean;
    castPresent?: boolean;
    names?: readonly string[];
    places?: readonly string[];
    endCard?: boolean;
    signOff?: boolean;
  } = {}
): boolean {
  if (o.frame) return false;
  if (o.endCard || o.signOff) return true;
  if (o.castPresent) return false;
  const dir = directionsOf(text);
  if (!dir.replace(/\b(?:Music|Motion):\s*[^.;\]]*/gi, "").trim()) return false;
  return !namesAPerson(dir, o.names ?? [], o.places ?? []);
}

// What can move in a picture with nobody in it, and how it moves.
const MOVERS: [RegExp, string][] = [
  [
    /\b(?:animals?|beasts?|creatures?|elephants?|camels?|lion(?:s|ess(?:es)?)?|tortoises?|snails?|giraffes?|horses?|donkeys?|sheep|lambs?|goats?|oxen|cows?|cattle|bears?|penguins?|deer|rabbits?|hares?|mice|foxes|wolves|dogs?|cats?|monkeys?|apes?|zebras?|hippos?|rhinos?|ducks?|geese|hens?|chickens?|peacocks?|owls?|frogs?|beetles?|ants?|butterfl(?:y|ies)|bees?|fish(?:es)?|whales?|dolphins?|snakes?|serpents?)\b/i,
    "the animals moving calmly, just as described",
  ],
  [/\b(?:flood(?:waters?)?|waters?|waves?|sea|river|stream|spray|foam)\b/i, "the water rolling and rippling"],
  [/\brain(?:drops?|ing)?\b|\bdownpour\b/i, "the rain falling"],
  [/\b(?:door|gate)\b[^.]*?\b(?:swing\w*|clos(?:es|ing)|shut(?:s|ting)|open(?:s|ing))\b|\b(?:swing\w*|clos(?:es|ing)|shut(?:s|ting))\b[^.]*?\b(?:door|gate)\b/i, "the door swinging slowly"],
  [/\b(?:fire|flames?|embers?|sparks?|torch(?:es)?)\b/i, "the flames flickering"],
  [/\b(?:smoke|mist|fog|steam)\b/i, "the mist drifting"],
  [/\b(?:clouds?|sky|storm)\b/i, "the clouds drifting"],
  [/\b(?:wind|breeze|leaves|grass|branch(?:es)?|trees?|reeds?|olive)\b/i, "leaves and grass stirring in the breeze"],
  [/\b(?:dove|raven|birds?|wings?)\b/i, "the bird's wings beating softly"],
  [/\b(?:light (?:spreads?|breaks?|shimmers?|ripples?|glints?)|sunbeams?|rays? of light|rainbow|stars? (?:twinkle|shimmer))\b/i, "the light shimmering softly"],
];

/**
 * The motion of an EMPTY picture, positive words only, or null when nothing
 * in it moves (it then holds as an eased still). A `Motion: …` clause in the
 * direction says it outright; otherwise the things the direction names that
 * can move (the flood, the rain, the door, a flame, the dove). Never a word
 * about people — naming what must not appear is what made the animator add it.
 */
export function emptyMotionOf(text: string): string | null {
  const dir = directionsOf(text);
  const said = /\bMotion:\s*([^.;\]]{3,200})/i.exec(dir)?.[1]?.trim();
  const keep = positiveClauses(dir.replace(/\bMotion:\s*[^.;\]]*/i, " ").replace(/\bMusic:\s*[A-Za-z][A-Za-z' -]{1,38}?\s*(?:[.;]|$)/g, " "))
    .replace(/^\s*(?:(?:SHOW|KEEP\s+\S+|AHEAD\s+\S+|RECALL\s+\S+)\s*\.\s*)?/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  const moves = said ? [said] : MOVERS.filter(([re]) => re.test(keep)).map(([, m]) => m);
  if (!moves.length) return null;
  return (
    `${keep ? `${keep}. ` : ""}Gentle natural motion: ${moves.slice(0, 3).join(", ")}. ` +
    "One camera move only: a slow, gentle push-in. Keep the exact same art style, lighting and framing; nothing new appears in the picture; no text."
  );
}
// God is never staged as a figure in this series; a direction that names Him
// is a picture an editor has to rule on (S1E03's figure of light was approved
// for its own scene, not for a teaser), so neither the cold open nor the
// thumbnail ever leads with one.
const GOD_STAGED =
  /\b(?:GOD|God|LORD|Lord God|the Lord|ALMIGHTY|Almighty|MOST HIGH|Most High|ANCIENT OF DAYS|Ancient of Days|HOLY SPIRIT|Holy Spirit)\b/;
const LAMP_ROOM = /\bLAMP ROOM\b/i;

/** The [[directions]] of a script line, joined. */
export function directionsOf(text: string): string {
  return (text.match(/\[\[([^\]]*)\]\]/g) ?? []).map((m) => m.slice(2, -2)).join(". ");
}

/**
 * The end card (the closing "lamp close and warm" beat) is painted like a
 * story beat, but it must never be chosen as the episode's hero still: it
 * would open the film, and compose its thumbnail, on a picture of the lamp.
 */
export function isEndCardBeat(plan: OpeningPlan, b: OpeningBeat): boolean {
  return (
    // Last by POSITION: after a scene is deleted the ids keep their gaps.
    plan.beats.length > 0 &&
    plan.beats[plan.beats.length - 1].i === b.i &&
    /end card|final image|like and follow/i.test(b.text || "")
  );
}

/** A series episode in the channel's look: a widescreen film with a cold open. */
export function isSeriesPlan(plan: OpeningPlan): boolean {
  return plan.wide === true && !!plan.hook;
}

// ---- Titles ------------------------------------------------------------------

/**
 * The story part of a clip title: "The Lamp & The Thread — S2E01: The Night
 * JESUS Was BORN" → "The Night JESUS Was BORN". Version notes in trailing
 * parentheses and anything after a "|" are not title material.
 */
export function storyTitleOf(title: string): string {
  const full = title.replace(/\s*\([^)]*\)\s*$/, "").trim();
  const em = full.indexOf(" — ");
  const main = (em > 0 ? full.slice(em + 3) : full)
    .replace(/^S\d+\s*E\d+\s*[:.—–-]\s*/i, "")
    .split("|")[0]
    .trim();
  return main || full;
}

const CONNECTIVE = new Set(["a", "an", "the", "and", "of", "in", "on", "at", "to", "from", "for", "with", "by", "into", "who", "was", "is"]);
const isConnective = (w: string) => CONNECTIVE.has(w.toLowerCase().replace(/[^a-z]/g, ""));
// A writer's emphasis word: the series titles set the name a parent searches
// for in capitals ("NOAH and the ARK", "The Night JESUS Was BORN").
const isCaps = (w: string) => {
  const core = w.replace(/['’]s$/, ""); // "JACOB's LADDER": the name is still a name
  return /[A-Z]{2}/.test(core) && core === core.toUpperCase();
};
const possessive = (name: string) => (/s$/i.test(name) ? `${name}'` : `${name}'s`);

/**
 * The 2–3 thumbnail words of a title, the leading name first (look book,
 * 2026-11-27): "Noah's Ark" stays itself, "NOAH and the ARK" → "NOAH'S ARK",
 * "ADAM, EVE and the SNAKE: The First Promise" → "ADAM & EVE", "The Night
 * JESUS Was BORN" → "JESUS WAS BORN". Upper case, as the channel style sets
 * them. A `thumb_words.txt` in the plan folder (or `# THUMB — WORDS` in the
 * script) overrides this guess.
 */
export function thumbWordsOf(title: string): string {
  // The clause before a subtitle, two all-caps names joined by "&".
  const s = storyTitleOf(title)
    .split(":")[0]
    .trim()
    .replace(/\b([A-Z][A-Z'’]+)\s+and\s+([A-Z][A-Z'’]+)\b/g, (m, a: string, b: string) => (isCaps(a) && isCaps(b) ? `${a} & ${b}` : m));
  const words = s.split(/\s+/).filter(Boolean);
  const count = (ws: string[]) => ws.filter((w) => w !== "&").length;
  const up = (ws: string[]) => ws.join(" ").toUpperCase().replace(/’/g, "'");
  if (count(words) <= 3) return up(words);
  // Several leading names: "ADAM, EVE and the SNAKE" → "ADAM & EVE".
  const names = /^([A-Z][A-Z'’]+(?:\s*,\s*[A-Z][A-Z'’]+)+)(?:\s*,?\s*(?:and|&)\s+([A-Z][A-Z'’]+))?/.exec(s);
  if (names) {
    const list = names[1].split(/\s*,\s*/);
    if (names[2] && isCaps(names[2]) && !/^THE$/.test(names[2])) list.push(names[2]);
    if (list.length <= 3 && list.every(isCaps)) return up([list.slice(0, -1).join(", "), "&", list[list.length - 1]].filter(Boolean));
  }
  // "NAME and the THING…" → "NAME'S THING" when THING is the capitalised run
  // straight after "the" and is not "the X of Y" (JEREMIAH and the FALL of
  // Jerusalem is not Jeremiah's fall).
  const pos = /^([A-Z][A-Z'’]+)\s+and\s+the\s+((?:[A-Z][A-Z'’]+\s*){1,2})(.*)$/.exec(s);
  if (pos && isCaps(pos[1]) && !/^of\b/i.test(pos[3].trim())) {
    const run = pos[2].trim().split(/\s+/);
    if (run.every(isCaps)) return up([possessive(pos[1]), ...run]);
  }
  // First to last capitalised word, when that span is short.
  const first = words.findIndex(isCaps);
  let last = -1;
  words.forEach((w, k) => { if (isCaps(w)) last = k; });
  if (first >= 0 && count(words.slice(first, last + 1)) <= 3) return up(words.slice(first, last + 1));
  // Otherwise the leading run from the first name, cut before a connective —
  // and never ending on a word that only leads into the rest ("DANIEL Sees
  // the…", "SOLOMON Builds GOD's…"): the name alone reads better.
  const from = Math.max(0, first);
  const run: string[] = [];
  let k = from;
  for (; k < words.length; k++) {
    if (count(run) >= 3 || (run.length && isConnective(words[k]))) break;
    run.push(words[k]);
  }
  let cutPossessive = false;
  while (run.length > 1 && /['’]s$/i.test(run[run.length - 1])) {
    run.pop();
    cutPossessive = true;
  }
  if (!cutPossessive && run.length > 1 && !isCaps(run[run.length - 1]) && k < words.length && isConnective(words[k])) run.pop();
  return up(run.length ? run : words.slice(0, 3));
}

// ---- Fonts and type ------------------------------------------------------------

/**
 * The channel face, Anton (OFL; public/fonts/Anton-Regular.ttf with its
 * licence beside it). drawtext option values end at ':', so a Windows drive
 * path would break the filter — there the face is copied into the job folder
 * and named bare (every ffmpeg call here runs inside that folder).
 */
export function channelFont(planDir: string, appRoot: string = process.cwd()): string | null {
  const src = path.join(appRoot, "public", "fonts", "Anton-Regular.ttf");
  if (!fs.existsSync(src)) return null;
  if (!src.includes(":")) return src;
  const local = path.join(planDir, "Anton-Regular.ttf");
  try {
    if (!fs.existsSync(local)) fs.copyFileSync(src, local);
  } catch {
    return null;
  }
  return "Anton-Regular.ttf";
}

/** Rendered width of a one-line text file at 200 px, measured by ffmpeg itself. */
export async function textWidthAt200(run: Runner, planDir: string, textfile: string, font: string): Promise<number | null> {
  const r = await run(
    "ffmpeg",
    ["-v", "info", "-f", "lavfi", "-i", "color=black:s=9000x400:r=1",
     "-vf", `drawtext=fontfile=${font}:textfile=${textfile}:fontsize=200:fontcolor=white:x=20:y=60,bbox`,
     "-frames:v", "1", "-f", "null", "-"],
    planDir
  );
  const m = /x1:(\d+) x2:(\d+)/.exec(r.err);
  return m ? Number(m[2]) - Number(m[1]) + 1 : null;
}

/** The largest size ≤ max at which the text fits `maxW` pixels (null: unmeasurable). */
export async function fitTextSize(run: Runner, planDir: string, textfile: string, font: string, max: number, maxW: number): Promise<number | null> {
  const w = await textWidthAt200(run, planDir, textfile, font);
  return w ? Math.min(max, Math.floor((maxW * 200) / w)) : null;
}

/**
 * Channel-style lettering as a filtergraph fragment: a soft dark shadow (the
 * text drawn white on black, blurred, used as the alpha of a black layer at
 * 55%), then the solid red letters with a thick white outline. `fromFrame`
 * fades the title in there (it is invisible before); `still` draws it at once.
 */
export function titleGraph(o: {
  inLabel: string;
  outLabel: string;
  W: number;
  H: number;
  frames: number;
  fromFrame?: number;
  still?: boolean;
  font: string;
  textfile: string;
  size: number;
  y: string;
  /** Lettering and outline colours (ffmpeg colour syntax); the channel red on white when omitted. */
  color?: string;
  outline?: string;
}): string {
  const D = (Math.max(1, o.frames) / 30).toFixed(3);
  const TS = ((o.fromFrame ?? 0) / 30).toFixed(3);
  const alpha = o.still ? "" : `:alpha='if(lt(t,${TS}),0,min(1,(t-${TS})/0.2))'`;
  const border = Math.max(4, Math.round(o.size * 0.07)); // 9 px at the thumbnail's 128
  const off = Math.max(3, Math.round(o.size * 0.05));
  const blur = Math.max(2, Math.round(o.size * 0.045));
  const dt = (color: string, dx: number, outline = "white") =>
    `drawtext=fontfile=${o.font}:textfile=${o.textfile}:fontsize=${o.size}:fontcolor=${color}:borderw=${border}:bordercolor=${outline}` +
    `:x=(w-text_w)/2+${dx}:y=${o.y}+${dx}${alpha}`;
  const k = o.outLabel;
  return (
    `color=c=black:s=${o.W}x${o.H}:r=30:d=${D},format=rgba[${k}ink];` +
    `color=c=black:s=${o.W}x${o.H}:r=30:d=${D},${dt("white", off)},boxblur=${blur}:2,format=gray[${k}mask];` +
    `[${k}ink][${k}mask]alphamerge,colorchannelmixer=aa=0.55[${k}sh];` +
    `[${o.inLabel}][${k}sh]overlay=format=auto[${k}pre];` +
    `[${k}pre]${dt(o.color ?? CHANNEL_RED, 0, o.outline ?? "white")}[${o.outLabel}]`
  );
}

/**
 * The opening title: the story part of the clip title in capitals, written to
 * open_title.txt in the plan folder, one line as large as fits (190 px at
 * 1080p — the thumbnail's 128 at 720p, scaled). A long subtitle would shrink
 * the whole line, so then only the clause before it is shown. Null when the
 * text cannot be measured.
 */
export async function openTitle(
  run: Runner,
  planDir: string,
  clipTitle: string,
  font: string,
  W: number,
  H: number
): Promise<{ text: string; textfile: string; size: number } | null> {
  const textfile = "open_title.txt";
  let text = storyTitleOf(clipTitle).toUpperCase();
  const maxSize = Math.round(H * 0.176);
  const maxW = Math.round(W * 0.86);
  fs.writeFileSync(path.join(planDir, textfile), text, "utf8");
  let size = await fitTextSize(run, planDir, textfile, font, maxSize, maxW);
  if (size !== null && size < maxSize * 0.6 && text.includes(":")) {
    text = text.split(":")[0].trim();
    fs.writeFileSync(path.join(planDir, textfile), text, "utf8");
    size = await fitTextSize(run, planDir, textfile, font, maxSize, maxW);
  }
  return size ? { text, textfile, size } : null;
}

// ---- The hero, the cold open --------------------------------------------------

/**
 * The scene the script names as its hook (writers' brief §14.2: `# NOTE —
 * HOOK: line NN — …`, NN a line number of the script file): the plan beat
 * whose text carries that line's direction (or, with none, its words). Null
 * when the note is missing or the line cannot be found among the beats.
 */
export function hookBeatOf(script: string, beats: { i: number; text: string }[]): number | null {
  const m = /^#\s*NOTE\s*[—–-]+\s*HOOK:\s*line\s*(\d+)/im.exec(script);
  if (!m) return null;
  const line = script.split(/\r?\n/)[Number(m[1]) - 1] ?? "";
  const body = line.replace(/^(?:NARRATOR|[A-Z][A-Z' -]*)(?:\([a-z]+\))?:\s*/, "").trim();
  const dir = /\[\[[^\]]*\]\]/.exec(body)?.[0];
  const key = dir ?? body.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  if (!key) return null;
  return beats.find((b) => b.text.includes(key))?.i ?? null;
}

/** The painted still of a scene: its own file, or the still an animated scene was made from. */
export function stillOf(planDir: string, b: OpeningBeat): string | null {
  if (/\.(png|jpe?g)$/i.test(b.file)) return fs.existsSync(path.join(planDir, b.file)) ? b.file : null;
  const s = `beat${b.i}.png`;
  return /\.mp4$/i.test(b.file) && fs.existsSync(path.join(planDir, s)) ? s : null;
}

// Build 44: the thumbnail and the cold open never lead with a picture that
// has black bars painted into it (S1E05's re-render: the thumbnail's hero
// had 88 px bands). The check lives in letterbox.ts (ffmpeg); render.ts and
// preroll.mjs install it here, so this file keeps node: imports only.
let barred: (abs: string, at?: number) => boolean = () => false;
export function setLetterboxCheck(fn: (abs: string, at?: number) => boolean): void {
  barred = fn;
}
/** How many of the best-ranked heroes are looked at for bars (each look is an ffmpeg decode). */
const HERO_BAR_CHECKS = 16;

/** The owner's choice of hero (`preroll.mjs --hero N` writes hero.txt), if any. */
export function heroPick(planDir: string): number | null {
  try {
    const n = Number(fs.readFileSync(path.join(planDir, "hero.txt"), "utf8").trim());
    return Number.isInteger(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * Hero stills, best first: story beats only (the fireside looks the same in
 * every episode), never the end card, nearest the ~70% tear-beat zone; ties
 * keep story order. A series film also maps an animated scene to the painted
 * still it moves from (S2E01 had no "stills" at all and fell back to a frame
 * grab of the lamp room), skips pictures from OTHER episodes (RECALL/AHEAD),
 * pictures that name God, and — while anyone else is on offer — empty
 * pictures; and the owner's hero.txt pick leads.
 */
export function heroRanking(planDir: string, plan: OpeningPlan, series: boolean): { b: OpeningBeat; still: string }[] {
  const target = Math.round((plan.beats.length - 1) * 0.7);
  let cands = plan.beats
    .filter((b) => b.frame !== true && !isEndCardBeat(plan, b))
    .map((b) => ({
      b,
      still: series ? stillOf(planDir, b) : /\.(png|jpe?g)$/i.test(b.file) && fs.existsSync(path.join(planDir, b.file)) ? b.file : null,
    }))
    .filter((x): x is { b: OpeningBeat; still: string } => !!x.still);
  if (series) {
    const ok = cands.filter((x) => {
      const dir = directionsOf(x.b.text);
      return !(x.b.cue && (x.b.cue.kind === "recall" || x.b.cue.kind === "ahead")) && !GOD_STAGED.test(dir) && !LAMP_ROOM.test(dir);
    });
    const people = ok.filter((x) => !EMPTY_PICTURE.test(directionsOf(x.b.text)));
    cands = people.length ? people : ok.length ? ok : cands;
  }
  const ranked = cands
    .map((x, order) => ({ x, order }))
    .sort((p, q) => Math.abs(p.x.b.i - target) - Math.abs(q.x.b.i - target) || p.order - q.order)
    .map((p) => p.x);
  const pick = series ? heroPick(planDir) : null;
  const at = pick === null ? -1 : ranked.findIndex((x) => x.b.i === pick);
  if (at > 0) ranked.unshift(ranked.splice(at, 1)[0]);
  // A letterboxed still goes to the back — the owner's pick included — so it
  // is chosen only when nothing among the best-ranked is clean.
  const looked = ranked.slice(0, HERO_BAR_CHECKS);
  const bad = new Set(looked.filter((x) => barred(path.join(planDir, x.still))));
  if (bad.size) return [...ranked.filter((x) => !bad.has(x)), ...ranked.filter((x) => bad.has(x))];
  return ranked;
}

/**
 * Scenes a cold open may show: moving story shots only. Never the lamp room,
 * a talking clip (no voice plays under the teaser), a sung beat, a picture
 * from another episode (RECALL/AHEAD), a picture that names God, or — while
 * anything else exists — a picture directed with nobody in it.
 */
function coldOpenCandidates(planDir: string, plan: OpeningPlan, allowEmpty: boolean): OpeningBeat[] {
  return plan.beats.filter((b) => {
    if (b.kind !== "anim" || !/\.mp4$/i.test(b.file) || !fs.existsSync(path.join(planDir, b.file))) return false;
    if (b.frame === true || b.lip || b.song || isEndCardBeat(plan, b)) return false;
    if (b.cue && (b.cue.kind === "recall" || b.cue.kind === "ahead")) return false;
    const dir = directionsOf(b.text);
    if (GOD_STAGED.test(dir) || LAMP_ROOM.test(dir)) return false;
    return allowEmpty || !EMPTY_PICTURE.test(dir);
  });
}

const placeOf = (b: OpeningBeat): string =>
  (/^\s*(?:(?:SHOW|KEEP\s+\S+)\s*:\s*)?([A-Z][A-Z' -]{2,40}):/.exec(directionsOf(b.text))?.[1] ?? "").trim();
const SPECTACLE = /\b(light|glow\w*|glory|shining|blaz\w*|fire|flames?|stars?|sky|angels?|wings?|crowd|host|sea|waves?|storm|flood|rainbow|mountain)\b/gi;

/** How striking a moving shot is likely to be: the premium moves first, then spectacle and wide shots. */
function strikingScore(b: OpeningBeat): number {
  const dir = directionsOf(b.text);
  let s = 0;
  if (b.motion === "dolly" || (!b.motion && DOLLY_RE.test(b.text))) s += 6;
  if (b.motion === "bloom" || (!b.motion && BLOOM_RE.test(b.text))) s += 5;
  s += Math.min(3, (dir.match(SPECTACLE) ?? []).length);
  if (/:\s*wide\b/i.test(dir)) s += 2;
  if (/:\s*detail\b/i.test(dir)) s -= 1;
  return s;
}

/**
 * The cold open's shots, in playing order: up to two striking moving shots in
 * story order, then the hero (the thumbnail's hero when it moves, else the
 * moving story shot nearest it), whose last seconds carry the title. Shots sit
 * at least four scenes apart and, while possible, in different places, so the
 * teaser shows the film's range instead of three angles of one room. Null
 * when the film has fewer than two moving story shots (a 2D still film).
 */
export function pickColdOpenShots(planDir: string, plan: OpeningPlan, heroI: number | null): { i: number; file: string }[] | null {
  // A shot with painted bars (the still it moves from, or its clip) is
  // refused and the pick made again without it (build 44).
  const refused = new Set<number>();
  const byI = new Map(plan.beats.map((b) => [b.i, b]));
  for (let round = 0; round < 6; round++) {
    const shots = pickColdOpenShotsOnce(planDir, plan, heroI, refused);
    if (!shots) return null;
    const bad = shots.filter((s) => shotBarred(planDir, s, byI.get(s.i)));
    if (!bad.length) return shots;
    for (const s of bad) refused.add(s.i);
  }
  return null;
}

/**
 * Does this moving shot carry painted bars? Its still decides; its clip is
 * judged by its middle frame (letterbox.ts), and never for a bloom shot — a
 * scene that paints itself in out of the dark is not a letterbox.
 */
function shotBarred(planDir: string, s: { i: number; file: string }, b?: OpeningBeat): boolean {
  const still = path.join(planDir, `beat${s.i}.png`);
  if (fs.existsSync(still) && barred(still)) return true;
  return b?.motion !== "bloom" && barred(path.join(planDir, s.file));
}

function pickColdOpenShotsOnce(planDir: string, plan: OpeningPlan, heroI: number | null, refused: Set<number>): { i: number; file: string }[] | null {
  let cands = coldOpenCandidates(planDir, plan, false).filter((b) => !refused.has(b.i));
  if (cands.length < 2) cands = coldOpenCandidates(planDir, plan, true).filter((b) => !refused.has(b.i));
  if (cands.length < 2) return null;
  const target = heroI ?? Math.round((plan.beats.length - 1) * 0.7);
  const hero = cands.reduce((a, b) => (Math.abs(b.i - target) < Math.abs(a.i - target) ? b : a));
  const picks = [hero];
  const rest = cands
    .filter((b) => b !== hero)
    .map((b, order) => ({ b, s: strikingScore(b), order }))
    .sort((x, y) => y.s - x.s || x.order - y.order)
    .map((x) => x.b);
  for (const samePlaceOk of [false, true]) {
    for (const b of rest) {
      if (picks.length >= 3) break;
      if (picks.includes(b) || picks.some((p) => Math.abs(p.i - b.i) < 4)) continue;
      if (!samePlaceOk && placeOf(b) && picks.some((p) => placeOf(p) === placeOf(b))) continue;
      picks.push(b);
    }
  }
  if (picks.length < 2) return null;
  return [...picks.slice(1).sort((a, b) => a.i - b.i), hero].map((b) => ({ i: b.i, file: b.file }));
}

/**
 * Cut the cold open: each shot 2–4 s from the middle of its clip (the first
 * frame of an animated clip is its still; the motion lives inside), short
 * cross-fades, the scene's own grade, the story title faded in over the last
 * 1.8 s of the hero shot, a quick fade to the story. No voice: the score plays
 * under it (spliceFilm mixes the score from t=0). 6–10 s in all; a re-cut
 * (`totalFrames`) keeps the length the film's timeline was built on, since the
 * voice is delayed by exactly the cold open's length. Encoded with the scene
 * segments' parameters so the stream-copy concat accepts it. Null when the
 * film has too few moving shots or the encode fails.
 */
export async function buildColdOpen(
  planDir: string,
  plan: OpeningPlan,
  o: {
    title: string;
    font: string;
    run: Runner;
    probe: (abs: string) => Promise<number | null>;
    W: number;
    H: number;
    heroI?: number | null;
    shots?: { i: number; file: string }[];
    totalFrames?: number;
    out?: string;
  }
): Promise<{ hook: string; hookDur: number; coldOpen: ColdOpen } | null> {
  const shots = o.shots ?? pickColdOpenShots(planDir, plan, o.heroI ?? null);
  if (!shots || shots.length < 2 || shots.length > 3) return null;
  // The title is laid over the last shot: never over painted bars.
  const heroShot = shots[shots.length - 1];
  if (shotBarred(planDir, heroShot, plan.beats.find((b) => b.i === heroShot.i))) return null;
  const n = shots.length;
  const lens: number[] = [];
  for (const s of shots) {
    const d = await o.probe(path.join(planDir, s.file));
    if (!d) return null;
    lens.push(d);
  }
  // Frames each shot can give (a little margin off the clip's tail), 2–4 s.
  const room = lens.map((d) => Math.min(120, Math.floor((d - 0.25) * 30)));
  if (room.some((r) => r < 60)) return null;
  const want = n === 3 ? [84, 84, 108] : [102, 114];
  const frames = want.map((w, k) => Math.min(w, room[k]));
  const total = () => frames.reduce((a, b) => a + b, 0) - XFADE * (n - 1);
  if (o.totalFrames) {
    let diff = o.totalFrames - total();
    for (let k = n - 1; k >= 0 && diff !== 0; k--) {
      const step = diff > 0 ? Math.min(diff, room[k] - frames[k]) : Math.max(diff, 60 - frames[k]);
      frames[k] += step;
      diff -= step;
    }
    if (diff !== 0) return null;
  }
  const T = total();
  if (T < 180 || T > 300 || frames[n - 1] < TITLE_FRAMES + XFADE + 15) return null;
  const from = frames.map((f, k) => {
    const len = f / 30;
    return Math.max(0, Math.min(lens[k] - len - 0.15, Math.max(0.3, (lens[k] - len) / 2)));
  });

  const title = await openTitle(o.run, planDir, o.title, o.font, o.W, o.H);
  if (!title) return null;
  const { text, size } = title;

  const { W, H } = o;
  const byI = new Map(plan.beats.map((b) => [b.i, b]));
  const parts: string[] = [];
  shots.forEach((s, k) => {
    const g = byI.get(s.i)?.fx?.grade;
    const grade = g && GRADE_FILTERS[g] ? `${GRADE_FILTERS[g]},` : "";
    parts.push(
      `[${k}:v]setpts=PTS-STARTPTS,fps=30,scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},${grade}` +
        `setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${frames[k]},setpts=PTS-STARTPTS[s${k}]`
    );
  });
  let cur = "s0";
  let at = frames[0];
  for (let k = 1; k < n; k++) {
    parts.push(`[${cur}][s${k}]xfade=transition=fade:duration=${(XFADE / 30).toFixed(4)}:offset=${((at - XFADE) / 30).toFixed(4)}[x${k}]`);
    cur = `x${k}`;
    at += frames[k] - XFADE;
  }
  parts.push(
    titleGraph({
      inLabel: cur, outLabel: "tt", W, H, frames: T, fromFrame: T - TITLE_FRAMES,
      font: o.font, textfile: "open_title.txt", size, y: OPEN_TITLE_Y,
    })
  );
  parts.push(`[tt]fade=t=in:d=0.2,fade=t=out:st=${((T - 8) / 30).toFixed(3)}:d=${(8 / 30).toFixed(3)},setsar=1,format=yuv420p[v]`);
  const out = o.out ?? "hook.mp4";
  const res = await o.run(
    "ffmpeg",
    ["-y",
     ...shots.flatMap((s, k) => ["-ss", from[k].toFixed(3), "-t", (frames[k] / 30 + 0.5).toFixed(3), "-i", s.file]),
     "-filter_complex", parts.join(";"),
     "-map", "[v]", "-frames:v", String(T),
     "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30", "-an", out],
    planDir
  );
  if (res.code !== 0 || !fs.existsSync(path.join(planDir, out))) return null;
  return {
    hook: out,
    hookDur: T / 30,
    coldOpen: {
      shots: shots.map((s, k) => ({ i: s.i, file: s.file, from: Number(from[k].toFixed(3)), frames: frames[k] })),
      xfade: XFADE,
      titleFrames: TITLE_FRAMES,
      title: text,
      size,
    },
  };
}

/**
 * ffmpeg arguments for the still cold open (films with no moving story shots:
 * the 2D storybook films): a supersampled slow push-in on the hero still —
 * the renderer's recipe since build 20 — and, when `title` is given, the
 * story title faded in over its last 1.8 s instead of a separate title card.
 */
export function stillHookArgs(o: {
  still: string;
  frames: number;
  W: number;
  H: number;
  out: string;
  title?: { font: string; textfile: string; size: number };
}): string[] {
  const S = { w: Math.round(o.W * 1.5), h: Math.round(o.H * 1.5) };
  const d = o.frames / 30;
  const base =
    `[0:v]scale=${S.w}:${S.h}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S.w}:${S.h},` +
    `zoompan=z='min(1.14,1+0.0016*on)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${S.w}x${S.h}:fps=30,` +
    `scale=${o.W}:${o.H}:flags=lanczos`;
  const fades = `fade=t=in:d=0.25,fade=t=out:st=${(d - 0.25).toFixed(2)}:d=0.25,setsar=1`;
  const graph = o.title
    ? `${base},setsar=1[hb];` +
      titleGraph({
        inLabel: "hb", outLabel: "ht", W: o.W, H: o.H, frames: o.frames, fromFrame: o.frames - TITLE_FRAMES,
        font: o.title.font, textfile: o.title.textfile, size: o.title.size, y: OPEN_TITLE_Y,
      }) +
      `;[ht]${fades},format=yuv420p[v]`
    : `${base},${fades}[v]`;
  return [
    // -framerate 30 is load-bearing: at the 25fps image default a 5s hook
    // encoded as 4.17s and the whole film's picture led its voice.
    "-y", "-loop", "1", "-framerate", "30", "-t", (d + 0.2).toFixed(2), "-i", o.still,
    "-filter_complex", graph, "-map", "[v]", "-frames:v", String(o.frames),
    "-c:v", "libx264", "-preset", "superfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", "30", "-an", o.out,
  ];
}

// ---- The thumbnail --------------------------------------------------------------

/** How far the picture moves down under the dark band: the letters sit across the band and just into the picture. */
const THUMB_BAND = 96;

/**
 * ffmpeg arguments for the channel thumbnail (look book, 2026-11-27): the
 * hero still at 1280x720 with a little more colour, moved down 96 px under a
 * blurred, darkened copy of itself so the words sit above every head; ONE line
 * of Anton across the top, red with a white outline and a soft shadow; the
 * bottom-right corner left clear for YouTube's duration stamp.
 *
 * Build 45 (thumbnail maker): `color`/`outline` change the lettering, and
 * `band: "bottom"` mirrors the layout — the picture moves UP 96 px and the
 * line sits across the blurred band at the foot (the caller keeps the line
 * narrow enough to stay clear of the duration stamp). Omitted, the output is
 * exactly the channel thumbnail above.
 */
export function channelThumbArgs(o: {
  still: string;
  out: string;
  font: string;
  textfile: string;
  size: number;
  color?: string;
  outline?: string;
  band?: "top" | "bottom";
}): string[] {
  const bottom = o.band === "bottom";
  const graph =
    `[0:v]scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720,eq=saturation=1.12:contrast=1.04,setsar=1,split[tp][tq];` +
    `[tq]boxblur=20:2,eq=brightness=-0.24:saturation=0.9[tb];` +
    `[tb][tp]overlay=0:${bottom ? -THUMB_BAND : THUMB_BAND}[tpic];` +
    titleGraph({ inLabel: "tpic", outLabel: "v", W: 1280, H: 720, frames: 1, still: true, font: o.font, textfile: o.textfile, size: o.size, y: bottom ? "h-text_h-10" : "10", color: o.color, outline: o.outline });
  return ["-y", "-i", o.still, "-filter_complex", graph, "-map", "[v]", "-frames:v", "1", "-q:v", "2", o.out];
}

/** The thumbnail line's size: 128 px, smaller only when the words would not fit one line. */
export async function thumbTextSize(run: Runner, planDir: string, textfile: string, font: string): Promise<number> {
  return (await fitTextSize(run, planDir, textfile, font, 128, 1280 - 2 * 44)) ?? 110;
}

// ---- Long holds --------------------------------------------------------------------

/**
 * Where a long scene cuts to its second framing: about its midpoint, moved to
 * the nearest real pause in the voice (the gap between two words, bigger gaps
 * preferred) so the cut lands on a breath, never mid-word. Seconds into the
 * scene, on the 30 fps frame grid; at least 3 s from either end.
 */
export function secondFramingAt(b: { start: number; dur: number }, words: { s: number; e: number }[]): number {
  const lo = b.start + Math.max(3, b.dur * 0.3);
  const hi = b.start + Math.min(b.dur - 3, b.dur * 0.7);
  const mid = b.start + b.dur / 2;
  let best: { t: number; score: number } | null = null;
  for (let k = 0; k + 1 < words.length; k++) {
    const g0 = words[k].e;
    const g1 = words[k + 1].s;
    if (g1 - g0 < 0.08 || g1 < lo || g0 > hi) continue;
    const t = Math.min(hi, Math.max(lo, (g0 + g1) / 2));
    const score = g1 - g0 - 0.12 * Math.abs(t - mid);
    if (!best || score > best.score) best = { t, score };
  }
  return Math.round(((best ? best.t : mid) - b.start) * 30) / 30;
}

/**
 * The first five minutes never hold one picture long (S2E01 held a lip clip
 * 15.6 s and the baby's close-up 18.8 s; S1E14 held story stills over 11 s): every
 * story scene that starts before `until` and runs longer than `minDur` gets a
 * second framing of the SAME clip or still at about its midpoint — nothing
 * regenerated, timing, voice and captions untouched. The lamp room, a frozen
 * frame and an editor's own Ken Burns path keep their single framing. Sets
 * `reframe` on the beats; returns the scenes it marked.
 */
export function markSecondFramings(
  beats: OpeningBeat[],
  words: { s: number; e: number }[],
  until = 300,
  minDur = 8
): OpeningBeat[] {
  const marked: OpeningBeat[] = [];
  for (const b of beats) {
    if (b.frame === true || b.start >= until || b.dur <= minDur || b.fx?.freeze || b.fx?.kb) continue;
    if (!/^(anim|image|arch|broll|speak)$/.test(b.kind)) continue;
    b.reframe = secondFramingAt(b, words);
    marked.push(b);
  }
  return marked;
}

/**
 * The second framing as a filtergraph fragment for a scene's chain (insert it
 * between two comma-joined filters; it ends with a comma): the scene splits at
 * its reframe frame, the first part plays as framed, the rest is punched in
 * 1.16x and pans slowly across (alternating direction scene to scene), aimed a
 * little above centre where faces sit. Empty when the scene has no second
 * framing or it would leave either part under 1.5 s.
 */
export function reframeFilter(b: { i: number; reframe?: number }, frames: number, W: number, H: number): string {
  if (typeof b.reframe !== "number" || !(b.reframe > 0)) return "";
  const F = Math.round(b.reframe * 30);
  if (F < 45 || F > frames - 45) return "";
  const cw = 2 * Math.round(W / 1.16 / 2);
  const ch = 2 * Math.round(H / 1.16 / 2);
  const rest = frames - F;
  const p = `min(1,n/${rest})`;
  const x = b.i % 2 === 0 ? `(iw-ow)*(0.2+0.6*${p})` : `(iw-ow)*(0.8-0.6*${p})`;
  const k = `rf${b.i}`;
  return (
    `split=2[${k}a][${k}b];` +
    `[${k}a]trim=end_frame=${F},setpts=PTS-STARTPTS,setsar=1[${k}1];` +
    `[${k}b]trim=start_frame=${F},setpts=PTS-STARTPTS,crop=${cw}:${ch}:x='${x}':y='(ih-oh)*0.4',scale=${W}:${H}:flags=lanczos,setsar=1[${k}2];` +
    `[${k}1][${k}2]concat=n=2:v=1:a=0,`
  );
}

// ---- Clips shorter than their scene -------------------------------------------------

/**
 * A clip is NEVER looped: a loop replays the shot's start mid-scene (the
 * animator's limit is 15 s; narration runs longer). One shorter than its
 * scene is slowed to fit with blended in-between frames, at most 1.45x, and
 * beyond that its last frame holds — the master pass's rule since build 30,
 * now the renderer's too. Returns the timing filters (they replace the plain
 * `fps=30,`) and the hold that pads the tail.
 */
export function fitClipTiming(clipFrames: number, rate: number, dur: number): { k: number; timing: string; hold: number } {
  const clipDur = clipFrames / rate;
  const k = clipDur < dur - 0.04 ? Math.min(1.45, dur / clipDur) : 1;
  const timing =
    k > 1.001
      ? `setpts=PTS*${k.toFixed(5)},framerate=fps=30:interp_start=0:interp_end=255:scene=100,setpts=N/30/TB,`
      : "fps=30,";
  return { k, timing, hold: Math.max(2, dur - clipDur * k + 2) };
}
