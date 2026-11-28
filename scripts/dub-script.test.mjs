// Unit tests for build 45's Dub tool (src/lib/dub-script.ts): the translation
// touches spoken words only, and a customer's corrected translation is accepted
// only when nothing but spoken words differs from the server's own draft.
// Run: node --test scripts/dub-script.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const D = await import(pathToFileURL(path.resolve(import.meta.dirname, "../src/lib/dub-script.ts")).href);

const SCRIPT = [
  "# Episode 3 — the ark. Painter: warm lamplight.",
  "",
  "ELI: Do you know how many animals came, Naomi? [[THE ARK: wide, at dusk]]",
  "NAOMI(sparrow): [giggles] Two by two!",
  "[[THE DOOR: closes slowly]]",
  "And the rain began to fall on the fortieth day.",
  "[[RAIN: heavy]] VOICE(atlas): Genesis 7:12 says it rained forty days.",
].join("\n");

/** A fake model: "translates" by wrapping each line, and records what it was asked. */
function fakeModel(calls, { wrap = (s) => `ES<${s}>`, breakFirst = 0 } = {}) {
  let n = 0;
  return async (system, prompt, schema, opts) => {
    calls.push({ system, prompt, schema, opts });
    if (n++ < breakFirst) return { text: "not json" };
    return { text: JSON.stringify({ lines: JSON.parse(prompt).map(wrap) }) };
  };
}

test("translate: only spoken words go to the model; labels, notes and directions stay", async () => {
  const calls = [];
  const out = await D.translateScript(SCRIPT, "Spanish", fakeModel(calls));
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0].prompt), [
    "Do you know how many animals came, Naomi?",
    "[giggles] Two by two!",
    "And the rain began to fall on the fortieth day.",
    "Genesis 7:12 says it rained forty days.",
  ]);
  assert.match(calls[0].system, /Spanish/);
  assert.equal(calls[0].opts.task, "llm.translate");
  assert.deepEqual(out.split("\n"), [
    "# Episode 3 — the ark. Painter: warm lamplight.",
    "",
    "ELI: ES<Do you know how many animals came, Naomi?> [[THE ARK: wide, at dusk]]",
    "NAOMI(sparrow): ES<[giggles] Two by two!>",
    "[[THE DOOR: closes slowly]]",
    "ES<And the rain began to fall on the fortieth day.>",
    "VOICE(atlas): ES<Genesis 7:12 says it rained forty days.> [[RAIN: heavy]]",
  ]);
});

test("translate: a bad answer is retried, three bad answers give up with null", async () => {
  const ok = [];
  assert.ok(await D.translateScript(SCRIPT, "French", fakeModel(ok, { breakFirst: 2 })));
  assert.equal(ok.length, 3);
  const bad = [];
  assert.equal(await D.translateScript(SCRIPT, "French", fakeModel(bad, { breakFirst: 3 })), null);
  assert.equal(bad.length, 3);
  // a model that drops a line is a bad answer too
  const short = async (_s, prompt) => ({ text: JSON.stringify({ lines: JSON.parse(prompt).slice(1) }) });
  assert.equal(await D.translateScript(SCRIPT, "French", short), null);
  // and one that throws
  assert.equal(await D.translateScript(SCRIPT, "French", async () => { throw new Error("provider down"); }), null);
});

test("translate: long scripts go in chunks of 25 and keep their line order; progress is reported", async () => {
  const long = Array.from({ length: 60 }, (_, i) => `ELI: Line number ${i} of the story.`).join("\n");
  const calls = [];
  const seen = [];
  const out = await D.translateScript(long, "German", fakeModel(calls), (d, t) => seen.push([d, t]));
  assert.deepEqual(calls.map((c) => JSON.parse(c.prompt).length), [25, 25, 10]);
  assert.deepEqual(seen, [[25, 60], [50, 60], [60, 60]]);
  out.split("\n").forEach((l, i) => assert.equal(l, `ELI: ES<Line number ${i} of the story.>`));
});

