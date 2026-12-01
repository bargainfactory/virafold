// Tests for build 47's upscaling choice (src/lib/server/finish/upscale-core.ts):
// the four choices and how a film's own choice and the account's combine, the
// provider adapters (stubs, "not configured" until their keys exist), the
// price estimates, the settings against a scratch database built with the
// app's own migrations, and the wiring (render worker, finishing page, words).
// Run: node --test scripts/upscale.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const U = await import(pathToFileURL(path.join(ROOT, "src/lib/server/finish/upscale-core.ts")).href);
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

// ── a scratch database: the base tables, then db.ts's own build-47 migrations ──
function scratchDb() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users (email TEXT PRIMARY KEY, name TEXT NOT NULL, password_hash TEXT NOT NULL, plan TEXT NOT NULL, created_at TEXT NOT NULL)");
  db.exec("CREATE TABLE clips (id TEXT PRIMARY KEY, user_email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued')");
  const src = read("src/lib/server/db.ts");
  const alters = [...src.matchAll(/"(ALTER TABLE (?:users|clips) ADD COLUMN (?:upscale|clip_gate)[^"]*)"/g)].map((m) => m[1]);
  assert.equal(alters.length, 3, "db.ts adds clips.clip_gate, clips.upscale and users.upscale");
  for (const a of alters) db.exec(a);
  const add = db.prepare("INSERT INTO users (email, name, password_hash, plan, created_at) VALUES (?, 'x', 'x', 'Starter', '2026-12-01')");
  add.run("owner@example.com");
  add.run("ana@example.com");
  db.prepare("INSERT INTO clips (id, user_email) VALUES (?, ?)").run("sv-1", "owner@example.com");
  db.prepare("INSERT INTO clips (id, user_email) VALUES (?, ?)").run("sv-2", "ana@example.com");
  return db;
}

test("choices: four of them, Keep 720p by default", () => {
  assert.deepEqual([...U.UPSCALE_CHOICES], ["own_gpu", "rent_gpu", "hosted", "keep720"]);
  assert.equal(U.DEFAULT_UPSCALE, "keep720");
  assert.equal(U.parseUpscaleChoice("own_gpu"), "own_gpu");
  for (const bad of ["OWN_GPU", "", null, undefined, 3, "1080p"]) assert.equal(U.parseUpscaleChoice(bad), null);
});

test("choices: the film's own choice wins, then the account's, then Keep 720p", () => {
  assert.equal(U.effectiveUpscale("hosted", "own_gpu"), "hosted");
  assert.equal(U.effectiveUpscale(null, "own_gpu"), "own_gpu");
  assert.equal(U.effectiveUpscale("nonsense", "own_gpu"), "own_gpu");
  assert.equal(U.effectiveUpscale(null, null), "keep720");
  assert.equal(U.effectiveUpscale(undefined, "bogus"), "keep720");
});

test("providers: not configured until every key is present; then still a stub", async () => {
  for (const [kind, p] of Object.entries(U.PROVIDERS)) {
    assert.equal(p.kind, kind);
    assert.equal(p.configured({}), false);
    assert.deepEqual(await p.submit({ clipId: "sv-1", sourceUrl: "", durationSec: 1, width: 1280, height: 720 }, {}), { ok: false, reason: "not configured" });
    const env = Object.fromEntries(p.needs.map((k) => [k, "set"]));
    assert.equal(p.configured({ ...env, [p.needs[0]]: "  " }), false, "a blank key is not a key");
    assert.equal(p.configured(env), true);
    const r = await p.submit({ clipId: "sv-1", sourceUrl: "", durationSec: 1, width: 1280, height: 720 }, env);
    assert.equal(r.ok, false);
    assert.match(r.reason, /not built yet/);
  }
  assert.equal(U.choiceAvailable("own_gpu", {}), true);
  assert.equal(U.choiceAvailable("keep720", {}), true);
  assert.equal(U.choiceAvailable("rent_gpu", {}), false);
  assert.equal(U.choiceAvailable("hosted", {}), false);
});

test("providers: estimated price for a ten-minute film", () => {
  // 600 s × 20 card-seconds = 3.33 card-hours.
  const rent = U.RUNPOD_ADAPTER.estimate(600);
  assert.deepEqual([rent.gpuHours, rent.usd], [3.33, 4.47]);
  const hosted = U.REPLICATE_ADAPTER.estimate(600);
  assert.deepEqual([hosted.gpuHours, hosted.usd], [3.33, 11.7]);
  assert.match(rent.basis, /\$1\.34 an hour/);
  assert.equal(U.estimateFor(1, 0, "").usd, 0);
});

