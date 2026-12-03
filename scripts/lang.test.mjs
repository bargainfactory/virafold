// Tests for the per-language table (src/lib/server/lang.ts) and
// the word fold behind script captions, on real lines of the French scripts
// (scripts/season1-fr, scripts/season2-fr): accents, « », apostrophes, « l'Éternel ».
// No paid call anywhere.   Run: node --test scripts/lang.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);
const { LANGS, langOf, hasLang, spreadWords } = await load("src/lib/server/lang.ts");
const { scriptCaptionWords } = await load("src/lib/server/caption-align.ts");
const { songLines } = await load("src/lib/server/story-forms.ts");
// music.ts keeps its cue library under process.cwd()/data/music: load it from a scratch folder.
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "lang-test-")));
const M = await load("src/lib/server/music.ts");

const EN = LANGS.en, FR = LANGS.fr, ES = LANGS.es;
const TAG = /^(NARRATOR|[A-Z][A-Z' -]*)(?:\(([a-z]+)\))?:\s*(.*)$/;
const lines = (rel) =>
  fs.readFileSync(path.join(ROOT, rel), "utf8").split(/\r?\n/).map((l) => l.match(TAG)).filter(Boolean)
    .map((m) => ({ speaker: m[1].trim(), text: m[3] }));
const spoken = (t) => t.replace(/\[\[[\s\S]*?\]\]/g, " ").replace(/\[[^[\]]*\]/g, " ").replace(/\s{2,}/g, " ").trim();
const PAIRS = [
  ["scripts/season1-fr/s1e01-que-la-lumiere-soit.txt", "scripts/season1-fr/s1e01.source-en.txt"],
  ["scripts/season1-fr/s1e02-dieu-marchait-avec-eux.txt", "scripts/season1-fr/s1e02.source-en.txt"],
  ["scripts/season1-fr/s1e04-deux-freres.txt", "scripts/season1-fr/s1e04.source-en.txt"],
  ["scripts/season1-fr/s1e05-deux-par-deux.txt", "scripts/season1-fr/s1e05.source-en.txt"],
  ["scripts/season2-fr/s2e01-la-nuit-ou-jesus-est-ne.txt", "scripts/season2-fr/s2e01.source-en.txt"],
];
const find = (rel, needle) => {
  const l = lines(rel).find((x) => x.text.includes(needle));
  assert.ok(l, `no line with "${needle}" in ${rel}`);
  return l;
};

test("table: en, fr and es, every field filled; unknown languages render as English", () => {
  assert.deepEqual(Object.keys(LANGS), ["en", "fr", "es"]);
  for (const L of Object.values(LANGS)) {
    for (const group of ["story", "mood", "ambience", "camera"])
      for (const [k, m] of Object.entries(L[group])) assert.equal(typeof m.test, "function", `${L.code}.${group}.${k}`);
    assert.deepEqual(L.foley.map((f) => f.kind), ["thunder", "splash", "coins", "knock", "whoosh", "sparkle"]);
    for (const v of Object.values(L.chapters)) assert.ok(v.length > 3);
    assert.ok(L.cards.end && L.cards.seriesBrand);
  }
  assert.equal(langOf("fr"), FR);
  assert.equal(langOf("FR-ca"), FR);
  assert.equal(langOf("es_MX"), ES);
  assert.equal(langOf(undefined), EN);
  assert.equal(langOf(""), EN);
  assert.equal(langOf("de"), EN);
  assert.equal(hasLang("de"), false);
  assert.equal(hasLang("fr"), true);
  assert.equal(hasLang(null), true);
});

test("table: strings and voices", () => {
  assert.equal(EN.cards.end, "Follow the light.");
  assert.equal(EN.cards.seriesBrand, "Lamplight Bible Stories");
  assert.equal(FR.cards.end, "Suis la lumière.");
  assert.equal(FR.cards.seriesBrand, "La Lampe et le Fil");
  assert.equal(ES.cards.end, "Sigue la luz.");
  assert.equal(EN.stt, null);
  assert.equal(FR.stt, "fr");
  assert.equal(ES.stt, "es");
  assert.equal(EN.narrator, null);
  assert.deepEqual(FR.narrator, { voice: "Qrl71rx6Yg8RvyPYRGCQ", settings: { speed: 0.93 } });
  assert.equal(EN.lipSync, true);
  assert.equal(FR.lipSync, false);
  assert.equal(EN.chapters.header, "Chapters:");
  assert.equal(FR.chapters.header, "Chapitres :");
});

test("English is what it was: the fold, the caption words, the caps, the phrases", () => {
  // caption-align.ts's own (pre-table) fold is its default: the table's English fold is the same function
  for (const w of ["Bethel,", "LORD’s", "don't", "“Let", "there—", "à", "É", "42nd", "…"]) {
    assert.equal(EN.norm(w), w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9']/g, "").replace(/'/g, ""));
  }
  assert.equal(EN.norm("à"), "");
  const line = '  "Let there be light" —  and there   was light!  ';
  assert.deepEqual(EN.captionTokens(line), line.split(/\s+/).filter(Boolean));
  assert.equal(EN.deAcronym("the LORD will FIGHT for US, DON'T fear"), "the Lord will Fight for Us, Don't fear");
  assert.equal(EN.hookLine('"The light came down!"'), "The light came down!");
  assert.ok(EN.exclaimEnd.test('Penguins!"'));
  // score-pauses.test.mjs's cases, through the table and through music.ts with and without a language
  const yes = ["[curious] Who has to DUCK to fit through the door? Shout it out!", "Every kind, two by two! Say it with me: two by two!", "Quiz time! How many? I'll wait."];
  const no = ["[giggles] Penguins! And behind them, polar bears from the snow!", "[[THE ARK: the children shout it out together.]] The door waited."];
  for (const t of yes) { assert.equal(M.isPauseLine(t), true); assert.equal(M.isPauseLine(t, "en"), true); assert.equal(M.isPauseLine(t, "de"), true); }
  for (const t of no) { assert.equal(M.isPauseLine(t), false); assert.equal(M.isPauseLine(t, "en"), false); }
  assert.equal(M.PAUSE_PHRASE_RE, EN.pause);
  assert.equal(M.sceneMood("The storm howled over the sea"), "storm");
  assert.equal(M.sceneMood("They wept, alone"), "sorrow");
  assert.equal(M.sceneMood("A quiet walk"), "night");
  assert.equal(M.sceneMood("He picked up the basket"), "shepherd");
});

test("French fold: accents, « », apostrophes, ligatures — real script lines", () => {
  const n = FR.norm;
  assert.equal(n("l'Éternel"), "leternel");
  assert.equal(n("l’Éternel"), "leternel");
  assert.equal(n("L'ETERNEL,"), "leternel");
  assert.equal(n("«"), "");
  assert.equal(n("»"), "");
  assert.equal(n("!"), "");
  assert.equal(n("—"), "");
  assert.equal(n("à"), "a");
  assert.equal(n("cœur"), "coeur");
  assert.equal(n("Bethléem"), "bethleem");
  assert.equal(n("DESCENDUE !"), "descendue");
  assert.equal(n("n'avait"), "navait");
  assert.equal(n("Criez-le"), "criezle");
  // every spoken word of every French script folds to something: no word is lost to its accents
  for (const [fr] of PAIRS) {
    for (const l of lines(fr)) {
      const toks = FR.captionTokens(spoken(l.text));
      for (const tok of toks) assert.ok(n(tok) || toks.length === 1, `"${tok}" folds to nothing (${fr})`);
    }
  }
});

test("French caption words: typographic spaces are glued, nothing starts with a mark", () => {
  const l = find("scripts/season1-fr/s1e05-deux-par-deux.txt", "Mais Dieu n'avait pas oublié Noé. » Genèse");
  const toks = FR.captionTokens(spoken(l.text));
  assert.deepEqual(toks, ["« Mais", "Dieu", "n'avait", "pas", "oublié", "Noé. »", "Genèse,", "chapitre", "huit,", "verset", "un."]);
  const q = find("scripts/season1-fr/s1e05-deux-par-deux.txt", "Qui doit BAISSER la tête");
  assert.deepEqual(FR.captionTokens(spoken(q.text)), ["Qui", "doit", "BAISSER", "la", "tête", "pour", "passer", "la", "porte ?", "Criez-le", "bien", "fort !"]);
  for (const [fr] of PAIRS) {
    for (const x of lines(fr)) {
      for (const tok of FR.captionTokens(spoken(x.text))) assert.ok(!/^(?:[!?:;»,]|\.(?!\.))/.test(tok), `caption word "${tok}" starts with a mark`);
    }
  }
  assert.deepEqual(ES.captionTokens("¿ Quién es ? ¡Grítenlo!"), ["¿Quién", "es ?", "¡Grítenlo!"]);
  assert.deepEqual(spreadWords(["« Mais", "Dieu"], 2), [{ w: "« Mais", s: 0, e: 1 }, { w: "Dieu", s: 1, e: 2 }]);
});

test("French script captions: the script's own words on the heard timings", () => {
  const l1 = find("scripts/season1-fr/s1e04-deux-freres.txt", "Et l'Éternel lui répondit");
  const l2 = find("scripts/season1-fr/s1e05-deux-par-deux.txt", "Mais Dieu n'avait pas oublié Noé. » Genèse");
  const t1 = FR.captionTokens(spoken(l1.text));
  const t2 = FR.captionTokens(spoken(l2.text));
  // what a recogniser returns: no guillemets, its own capitals, an elision split in two,
  // a ligature spelled out, one word misheard ("Noé" as "Noël")
  const heardText = (toks) => toks.flatMap((t) => {
    const core = t.replace(/[«» !?:;—]/g, "").replace(/[.,]$/, "");
    if (!core) return [];
    if (/^l'Éternel$/i.test(core)) return ["l'", "Eternel"];
    if (core === "Noé") return ["Noël"];
    return [core.replace(/œ/g, "oe").toLowerCase()];
  });
  let t = 0;
  const heard = [];
  for (const w of heardText(t1)) { heard.push({ w, s: t, e: t + 0.25 }); t += 0.3; }
  const e1 = t;
  t += 0.3;
  const s2 = t;
  for (const w of heardText(t2)) { heard.push({ w, s: t, e: t + 0.25 }); t += 0.3; }
  const capLines = [{ tokens: t1, s: 0, e: e1 }, { tokens: t2, s: s2, e: t, sp: 0 }];
  const out = scriptCaptionWords(capLines, heard, FR.norm);
  assert.ok(out, "French recognition is a usable clock");
  assert.deepEqual(out.map((w) => w.w), [...t1, ...t2]);
  assert.ok(out.some((w) => w.w === "l'Éternel"));
  assert.ok(out.some((w) => w.w === "« Mais"));
  assert.ok(out.some((w) => w.w === "Noé. »"));
  for (let i = 1; i < out.length; i++) assert.ok(out[i].s >= out[i - 1].s, "time order");
  const eternel = out.find((w) => w.w === "l'Éternel");
  const at = heard.findIndex((h) => h.w === "l'");
  assert.ok(eternel.s >= heard[at].s - 0.01 && eternel.e <= heard[at + 1].e + 0.01, "« l'Éternel » sits on its two heard halves");
  assert.equal(out[out.length - 1].sp, 0);
  // the English fold on the same French: accented words fold to nothing or to stumps — the reason
  // script captions used to be English-only
  assert.equal(EN.norm("à"), "");
  assert.notEqual(EN.norm("Éternel"), FR.norm("Éternel"));
});

test("French pause phrases: exactly the lines whose English line holds for the answer", () => {
  let held = 0;
  for (const [fr, en] of PAIRS) {
    const F = lines(fr), E = lines(en);
    assert.equal(F.length, E.length, fr);
    E.forEach((e, i) => {
      const want = M.isPauseLine(e.text);
      assert.equal(M.isPauseLine(F[i].text, "fr"), want, `${fr} line ${i}: ${spoken(F[i].text).slice(-60)}`);
      if (want) held++;
    });
  }
  assert.ok(held >= 13, `pause lines found: ${held}`);
  assert.equal(M.isPauseLine("Combien ? Criez-le bien fort !", "fr"), true);
  assert.equal(M.isPauseLine("Dites-le avec moi : deux par deux !", "fr"), true);
  assert.equal(M.isPauseLine("Lampe tout bas. Dis-le pas à pas. Et ton cœur ne l'oubliera pas.", "fr"), false);
  assert.equal(M.isPauseLine("[[THE ARK: the children shout it out together.]] La porte attendait.", "fr"), false);
  assert.equal(M.isPauseLine("Combien ? Criez-le bien fort !"), false, "English rules do not know the French phrase");
  const p = M.answerPauses([{ text: "Combien ? Criez-le bien fort !", start: 10, dur: 7 }], null, "fr");
  assert.deepEqual(p.map((x) => [x.start, x.end]), [[14.5, 17]]);
  assert.equal(M.isPauseLine("¿Cuántos? ¡Grítenlo bien fuerte!", "es"), true);
  assert.equal(M.isPauseLine("¡Díganlo conmigo: de dos en dos!", "es"), true);
});

test("French story structure: thread, climax, verse and sign-off follow the English film", () => {
  const follows = (pick, floor) => {
    let hits = 0, total = 0;
    for (const [fr, en] of PAIRS) {
      const F = lines(fr), E = lines(en);
      E.forEach((e, i) => {
        if (!pick(EN).test(spoken(e.text))) return;
        total++;
        if (pick(FR).test(spoken(F[i].text))) hits++;
      });
    }
    assert.ok(total > 0 && hits / total >= floor, `${hits}/${total}`);
  };
  follows((L) => L.story.threadLamp, 1);
  follows((L) => L.story.thread, 1);
  follows((L) => L.story.verse, 1);
  follows((L) => L.story.signOff, 1);
  // one English climax line is paraphrased past its phrase in French (s1e01 "the One who said…")
  follows((L) => L.story.climax, 0.8);
  assert.ok(FR.story.climax.test("[whispers] La lumière est DESCENDUE !"));
  assert.ok(FR.story.climax.test("« Celui qui est la Parole est devenu homme et il a vécu parmi nous. »"));
  assert.ok(FR.story.heaven.test("Et soudain, une multitude d'anges !"));
  assert.ok(!FR.story.heaven.test("Il mange du pain"), "« mange » is not « ange »");
  assert.ok(FR.story.signOff.test("Abonne-toi pour la prochaine histoire de la Lampe."));
  assert.ok(FR.story.lesson.test("Alors, les petits — la chose claire de ce soir"));
  // the directions stay English and still direct the film
  assert.ok(FR.story.endCard.test("[[END CARD: the lamp on the sill]] Bonne nuit."));
  assert.ok(FR.camera.impact.test("[[the tower crashed down]] Et tout s'arrêta."));
  assert.ok(FR.ambience.rain.test("[[rain drummed on the great roof]] Ils attendaient."));
});

test("French moods, foley and camera words (accent-safe word edges)", () => {
  assert.equal(M.sceneMood("La tempête hurlait sur la mer", "fr"), "storm");
  assert.equal(M.sceneMood("Elle pleurait, toute seule", "fr"), "sorrow");
  assert.equal(M.sceneMood("Dieu créa les étoiles", "fr"), "wonder");
  assert.equal(M.sceneMood("Tout le village dansait de joie", "fr"), "joy");
  assert.equal(M.sceneMood("Il est dans la maison", "fr"), "shepherd", "« dans » is not « danser »");
  assert.equal(M.sceneMood("La tempête hurlait sur la mer"), "shepherd", "English rules do not read French");
  const kind = (t) => FR.foley.find((f) => f.re.test(t))?.kind ?? null;
  assert.equal(kind("Le tonnerre gronda"), "thunder");
  assert.equal(kind("Trente pièces d'argent"), "coins");
  assert.equal(kind("« Que la lumière soit ! »"), "sparkle");
  assert.equal(kind("Il mit la table"), null);
  assert.ok(FR.ambience.sea.test("la barque sur la mer"));
  assert.ok(!FR.ambience.sea.test("une amère nouvelle"), "« amère » is not « mer »");
  assert.ok(FR.camera.godSees.test("Mais Dieu n'avait pas oublié Noé."));
  assert.ok(FR.camera.reaction.test("Ils restèrent bouche bée"));
  assert.ok(FR.exclaimEnd.test("Des pingouins !"));
  assert.ok(FR.exclaimEnd.test("« Qui est-ce ? »"));
  assert.equal(M.sceneMood("La tormenta aullaba sobre el mar", "es"), "storm");
});

test("French synthesis text, hook line and rhymes", () => {
  assert.equal(FR.deAcronym("L'ÉTERNEL a tout fait en PARLANT"), "L'Éternel a tout fait en Parlant");
  assert.equal(FR.deAcronym("DONNER UN NOM"), "Donner Un Nom");
  assert.equal(FR.englishPronunciations, false);
  assert.equal(FR.hookLine("« Mais Dieu n'avait pas oublié Noé. » (Genèse 8.1, BDS)"), "Mais Dieu n'avait pas oublié Noé.");
  assert.equal(FR.hookLine('"La lumière est descendue !"'), "La lumière est descendue !");
  // the rhyming end of the last word: French rhymes on the vowel
  assert.equal(FR.lastWord("[softly] Et ton cœur ne l'oubliera pas. [[the lamp]]"), "as");
  assert.equal(FR.lastWord("Lampe tout bas."), "as");
  assert.equal(FR.lastWord("La lampe s'est allumée !"), FR.lastWord("La nuit est tombée !"));
  assert.equal(FR.lastWord("Où ça ?"), "ca");
  assert.notEqual(FR.lastWord("Où ça ?"), FR.lastWord("Juste là."));
  const run = (ends) => ends.map((t, i) => ({ frame: true, speaker: i % 2 ? "ELI" : "NAOMI", text: t }));
  const rhymed = run(["La lampe s'est allumée !", "La nuit est tombée !", "Les étoiles ont brillé !", "Tout le monde a chanté !"]);
  assert.deepEqual(songLines(rhymed, FR.lastWord), [true, true, true, true]);
  const banter = run(["Regarde la lampe !", "Où ça ?", "Juste là, sur la table.", "Je la vois maintenant."]);
  assert.deepEqual(songLines(banter, FR.lastWord), [false, false, false, false]);
  // English, without the language's last word, is the function it was
  const en = run(["Light the lamp, the day is done!", "Gather round, come everyone!", "Story time has just begun!", "Come and listen, little one!"]);
  assert.deepEqual(songLines(en), [true, true, true, true]);
});