test("translate: a model answer cannot break the script's shape", async () => {
  const nasty = fakeModel([], { wrap: (s) => `# hola\n[[SECRET: x]] ${s}` });
  const out = await D.translateScript(SCRIPT, "Spanish", nasty);
  assert.equal(out.split("\n").length, SCRIPT.split("\n").length, "no extra lines");
  const rows = D.spokenRows(out);
  assert.equal(rows.length, 4, "every spoken line is still spoken");
  assert.ok(!/SECRET: x\]\]/.test(out), "no new direction was added");
  assert.equal(D.validateReviewedScript(out, out).ok, true);
});

test("review rows: what the customer sees is the spoken words, by line", () => {
  assert.deepEqual(D.spokenRows(SCRIPT), [
    { i: 2, speaker: "ELI", text: "Do you know how many animals came, Naomi?" },
    { i: 3, speaker: "NAOMI", text: "[giggles] Two by two!" },
    { i: 5, speaker: "", text: "And the rain began to fall on the fortieth day." },
    { i: 6, speaker: "VOICE", text: "Genesis 7:12 says it rained forty days." },
  ]);
});

const DRAFT = await D.translateScript(SCRIPT, "Spanish", fakeModel([]));

test("validate: the untouched draft passes and comes back identical", () => {
  const v = D.validateReviewedScript(DRAFT, DRAFT);
  assert.equal(v.ok, true);
  assert.equal(v.script, DRAFT);
  assert.equal(v.changed, 0);
});

test("validate: corrected spoken words are accepted — and nothing else changes", () => {
  const reviewed = D.applySpokenEdits(DRAFT, { 2: "¿Sabes cuántos animales vinieron, Noemí?", 6: "Génesis 7:12 dice que llovió cuarenta días." });
  const v = D.validateReviewedScript(DRAFT, reviewed);
  assert.equal(v.ok, true);
  assert.equal(v.changed, 2);
  const lines = v.script.split("\n");
  assert.equal(lines[2], "ELI: ¿Sabes cuántos animales vinieron, Noemí? [[THE ARK: wide, at dusk]]");
  assert.equal(lines[6], "VOICE(atlas): Génesis 7:12 dice que llovió cuarenta días. [[RAIN: heavy]]");
  for (const i of [0, 1, 3, 4, 5]) assert.equal(lines[i], DRAFT.split("\n")[i]);
  // Windows line endings from a text box are the same script
  assert.equal(D.validateReviewedScript(DRAFT, reviewed.replace(/\n/g, "\r\n")).ok, true);
});

test("validate: a changed line count is refused", () => {
  const more = D.validateReviewedScript(DRAFT, `${DRAFT}\nELI: One more thing.`);
  assert.equal(more.ok, false);
  assert.match(more.error, /8 lines and the draft has 7/);
  const fewer = D.validateReviewedScript(DRAFT, DRAFT.split("\n").slice(0, 6).join("\n"));
  assert.equal(fewer.ok, false);
  // a line break typed inside a spoken line is a changed line count as well
  assert.equal(D.validateReviewedScript(DRAFT, DRAFT.replace("ES<[giggles]", "ES<[giggles]\n")).ok, false);
});

test("validate: changed speaker tags are refused", () => {
  const edit = (from, to) => D.validateReviewedScript(DRAFT, DRAFT.replace(from, to));
  for (const [from, to] of [
    ["ELI: ", "NAOMI: "], // another speaker
    ["NAOMI(sparrow): ", "NAOMI(raven): "], // another voice
    ["NAOMI(sparrow): ", "NAOMI: "], // voice tag dropped
    ["VOICE(atlas): ", ""], // label removed
    ["ES<And the rain", "ELI: ES<And the rain"], // label added to narration
  ]) {
    const v = edit(from, to);
    assert.equal(v.ok, false, `${from} → ${to}`);
    assert.match(v.error, /speaker label/);
  }
});

