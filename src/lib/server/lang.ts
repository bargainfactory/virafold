/**
 * The per-language table of the script-film renderer.
 *
 * A script film is written in ONE language (`clips.lang`): its spoken words
 * are in that language, while speaker tags, `[[directions]]` and `[cues]`
 * stay in English (docs: scripts/season1-fr, scripts/season2-fr). Everything
 * the renderer has to know about the spoken language lives here, once:
 *
 *   - the speech-to-text language code,
 *   - how a word is folded for comparison (captions: the script's own words
 *     on the heard timings) and how a line is cut into caption words,
 *   - the call-and-response phrases that hold 2.5 s for the child's answer,
 *   - the story-structure phrases (heaven, the golden thread, the climax,
 *     the lesson, the sign-off, the memory verse),
 *   - the mood / foley / ambience / camera keyword lists,
 *   - the end card, the series brand, chapter labels and description words,
 *   - the default narrator voice.
 *
 * ENGLISH IS THE REFERENCE: every English entry is the exact expression the
 * renderer used before this table existed (moved here, not rewritten), so an
 * English film renders byte for byte as before. A non-English entry is the
 * English list OR the language's own list — a French script still directs
 * its pictures in English, and its English directions must keep working.
 *
 * No imports: this module is loaded by the Next build and, as plain
 * type-stripped TypeScript, by the node tests and tools.
 */

export type LangCode = "en" | "fr" | "es";

/** Anything with a `test` — a RegExp, or several of them. */
export interface Matcher {
  test(text: string): boolean;
}

export type FoleyKind = "thunder" | "splash" | "coins" | "knock" | "whoosh" | "sparkle";

export interface LangSpec {
  code: LangCode;
  /** The language's own name in English (prompts: "write in French"). */
  name: string;
  /** Language sent to speech-to-text; null = send none (the provider's default, as English always has). */
  stt: string | null;
  /** A word folded for comparison only (never shown). */
  norm(word: string): string;
  /** A line's spoken text cut into caption words. */
  captionTokens(spoken: string): string[];
  /** ALL-CAPS emphasis words title-cased before synthesis (engines spell short caps tokens out). */
  deAcronym(text: string): string;
  /** The English respelling lexicon of tts.ts applies (English names said the English way). */
  englishPronunciations: boolean;
  /** The last word of a line, folded, for the rhyme test that marks a sung run. */
  lastWord(text: string): string;
  /** A line that ends on an exclamation or a question (the 0.7 s comic beat, the crash zoom). */
  exclaimEnd: RegExp;
  /** The hook line as written after `# REPEATABLE —`, ready to be whispered. */
  hookLine(raw: string): string;
  /** Call-and-response phrases: the line holds 2.5 s for the child's answer. */
  pause: Matcher;
  story: {
    heaven: Matcher;
    thread: Matcher;
    /** The look-back half of the thread ("watch the lamp"): played a little softer. */
    threadLamp: Matcher;
    climax: Matcher;
    lesson: Matcher;
    signOff: Matcher;
    endCard: Matcher;
    verse: Matcher;
  };
  mood: {
    storm: Matcher;
    tension: Matcher;
    sorrow: Matcher;
    joy: Matcher;
    majesty: Matcher;
    wonder: Matcher;
    night: Matcher;
    travel: Matcher;
  };
  foley: { kind: FoleyKind; re: Matcher }[];
  ambience: { sea: Matcher; stormy: Matcher; rain: Matcher };
  camera: {
    impact: Matcher;
    reaction: Matcher;
    reveal: Matcher;
    godSees: Matcher;
    triumph: Matcher;
    vulnerable: Matcher;
    creep: Matcher;
    pov: Matcher;
  };
  cards: {
    /** The end card's large line. */
    end: string;
    /** What the English series name "The Lamp & The Thread" becomes on cards and thumbnails. */
    seriesBrand: string;
  };
  chapters: {
    header: string;
    opening: string;
    lamplight: string;
    story: string;
    song: string;
    verse: string;
    goodnight: string;
  };
  notes: {
    /** Label of the scripture line in the study notes. */
    scripture: string;
    /** Appended to the study-note and foley prompts; "" for English. */
    writeIn: string;
    stock: (providers: string) => string;
    presenter: string;
    motion: string;
  };
  /** The narrator when the film names none: an ElevenLabs voice and its settings. null = the account's own chain. */
  narrator: { voice: string; settings?: Record<string, number> } | null;
  /** Lip-sync and speaking close-ups are made for this language. */
  lipSync: boolean;
}