test("finish action: own_gpu queues the helper, the others wait for configuration, keep720 does nothing", () => {
  assert.deepEqual(U.actionFor("own_gpu", {}), { do: "queue-sharpen" });
  assert.deepEqual(U.actionFor("keep720", {}), { do: "none" });
  assert.equal(U.actionFor("rent_gpu", {}).do, "unconfigured");
  assert.equal(U.actionFor("hosted", {}).do, "unconfigured");
  const env = { RUNPOD_API_KEY: "k", RUNPOD_UPSCALE_ENDPOINT: "e" };
  assert.equal(U.actionFor("rent_gpu", env).do, "provider");
});

test("settings: a new account is Keep 720p; the owner's is set by the deploy-time SQL", () => {
  const db = scratchDb();
  assert.equal(U.accountUpscale(db, "owner@example.com"), "keep720");
  assert.equal(U.accountUpscale(db, "nobody@example.com"), "keep720");
  // The one-line command given to the owner for deploy time.
  db.prepare("UPDATE users SET upscale = 'own_gpu' WHERE email = lower(?)").run("Owner@Example.com");
  assert.equal(U.accountUpscale(db, "owner@example.com"), "own_gpu");
  assert.equal(U.accountUpscale(db, "ana@example.com"), "keep720");
  assert.equal(U.setAccountUpscale(db, "Ana@Example.com", "hosted"), true);
  assert.equal(U.accountUpscale(db, "ana@example.com"), "hosted");
});

test("settings: a film's own choice — only on the owner's own film — and back to the account's", () => {
  const db = scratchDb();
  db.prepare("UPDATE users SET upscale = 'own_gpu' WHERE email = ?").run("owner@example.com");
  assert.deepEqual(U.filmUpscale(db, "owner@example.com", "sv-1"), { film: null, effective: "own_gpu" });
  assert.equal(U.setFilmUpscale(db, "owner@example.com", "sv-1", "keep720"), true);
  assert.deepEqual(U.filmUpscale(db, "owner@example.com", "sv-1"), { film: "keep720", effective: "keep720" });
  // Someone else's film is not found and not changed.
  assert.equal(U.setFilmUpscale(db, "owner@example.com", "sv-2", "own_gpu"), false);
  assert.equal(U.filmUpscale(db, "owner@example.com", "sv-2"), null);
  assert.equal(U.setFilmUpscale(db, "owner@example.com", "sv-1", null), true);
  assert.deepEqual(U.filmUpscale(db, "owner@example.com", "sv-1"), { film: null, effective: "own_gpu" });
  // The clip gate column defaults to on.
  assert.equal(db.prepare("SELECT clip_gate FROM clips WHERE id = 'sv-1'").get().clip_gate, 1);
});

test("wiring: finished films take the upscale step; the helper job is the Sharpen tool's own kind", () => {
  const render = read("src/lib/server/render.ts");
  assert.match(render, /upscaleAfterFinish\(clip\.userEmail, clip\.id\)/);
  const up = read("src/lib/server/finish/upscale.ts");
  assert.match(up, /insertSideJob\(email, SHARPEN_KIND, clipId/);
  assert.match(up, /sharpenRefusal\(getDb\(\), email, clipId, false\)/);
  // No email is written into the code: the owner's choice is a setting.
  for (const f of ["src/lib/server/finish/upscale.ts", "src/lib/server/finish/upscale-core.ts", "src/app/api/upscale/route.ts"]) {
    assert.doesNotMatch(read(f), /@(?!\/)[a-z0-9-]+\.[a-z]{2,}/i, f);
  }
});

test("wiring: the finishing page shows the choice, and every word it uses is in en.ts", () => {
  assert.match(read("src/components/finish/sharpen.tsx"), /<UpscaleChoice \/>/);
  const ui = read("src/components/finish/upscale-choice.tsx");
  const en = read("src/lib/translations/en.ts");
  const keys = new Set([...ui.matchAll(/t\("([a-zA-Z0-9_.]+)"/g)].map((m) => m[1]));
  for (const c of U.UPSCALE_CHOICES) for (const part of ["title", "what", "speed", "cost", "card"]) keys.add(`finish.upscale.${c}.${part}`);
  keys.add("finish.upscale.film.queued");
  for (const k of keys) assert.ok(en.includes(`"${k}":`), `en.ts has ${k}`);
});