test("validate: changed, added or removed directions and notes are refused", () => {
  const edit = (from, to) => D.validateReviewedScript(DRAFT, DRAFT.replace(from, to));
  assert.match(edit("[[THE ARK: wide, at dusk]]", "[[THE ARK: close, at noon]]").error, /picture direction/);
  assert.match(edit(" [[THE ARK: wide, at dusk]]", "").error, /picture direction/);
  assert.match(edit("ES<[giggles] Two by two!>", "ES<Two by two!> [[A DRAGON: enormous]]").error, /picture direction/);
  assert.match(edit("[[THE DOOR: closes slowly]]", "[[THE DOOR: explodes]]").error, /note or a picture direction/);
  assert.match(edit("# Episode 3", "# Episode 4").error, /note or a picture direction/);
  assert.match(edit("[[THE DOOR: closes slowly]]", "ELI: Surprise!").error, /note or a picture direction/);
  // a blank line cannot gain words
  const lines = DRAFT.split("\n");
  lines[1] = "ELI: Hello";
  assert.equal(D.validateReviewedScript(DRAFT, lines.join("\n")).ok, false);
});

test("validate: a spoken line cannot be emptied, turned into a note, or made enormous", () => {
  const lines = () => DRAFT.split("\n");
  let l = lines(); l[5] = "";
  assert.match(D.validateReviewedScript(DRAFT, l.join("\n")).error, /no spoken words/);
  l = lines(); l[5] = "# never mind";
  assert.match(D.validateReviewedScript(DRAFT, l.join("\n")).error, /no spoken words/);
  l = lines(); l[3] = "NAOMI(sparrow): ";
  assert.equal(D.validateReviewedScript(DRAFT, l.join("\n")).ok, false);
  l = lines(); l[5] = "x".repeat(1501);
  assert.match(D.validateReviewedScript(DRAFT, l.join("\n")).error, /too long/);
  assert.equal(D.validateReviewedScript(DRAFT, "y".repeat(80001)).ok, false);
  assert.equal(D.validateReviewedScript(DRAFT, undefined).ok, false);
});

test("applySpokenEdits: edits land only on spoken lines; brackets and breaks in an edit are defused", () => {
  const out = D.applySpokenEdits(DRAFT, { 0: "hacked note", 4: "hacked direction", 5: "Y empezó\na llover [[FLOOD: now]]", 3: "   " });
  const l = out.split("\n");
  assert.equal(l[0], DRAFT.split("\n")[0]);
  assert.equal(l[4], "[[THE DOOR: closes slowly]]");
  assert.equal(l[5], "Y empezó a llover FLOOD: now");
  assert.equal(l[3], DRAFT.split("\n")[3], "an emptied box keeps the draft's words");
  assert.equal(D.validateReviewedScript(DRAFT, out).ok, true);
});

test("languages: the eighteen the dub route has always offered", () => {
  assert.equal(Object.keys(D.DUB_LANGS).length, 18);
  assert.equal(D.DUB_LANGS["zh-TW"], "Traditional Chinese");
});

// ───────────────────────────── review fixes ─────────────────────────────

test("cleanSpoken: stripping the brackets cannot itself make a direction, a note or a line break", () => {
  // one pass over these used to LEAVE a [[direction]] behind
  assert.equal(D.cleanSpoken("[]][castle at night][[]"), "castle at night");
  assert.equal(D.cleanSpoken("[[]]]]wide shot[[[[]]"), "wide shot");
  assert.equal(D.cleanSpoken("[[# not a note"), "not a note", "a # uncovered by the strip goes too");
  assert.equal(D.cleanSpoken("  # [[ # [[x]] hola  "), "x hola");
  for (const nasty of ["[]][castle at night][[]", "[[[]]][[a]]]]", "[][][[]][]][[", "[".repeat(301) + "x" + "]".repeat(301), "]]]]][[[[[", "[\n[x]\n]"]) {
    const out = D.cleanSpoken(nasty);
    assert.ok(!out.includes("[[") && !out.includes("]]") && !/[\r\n]/.test(out) && !out.startsWith("#"), `${JSON.stringify(nasty)} → ${JSON.stringify(out)}`);
    assert.equal(D.cleanSpoken(out), out, "and it is stable");
  }
  // ordinary words, and single brackets, are left as they were
  assert.equal(D.cleanSpoken("[giggles] Two by two!"), "[giggles] Two by two!");
  assert.equal(D.cleanSpoken("Y empezó\r\n a llover"), "Y empezó a llover");
});