// ---------------------------------------------------------------- English
// Every expression below is the renderer's original, moved here unchanged.

const EN: LangSpec = {
  code: "en",
  name: "English",
  stt: null,
  norm: (w) =>
    w
      .toLowerCase()
      .replace(/[’‘]/g, "'")
      .replace(/[^a-z0-9']/g, "")
      .replace(/'/g, ""),
  captionTokens: (spoken) => spoken.split(/\s+/).filter(Boolean),
  deAcronym: (s) =>
    s.replace(/\b([A-Z])([A-Z]+(?:'[A-Z]+)?)\b/g, (_, a: string, rest: string) => a + rest.toLowerCase()),
  englishPronunciations: true,
  lastWord: (t) => {
    const w = t.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").toLowerCase().match(/[a-z']+/g);
    return w ? w[w.length - 1].replace(/'/g, "") : "";
  },
  exclaimEnd: /[!?]["']?$/,
  hookLine: (raw) => raw.trim().replace(/^"|"$/g, "").trim(),
  pause: /say it (out loud|with me)|i'?ll wait|we'?ll wait|shout it|got it\?|do you have (it|them) in your mind/i,
  story: {
    heaven: /\b(angels?|heavenly host|glory to god|glory of the lord|heavens? (was |were )?opened|hosanna)\b/i,
    thread:
      /watch the lamp|came true|promise kept|kept his (word|promise)|just as (the angel|he|it) had (told|said)|no word from god will ever fail/i,
    threadLamp: /watch the lamp/i,
    climax:
      /the light came down|the word became flesh|it is finished|he is not here|he has risen|lazarus,? come out|this is my beloved son|\bpeace\.?,? be still\b|let there be light|your faith has made you|today,? salvation|and he answered me|it is very good|rise,? and go your way|the battle is the lord'?s|god himself will provide|the lord has made room|i am with you wherever you go/i,
    lesson: /\bso,? little ones\b|the lesson|remember (this|that|it)|carry (this |it )?to bed|say (them|it) with me/i,
    signOff: /follow (for|the next)/i,
    endCard: /end card|final image|like and follow/i,
    verse: /lamp down low/i,
  },
  mood: {
    storm: /\b(storm|thunder|tempest|gale|howl(ing|ed)?|waves? (rose|broke|towered)|wall of (black )?water|sky collapsed)\b/i,
    tension:
      /\b(storm|wind|waves?|thunder|afraid|fear|lions?|giant|robbers?|danger|pit|prison|flood|trouble|enem|sink|dark)\b/i,
    sorrow:
      /\b(wept|weeping|cried|tears|sad(ness)?|sorrow|alone|lonely|missed|mourn|grie(f|ved)|heart (sank|broke)|half alive)\b/i,
    joy:
      /\b(rejoice|celebrat|party|laugh|found|healed|home|rainbow|feast|joy|glad|danced|sang|sing|thank|hooray|welcome)\b/i,
    majesty:
      /\b(glory|praise|holy|worship|altar|decree|throne|king of|heavens? declare|salvation belongs)\b/i,
    wonder:
      /\b(let there be|creat|heavens?|miracle|spoke|light broke|amazed|wonder|obey|stars? (came|declare)|very good)\b/i,
    night: /\b(night|sleep|asleep|lamp down|bed(time)?|quiet|still|hush|moonlit|evening)\b/i,
    travel:
      /\b(road|journey|set out|sailed|traveled|walked (all|for|down)|miles|path wound|caravan|marched)\b/i,
  },
  foley: [
    { kind: "thunder", re: /\b(thunder|lightning|crack(ed)? across the sky)\b/i },
    { kind: "splash", re: /\b(splash(ed)?|overboard|into the (sea|waves|water)|plunged)\b/i },
    { kind: "coins", re: /\b(coins?|denari(us|i)|silver pieces|pieces of silver|gold pieces|clink(ed)?)\b/i },
    { kind: "knock", re: /\b(knock(ed)?|pounded on|hammer-blow|hammered|thudded)\b/i },
    { kind: "whoosh", re: /\b(sling (sang|whirled)|whirled|whoosh(ed)?|swooped|rushed past)\b/i },
    { kind: "sparkle", re: /\b(let there be light|light broke|shone|glowed to life|healed|rainbow|miracle)\b/i },
  ],
  ambience: {
    sea: /\b(sea|waves?|boat|shore|harbor|sail|deep dark sea|fish)\b/i,
    stormy: /\b(storm|thunder|tempest|howl|gale)\b/i,
    rain: /\b(rain(ed|ing|drops)?|drizzle|downpour|drummed on the (great )?roof)\b/i,
  },
  camera: {
    impact: /\b(fell|falling|crash(ed)?|thunder|struck|slammed|shook|burst|collapsed|toppled)\b/i,
    reaction:
      /\b(gasped|stared|amazed|astonish|realiz|eyes (went|grew|widened)|mouth(s)? (fell|dropped)|could not believe|froze|breath (caught|held)|held (his|her|their) breath|openmouthed|speechless)\b/i,
    reveal:
      /\b(five thousand|ten thousand|whole (city|crowd|hillside|valley|army)|as far as (the eye|anyone)|stretched (from|across|out)|covered the (hill|earth|land)|from one (edge|horizon)|thousands upon thousands)\b/i,
    godSees:
      /\b(he saw (them|him|her)|god (saw|watched|remember(ed)?)|looked down (from|on|at)|heaven (saw|watched)|from (far )?above)\b/i,
    triumph:
      /\b(stood up (straight|tall)|rose to his feet|stepped forward|came up out|lifted (his|her) head|standing his tallest|walked out (free|into the morning))\b/i,
    vulnerable:
      /\b((all )?alone\b.*\b(pit|den|dark|thorn|road|sea|dust)|lay in the dust|small and (alone|shivering)|curled up|huddled|utterly alone)\b/i,
    creep: /\b(breathing in the dark|golden eyes|crept|creeping|silence|held its breath|watching|waited in the dark)\b/i,
    pov: /\bthrough (his|her|their) (own )?eyes\b|point of view/i,
  },
  cards: { end: "Follow the light.", seriesBrand: "Lamplight Bible Stories" },
  chapters: {
    header: "Chapters:",
    opening: "Opening",
    lamplight: "By the lamplight",
    story: "The story begins",
    song: "Sing along",
    verse: "The memory verse",
    goodnight: "Goodnight",
  },
  notes: {
    scripture: "📖 Scripture:",
    writeIn: "",
    stock: (p) => `Stock footage: ${p}.`,
    presenter: "The presenter in this video is AI-generated and AI-animated.",
    motion: "Some scenes feature AI-generated motion (xAI Imagine).",
  },
  narrator: null,
  lipSync: true,
};

// ---------------------------------------------------------------- shared, accent-safe helpers
// (the approach of tools/reuse-dub.mjs, which solved these for the French dubs)

/** A word folded for comparison in any Latin-script language: case, accents,
 *  ligatures and punctuation gone; « l'Éternel », "l’Eternel" and "L'ÉTERNEL"
 *  are one word. The caption shows the script's own spelling, never this. */
const foldWord = (code: string) => (w: string) =>
  w
    .toLocaleLowerCase(code)
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Caption words. French sets a space before ! ? : ; » and after « — those
 *  marks are glued to their word with a no-break space (as are stray dashes)
 *  so no caption ever starts with "!" and none loses its question mark. */
const gluedTokens = (spoken: string): string[] => {
  const raw = spoken.split(/[ \t\r\n]+/).filter(Boolean);
  const out: string[] = [];
  for (const t of raw) {
    if (/^[!?:;»…—–,.]+$/.test(t) && out.length) {
      out[out.length - 1] += " " + t;
      continue;
    }
    out.push(t);
  }
  for (let i = 0; i < out.length - 1; i++) {
    // an opening mark (and a dash that opens the line) belongs to the word after it
    if (/^[«¿¡—–…]+$/.test(out[i])) {
      out[i + 1] = (/^[¿¡]+$/.test(out[i]) ? out[i] : out[i] + " ") + out[i + 1];
      out.splice(i, 1);
      i--;
    }
  }
  return out;
};

const unicodeDeAcronym = (code: string) => (s: string) =>
  s.replace(/(?<!\p{L})(\p{Lu})(\p{Lu}+)(?!\p{L})/gu, (_, a: string, rest: string) => a + rest.toLocaleLowerCase(code));

/** The rhyming end of a line's last word, folded: from its last sounded vowel
 *  on (« allumée » and « tombée » → "ee", « pas » and « bas » → "as", « guette »
 *  → "ette"). English compares the last letters of the whole word; French and
 *  Spanish rhyme on the vowel, and their verses were being read as banter. A
 *  word too short to have such an end is compared whole. */
const unicodeLastWord = (fold: (w: string) => string) => (t: string) => {
  const w = t.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^\]]*\]/g, " ").match(/[\p{L}']+/gu);
  if (!w) return "";
  const word = fold(w[w.length - 1]);
  const end = word.match(/[aeiouy]+[^aeiouy]*e?s?$/);
  return end && end[0].length >= 2 ? end[0] : word;
};

/** Whole words (or phrases) of an accented language: `\b` is ASCII-only in
 *  JavaScript ("\bétoile" never matches), so the edges are spelled out. A
 *  typographic apostrophe in the text is read as a plain one. */
const words = (alternatives: string): Matcher => {
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives})(?![\\p{L}\\p{N}])`, "iu");
  return { test: (text) => re.test(text.replace(/[’‘]/g, "'")) };
};
const either = (...ms: Matcher[]): Matcher => ({ test: (text) => ms.some((m) => m.test(text)) });
/** The English list (the directions are English) or the language's own. */
const plus = (en: Matcher, own: string): Matcher => either(en, words(own));
/** Any run of letters: `chant${X}` = chante, chantait, chantèrent… */
const X = "\\p{L}*";

const quoteless = (raw: string) =>
  raw
    .trim()
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/^["«“]\s*|\s*["»”]$/g, "")
    .trim();

// ---------------------------------------------------------------- French
// Phrases taken from the French scripts (scripts/season1-fr, season2-fr,
// Bible du Semeur wording) wherever one exists.

const frFold = foldWord("fr");
const FR: LangSpec = {
  code: "fr",
  name: "French",
  stt: "fr",
  norm: frFold,
  captionTokens: gluedTokens,
  deAcronym: unicodeDeAcronym("fr"),
  englishPronunciations: false,
  lastWord: unicodeLastWord(frFold),
  exclaimEnd: /[!?]\s*["'»”]?$/,
  hookLine: quoteless,
  // « Criez-le bien fort ! », « Dites-le avec moi ! » — never the memory
  // verse's « Dis-le pas à pas ».
  pause: plus(
    EN.pause,
    `criez[- ]le|(?:dites|dis)[- ]le (?:avec moi|bien fort|tout haut)|rép(?:étez|ète) avec moi|(?:j'attends|on attend|nous attendons)\\s*[.…!]|(?:vous l'avez|tu l'as) \\?|(?:vous l'avez|tu l'as|vous les avez) (?:bien )?en tête`
  ),
  story: {
    heaven: plus(
      EN.story.heaven,
      `anges?|armée (?:céleste|du ciel)|gloire à dieu|gloire (?:du seigneur|de l'éternel)|(?:le ciel|les cieux) s'ouvr${X}|hosanna`
    ),
    thread: plus(
      EN.story.thread,
      `regarde[zs]? la lampe|s'est (?:accompli|réalisé)${X}|promesse tenue|a tenu (?:sa|ses) (?:parole|promesses?)|comme (?:l'ange|il|elle) l'avait (?:dit|annoncé)|rien n'est impossible à dieu`
    ),
    threadLamp: plus(EN.story.threadLamp, `regarde[zs]? la lampe`),
    climax: plus(
      EN.story.climax,
      `la lumière est descendue|la parole (?:a été faite|est devenue|s'est faite) (?:chair|homme)|celui qui est la parole est devenu homme|tout est accompli|il n'est pas ici|il est ressuscité|lazare,? sors|celui-ci est mon fils bien-aimé|silence ! tais-toi|que la lumière soit|ta foi t'a (?:sauvé|guéri)${X}|aujourd'hui,? le salut|c'était très bon|lève-toi,? et va|dieu (?:lui-même )?pourvoira|je suis avec toi partout où tu iras`
    ),
    lesson: plus(
      EN.story.lesson,
      `alors,? (?:les petits|mes petits|petits éclaireurs)|la leçon|souven(?:ez-vous|s-toi)|rappel(?:ez-vous|le-toi)|emport(?:ez|e)[- ](?:le|la|ça|cela) (?:au lit|avec (?:vous|toi))|(?:dites|dis)[- ]le avec moi`
    ),
    signOff: plus(EN.story.signOff, `abonne(?:z-vous|-toi) pour|pour la prochaine histoire`),
    endCard: plus(EN.story.endCard, `abonne(?:z-vous|-toi)`),
    verse: plus(EN.story.verse, `lampe tout bas`),
  },
  mood: {
    storm: plus(
      EN.mood.storm,
      `tempête|tonnerre|ouragan|bourrasque|hurl${X}|vagues? (?:se levèrent|déferl${X})|mur d'eau`
    ),
    tension: plus(
      EN.mood.tension,
      `tempête|vent|vagues?|tonnerre|peur|lions?|géant|brigands?|voleurs?|danger|fosse|prison|déluge|malheur|ennemi${X}|sombr${X}|ténèbres|obscur${X}`
    ),
    sorrow: plus(
      EN.mood.sorrow,
      `pleur${X}|larmes?|trist${X}|chagrin|tout seul|toute seule|tous seuls|deuil|cœur (?:serré|brisé)`
    ),
    joy: plus(
      EN.mood.joy,
      `réjoui${X}|fête|fêt[aeèé]${X}|rire|riaient|retrouvé${X}|guéri${X}|arc-en-ciel|festin|joie|joyeu${X}|dans[aeèé]${X}|chant[aeèé]${X}|merci|hourra|bienvenue`
    ),
    majesty: plus(
      EN.mood.majesty,
      `gloire|louange${X}|saint${X}|ador[aeèé]${X}|autel|décret|trône|roi des|les cieux (?:racontent|proclament)|le salut appartient`
    ),
    wonder: plus(
      EN.mood.wonder,
      `que la lumière soit|qu'il y ait|cré[aeéèa]${X}|cieux|miracle|émerveill${X}|merveille${X}|obéi${X}|étoiles?|très bon`
    ),
    night: plus(
      EN.mood.night,
      `nuit|dor[mt]${X}|endormi${X}|au lit|silence|calme|chut|clair de lune|soir|lampe tout bas`
    ),
    travel: plus(
      EN.mood.travel,
      `route|voyage${X}|se mi(?:t|rent) en route|navigu${X}|march${X} (?:toute|pendant|le long)|chemin|caravane`
    ),
  },
  foley: [
    { kind: "thunder", re: plus(EN.foley[0].re, `tonnerre|éclairs?|foudre`) },
    { kind: "splash", re: plus(EN.foley[1].re, `plouf|éclabouss${X}|par-dessus bord|dans (?:la mer|les vagues|l'eau)|plong[eéèa]${X}`) },
    { kind: "coins", re: plus(EN.foley[2].re, `pièces? (?:d'argent|d'or)|deniers?|tint[aeè]${X}`) },
    { kind: "knock", re: plus(EN.foley[3].re, `frapp${X} à la porte|toc,? toc|martel${X}|cogn[aeéè]${X}`) },
    { kind: "whoosh", re: plus(EN.foley[4].re, `la fronde (?:siffla|tournoya)|tournoy${X}|fonç${X}|fondit sur`) },
    { kind: "sparkle", re: plus(EN.foley[5].re, `que la lumière soit|la lumière jaillit|brill[aeéè]${X}|s'illumin${X}|guéri${X}|arc-en-ciel|miracle`) },
  ],
  ambience: {
    sea: plus(EN.ambience.sea, `mer|vagues?|barque|bateau|rivage|poissons?`),
    stormy: plus(EN.ambience.stormy, `tempête|tonnerre|ouragan|hurl${X}|bourrasque`),
    rain: plus(EN.ambience.rain, `pluie|pleuv${X}|il plut|averse|gouttes de pluie`),
  },
  camera: {
    impact: plus(
      EN.camera.impact,
      `tomb[aeéè]${X}|fracas${X}|tonnerre|claqu[aeéè]${X}|trembl[aeéè]${X}|s'effondr${X}|s'écroul${X}|renvers[aeéè]${X}`
    ),
    reaction: plus(
      EN.camera.reaction,
      `bouche bée|stupéfai${X}|n'en (?:croyait|croyaient|revenait|revenaient) pas|écarquill${X}|se fige${X}|se figea|retin(?:t|rent) (?:son|leur) souffle|souffle coupé|sans voix`
    ),
    reveal: plus(
      EN.camera.reveal,
      `cinq mille|dix mille|(?:toute la|tout le) (?:ville|foule|colline|vallée|armée|peuple)|à perte de vue|aussi loin que|s'étend${X}|couvr${X} (?:la colline|la terre|le pays)|d'un (?:bout|horizon) à l'autre|des milliers et des milliers`
    ),
    godSees: plus(
      EN.camera.godSees,
      `dieu (?:vit|voyait|regardait|se souvint|n'avait pas oublié)|il les vit|du haut du ciel|d'en haut|le ciel (?:vit|regardait)`
    ),
    triumph: plus(
      EN.camera.triumph,
      `se redressa|se leva d'un bond|se mit debout|fit un pas en avant|releva la tête|sortit libre`
    ),
    vulnerable: plus(
      EN.camera.vulnerable,
      `tout(?:e)? seule?(?![\\p{L}]).*(?<![\\p{L}])(?:fosse|noir|obscurité|route|mer|poussière)|couchée? dans la poussière|petite? et (?:seule?|tremblante?)|recroquevillé${X}|blotti${X}`
    ),
    creep: plus(
      EN.camera.creep,
      `dans le noir|yeux dorés|ramp[aeéè]${X}|se gliss${X}|silence|retenait son souffle|guett${X}|attendait dans l'ombre`
    ),
    pov: plus(EN.camera.pov, `à travers ses (?:propres )?yeux|point de vue`),
  },
  cards: { end: "Suis la lumière.", seriesBrand: "La Lampe et le Fil" },
  chapters: {
    header: "Chapitres :",
    opening: "Ouverture",
    lamplight: "À la lueur de la lampe",
    story: "L'histoire commence",
    song: "Chantons ensemble",
    verse: "Le verset à retenir",
    goodnight: "Bonne nuit",
  },
  notes: {
    scripture: "📖 Passage biblique :",
    writeIn: " Write every word of your answer in French (book names and references the French way, e.g. « Luc 2.1-20 »).",
    stock: (p) => `Images d'archives : ${p}.`,
    presenter: "La personne qui présente cette vidéo est générée et animée par IA.",
    motion: "Certaines scènes comportent des mouvements générés par IA (xAI Imagine).",
  },
  // Guillaume, the narrator of the French dubs (scripts/season2-fr/s2e01.dub.json).
  narrator: { voice: "Qrl71rx6Yg8RvyPYRGCQ", settings: { speed: 0.93 } },
  lipSync: false,
};

// ---------------------------------------------------------------- Spanish
// No Spanish script exists yet: these lists are the Spanish of the English
// and French ones and want a native read before the first Spanish film.

const esFold = foldWord("es");
const ES: LangSpec = {
  code: "es",
  name: "Spanish",
  stt: "es",
  norm: esFold,
  captionTokens: gluedTokens,
  deAcronym: unicodeDeAcronym("es"),
  englishPronunciations: false,
  lastWord: unicodeLastWord(esFold),
  exclaimEnd: /[!?]\s*["'»”]?$/,
  hookLine: quoteless,
  pause: plus(
    EN.pause,
    `gr[ií]t(?:en|a|ad)lo|d[ií]g(?:an|a)lo (?:conmigo|bien fuerte|en voz alta)|dilo (?:conmigo|bien fuerte|en voz alta)|repit(?:an|e) conmigo|(?:yo espero|espero|esperamos)\\s*[.…!]|¿lo tien(?:en|es)\\?|¿lo tien(?:en|es) en (?:la|su|tu) mente\\?`
  ),
  story: {
    heaven: plus(
      EN.story.heaven,
      `ángel(?:es)?|ejército celestial|huestes? celestial(?:es)?|gloria a dios|gloria del señor|(?:el cielo|los cielos) se abri${X}|hosanna`
    ),
    thread: plus(
      EN.story.thread,
      `mir(?:a|en|ad) la lámpara|se cumplió|promesa cumplida|cumplió su (?:palabra|promesa)|como (?:el ángel|él) (?:se lo |lo )?había dicho|nada (?:es|hay) imposible para dios|ninguna palabra de dios`
    ),
    threadLamp: plus(EN.story.threadLamp, `mir(?:a|en|ad) la lámpara`),
    climax: plus(
      EN.story.climax,
      `la luz descendió|el verbo se hizo carne|la palabra se hizo (?:carne|hombre)|consumado es|todo está cumplido|no está aquí|ha resucitado|lázaro,? (?:sal|ven) fuera|este es mi hijo amado|calla,? enmudece|sea la luz|que haya luz|tu fe te ha (?:salvado|sanado)|hoy (?:ha llegado )?la salvación|era (?:muy bueno|bueno en gran manera)|levántate,? y vete|dios (?:mismo )?proveerá|yo estoy contigo dondequiera que vayas`
    ),
    lesson: plus(
      EN.story.lesson,
      `así que,? pequeñ${X}|la lección|recuerd(?:a|en) (?:esto|eso)|llév(?:alo|enlo) a la cama|d[ií](?:lo|ganlo) conmigo`
    ),
    signOff: plus(EN.story.signOff, `s[ií]gue(?:nos)? para|suscr[ií]bete para|para la próxima historia`),
    endCard: plus(EN.story.endCard, `suscr[ií]bete|s[ií]guenos`),
    verse: plus(EN.story.verse, `lámpara bajita|baja la lámpara`),
  },
  mood: {
    storm: plus(EN.mood.storm, `tormenta|trueno${X}|tempestad|vendaval|aull${X}|olas? (?:se levant${X}|romp${X})|muro de agua`),
    tension: plus(
      EN.mood.tension,
      `tormenta|viento|olas?|trueno${X}|miedo|temor|león|leones|gigante|ladrones|peligro|pozo|foso|cárcel|prisión|diluvio|enemig${X}|hund${X}|oscur${X}|tinieblas`
    ),
    sorrow: plus(EN.mood.sorrow, `llor${X}|lágrimas?|trist${X}|pena|sol[oa] y|solitari${X}|luto|duelo|corazón (?:roto|encogido)`),
    joy: plus(
      EN.mood.joy,
      `regocij${X}|celebr${X}|fiesta|risas?|reía${X}|encontr[aóé]${X}|san[aóo]${X}|hogar|arco ?iris|banquete|alegr${X}|gozo|bail${X}|cant[aóoeé]${X}|gracias|hurra|bienvenid${X}`
    ),
    majesty: plus(EN.mood.majesty, `gloria|alaban${X}|sant[oa]s?|ador[aóoeé]${X}|altar|decreto|trono|rey de|los cielos (?:cuentan|proclaman)|la salvación pertenece`),
    wonder: plus(EN.mood.wonder, `sea la luz|que haya|cre[óaoeé]${X}|cielos?|milagro${X}|maravill${X}|asombr${X}|obedec${X}|estrellas?|muy bueno`),
    night: plus(EN.mood.night, `noche|dorm${X}|duerm${X}|a la cama|silencio|quiet[oa]|calma|luz de luna|atardecer|lámpara bajita`),
    travel: plus(EN.mood.travel, `camino|viaj${X}|se pus(?:o|ieron) en camino|naveg${X}|camin${X} (?:todo|toda|durante|por)|millas|caravana|march[aóoeé]${X}`),
  },
  foley: [
    { kind: "thunder", re: plus(EN.foley[0].re, `trueno${X}|relámpagos?|rayos?`) },
    { kind: "splash", re: plus(EN.foley[1].re, `chapote${X}|salpic${X}|por la borda|al (?:mar|agua)|se zambull${X}`) },
    { kind: "coins", re: plus(EN.foley[2].re, `monedas?|denarios?|piezas de (?:plata|oro)|tintine${X}`) },
    { kind: "knock", re: plus(EN.foley[3].re, `llam[óa]${X} a la puerta|toc,? toc|martill${X}|golpe[óa]${X}`) },
    { kind: "whoosh", re: plus(EN.foley[4].re, `la honda (?:silbó|giró)|silb[óa]${X}|zumb${X}|pasó volando`) },
    { kind: "sparkle", re: plus(EN.foley[5].re, `sea la luz|que haya luz|brill[óa]${X}|resplandec${X}|san[óa]${X}|arco ?iris|milagro`) },
  ],
  ambience: {
    sea: plus(EN.ambience.sea, `mar|olas?|barca|barco|orilla|puerto|peces|pez`),
    stormy: plus(EN.ambience.stormy, `tormenta|trueno${X}|tempestad|aull${X}|vendaval`),
    rain: plus(EN.ambience.rain, `lluvia|llov${X}|lluev${X}|llovizna|aguacero`),
  },
  camera: {
    impact: plus(EN.camera.impact, `cay[óe]${X}|estruendo|trueno${X}|golpe[óa]${X}|tembl[óa]${X}|estall${X}|se derrumb${X}|se desplom${X}`),
    reaction: plus(
      EN.camera.reaction,
      `boquiabiert${X}|asombrad${X}|atónit${X}|no (?:podía|podían) creer|se quedó (?:helad|inmóvil)${X}|contuv(?:o|ieron) el aliento|sin palabras|sin aliento`
    ),
    reveal: plus(
      EN.camera.reveal,
      `cinco mil|diez mil|tod[oa] (?:la|el) (?:ciudad|multitud|colina|valle|ejército|pueblo)|hasta donde alcanzaba la vista|se extend${X}|cubr${X} (?:la colina|la tierra)|de un (?:extremo|horizonte) al otro|miles y miles`
    ),
    godSees: plus(EN.camera.godSees, `dios (?:vio|miraba|se acordó|no se había olvidado)|los vio|desde (?:lo alto|el cielo|arriba)|el cielo (?:vio|miraba)`),
    triumph: plus(EN.camera.triumph, `se irguió|se puso de pie|dio un paso al frente|levantó la cabeza|salió libre`),
    vulnerable: plus(
      EN.camera.vulnerable,
      `sol[oa](?![\\p{L}]).*(?<![\\p{L}])(?:pozo|foso|oscuridad|camino|mar|polvo)|tendid[oa] en el polvo|pequeñ[oa] y (?:sol[oa]|temblando)|acurrucad${X}`
    ),
    creep: plus(EN.camera.creep, `en la oscuridad|ojos dorados|se arrastr${X}|sigilos${X}|silencio|contenía el aliento|acech${X}|esperaba en la sombra`),
    pov: plus(EN.camera.pov, `a través de sus (?:propios )?ojos|punto de vista`),
  },
  cards: { end: "Sigue la luz.", seriesBrand: "La Lámpara y el Hilo" },
  chapters: {
    header: "Capítulos:",
    opening: "Apertura",
    lamplight: "A la luz de la lámpara",
    story: "Comienza la historia",
    song: "Cantemos juntos",
    verse: "El versículo para recordar",
    goodnight: "Buenas noches",
  },
  notes: {
    scripture: "📖 Pasaje bíblico:",
    writeIn: " Write every word of your answer in Spanish (book names and references the Spanish way, e.g. «Lucas 2:1-20»).",
    stock: (p) => `Imágenes de archivo: ${p}.`,
    presenter: "La persona que presenta este video está generada y animada por IA.",
    motion: "Algunas escenas incluyen movimiento generado por IA (xAI Imagine).",
  },
  // No Spanish narrator has been chosen: the account's own narration chain speaks
  // (ElevenLabs' multilingual stock voice when nothing else is configured).
  narrator: null,
  lipSync: false,
};

export const LANGS: Record<LangCode, LangSpec> = { en: EN, fr: FR, es: ES };

/** The table row of a clip's language ("fr", "fr-CA", "FR" → French). A
 *  language with no row is rendered as English always was: the table adds
 *  languages, it never changes one it does not know. */
export function langOf(code?: string | null): LangSpec {
  const k = String(code ?? "en").trim().toLowerCase().split(/[-_]/)[0];
  return (LANGS as Record<string, LangSpec>)[k] ?? EN;
}

/** Is this language in the table (script captions, its own phrases)? */
export function hasLang(code?: string | null): boolean {
  const k = String(code ?? "en").trim().toLowerCase().split(/[-_]/)[0];
  return k in LANGS;
}

/** Evenly spread word timings for caption words already cut (the estimator's
 *  rule, clips.ts estimateWords, for tokens that may hold a no-break space). */
export function spreadWords(tokens: string[], durationSec: number): { w: string; s: number; e: number }[] {
  if (!tokens.length || durationSec <= 0) return [];
  const per = durationSec / tokens.length;
  return tokens.map((w, i) => ({ w, s: i * per, e: (i + 1) * per }));
}