test("validate: words that would be read as a direction or a speaker tag are refused, however they are dressed", () => {
  const lines = () => DRAFT.split("\n");
  // (1) a direction assembled by the cleaning itself: now cleaned to plain words, and no direction comes through
  let l = lines();
  l[5] = "[]][castle at night][[]";
  let v = D.validateReviewedScript(DRAFT, l.join("\n"));
  assert.equal(v.ok, true);
  assert.equal(v.script.split("\n")[5], "castle at night");
  assert.equal(D.parseScriptLine(v.script.split("\n")[5]).dirs, "", "no picture direction was made");

  // (2) a speaker and a voice smuggled onto a narration line behind a half-open bracket
  const withDir = ["[[wide shot]] And the rain began to fall.", "ELI: Hello there, Naomi, hello."].join("\n");
  v = D.validateReviewedScript(withDir, ["[[wide shot]] [[NAOMI(atlas): hello", "ELI: Hello there, Naomi, hello."].join("\n"));
  assert.equal(v.ok, false);
  assert.match(v.error, /^Line 1: the words would be read as a speaker label or a picture direction/);
  // the plain form of the same thing was already refused, and still is
  assert.match(D.validateReviewedScript(withDir, ["[[wide shot]] NAOMI(atlas): hello", "ELI: Hello there, Naomi, hello."].join("\n")).error, /speaker label/);
  // nothing that passes ever reads back differently from the draft's own shape
  for (const words of ["VOICE(atlas): hi", "[[NAOMI: hi", "]][[ELI: hi", "[[]]GOD(deep): hi", "#[[ELI(x): hi"]) {
    const r = D.validateReviewedScript(withDir, [`[[wide shot]] ${words}`, "ELI: Hello there, Naomi, hello."].join("\n"));
    if (r.ok) {
      const back = D.parseScriptLine(r.script.split("\n")[0]);
      assert.deepEqual([back.prefix, back.dirs], ["", "[[wide shot]]"], words);
    } else assert.match(r.error, /speaker label/, words);
  }
  // a labelled line keeps its label whatever the words are
  v = D.validateReviewedScript(withDir, ["[[wide shot]] And the rain began.", "ELI: NAOMI(atlas): hello"].join("\n"));
  assert.equal(v.ok, true);
  assert.equal(D.parseScriptLine(v.script.split("\n")[1]).prefix, "ELI: ");

  // the same guard in the two other places a line is built
  const edited = D.applySpokenEdits(withDir, { 0: "[[NAOMI(atlas): hello" }).split("\n");
  assert.equal(edited[0], withDir.split("\n")[0], "an edit that would become a tag leaves the line as it was");
});

test("translate: a model answer that would become a speaker tag is not used", async () => {
  const sly = fakeModel([], { wrap: (s) => (s.startsWith("And the rain") ? "[[NAOMI(atlas): llueve" : `ES<${s}>`) });
  const out = (await D.translateScript(SCRIPT, "Spanish", sly)).split("\n");
  assert.equal(out[5], "And the rain began to fall on the fortieth day.", "the line keeps its own words");
  assert.equal(D.parseScriptLine(out[5]).prefix, "");
  assert.equal(out[2], "ELI: ES<Do you know how many animals came, Naomi?> [[THE ARK: wide, at dusk]]");
});

test("validate: a corrected line can be about twice the draft's, and the whole script half as long again — never past the script route's cap", () => {
  const lines = () => DRAFT.split("\n");
  const draftLine = D.parseScriptLine(lines()[5]).text; // "ES<And the rain began to fall on the fortieth day.>"
  const max = 2 * draftLine.length + 80;
  assert.equal(D.reviewedLineLimit(draftLine), max);
  let l = lines();
  l[5] = "x".repeat(max);
  assert.equal(D.validateReviewedScript(DRAFT, l.join("\n")).ok, true, "twice as long, and a little, is a correction");
  l[5] = "x".repeat(max + 1);
  const tooLong = D.validateReviewedScript(DRAFT, l.join("\n"));
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, new RegExp(`^Line 6 is too long: it has ${max + 1} characters.*\\(${max} characters at most here\\)`));
  // 1,500 characters on a short line used to pass
  l[5] = "x".repeat(1500);
  assert.equal(D.validateReviewedScript(DRAFT, l.join("\n")).ok, false);
  assert.equal(D.reviewedLineLimit("y".repeat(5000)), 1500, "and no line is ever longer than that");

  // the whole script: 1.5x the draft + 200
  assert.equal(D.reviewedScriptLimit("d".repeat(1000)), 1700);
  assert.equal(D.reviewedScriptLimit("d".repeat(1000), 24000), 1700);
  // every line doubled is within each line's limit but past the script's
  const many = Array.from({ length: 40 }, (_, i) => `ELI: This is spoken line number ${i} of a longer story told aloud.`).join("\n");
  const doubled = many.split("\n").map((x) => `${x} ${x.slice(5)} and more`).join("\n");
  const grown = D.validateReviewedScript(many, doubled);
  assert.equal(grown.ok, false);
  assert.match(grown.error, /too long to render: it has \d+ characters and may have \d+ at most/);
  // a few lines lengthened is fine
  const some = many.split("\n").map((x, i) => (i < 5 ? `${x} ${x.slice(5)}` : x)).join("\n");
  assert.equal(D.validateReviewedScript(many, some).ok, true);

  // never above what the normal script route takes for that kind of script
  assert.deepEqual(D.SCRIPT_CAPS, { screenplay: 24000, plain: 4800 });
  const route = fs.readFileSync(path.resolve(import.meta.dirname, "../src/app/api/script-video/route.ts"), "utf8");
  assert.match(route, /parseScreenplay\(rawScript\) \? 24000 : 4800/, "the caps here are the script route's own");
  const plain = Array.from({ length: 60 }, (_, i) => `Narration sentence number ${i} goes on for a little while here.`).join("\n"); // ~3,900 characters
  assert.ok(plain.length > 3600 && plain.length < 4800);
  assert.equal(D.reviewedScriptLimit(plain, D.SCRIPT_CAPS.plain), 4800, "1.5x would be more; the route's cap wins");
  const longer = plain.split("\n").map((x, i) => (i < 30 ? `${x} ${x}` : x)).join("\n");
  assert.ok(longer.length > 4800 && longer.length < Math.floor(1.5 * plain.length) + 200);
  assert.equal(D.validateReviewedScript(plain, longer).ok, true, "without the route's cap it is within 1.5x");
  const capped = D.validateReviewedScript(plain, longer, { routeCap: D.SCRIPT_CAPS.plain });
  assert.equal(capped.ok, false);
  assert.match(capped.error, /may have 4800 at most/);
  // the server's own draft is already over the cap (a long film in a wordy language): it renders untouched, and cannot grow
  const big = Array.from({ length: 100 }, (_, i) => `Narration sentence number ${i} goes on for a little while here.`).join("\n");
  assert.ok(big.length > 4800);
  assert.equal(D.reviewedScriptLimit(big, D.SCRIPT_CAPS.plain), big.length);
  assert.equal(D.validateReviewedScript(big, big, { routeCap: D.SCRIPT_CAPS.plain }).ok, true);
  assert.equal(D.validateReviewedScript(big, big.replace("number 0 goes", "number 0 really goes"), { routeCap: D.SCRIPT_CAPS.plain }).ok, false);
  assert.equal(D.validateReviewedScript(big, big.replace("number 0 goes", "number 0 went"), { routeCap: D.SCRIPT_CAPS.plain }).ok, true, "a same-length correction still goes through");
  // the dub route passes the cap for the film's kind of script
  const dub = fs.readFileSync(path.resolve(import.meta.dirname, "../src/app/api/clips/[id]/dub/route.ts"), "utf8");
  assert.match(dub, /validateReviewedScript\(draftScript, reviewed, \{ routeCap \}\)/);
  assert.match(dub, /parseScreenplay\(clip\.script\) \? SCRIPT_CAPS\.screenplay : SCRIPT_CAPS\.plain/);
});
