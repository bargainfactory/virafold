// Unit tests for src/lib/server/model-router.ts — routing logic only, no
// network. Run: node --test scripts/model-router.test.mjs
// (Node >= 22.18 strips the module's TypeScript types on import.)
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ROUTES,
  MODELS,
  TASKS,
  planRoute,
  routeCall,
  validateRoutesConfig,
  emptyConfig,
  estimateCost,
  httpFail,
  thrownFail,
  xaiCost,
  ok,
  fail,
  routerStatus,
  __setRouterDeps,
} from "../src/lib/server/model-router.ts";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "router-test-"));
const cfgFile = path.join(tmp, "model-routes.json");

let clock = 1_000_000;
let rows = [];
let keys = new Set(["anthropic", "xai", "openai", "google", "elevenlabs", "deepgram"]);

function install() {
  rows = [];
  __setRouterDeps({
    keyed: (p) => keys.has(p),
    log: (r) => void rows.push(r),
    now: () => clock,
    configFile: () => cfgFile,
  });
}
function writeCfg(obj) {
  fs.writeFileSync(cfgFile, typeof obj === "string" ? obj : JSON.stringify(obj));
  // A new mtime even within the same millisecond-resolution tick.
  const t = new Date(Date.now() + Math.random() * 1e6);
  fs.utimesSync(cfgFile, t, t);
}
const env = (over = {}) => ({
  speaks: ["anthropic", "xai", "openai", "google", "custom", "elevenlabs", "deepgram"],
  keyed: (p) => keys.has(p),
  cooling: () => null,
  config: emptyConfig(),
  ...over,
});
const ids = (plan) => plan.candidates.map((c) => c.entry.id);

beforeEach(() => {
  clock = 1_000_000;
  keys = new Set(["anthropic", "xai", "openai", "google", "elevenlabs", "deepgram"]);
  fs.rmSync(cfgFile, { force: true });
  install();
});

// ---------------------------------------------------------------- registry

test("every route names registered models and every task has a route", () => {
  for (const t of TASKS) {
    assert.ok(ROUTES[t], `route for ${t}`);
    assert.ok(ROUTES[t].ranks.length > 0, `ranks for ${t}`);
    for (const r of ROUTES[t].ranks) {
      assert.ok(MODELS[r.id], `${t}: ${r.id} registered`);
      assert.ok(r.why.length > 10, `${t}: ${r.id} carries evidence`);
    }
  }
});

// ---------------------------------------------------------------- ranking

test("ranking: flagship best-first, one model per provider (legacy chain order)", () => {
  const p = planRoute("llm.flagship", {}, env());
  assert.deepEqual(ids(p), [
    "anthropic:claude-opus-5-5",
    "xai:grok-4.7",
    "openai:gpt-4o",
    "google:gemini-3.8-flash",
  ]);
  assert.equal(p.primary, "anthropic:claude-opus-5-5");
});

test("ranking: standard keeps grok-4.7 first", () => {
  assert.equal(ids(planRoute("llm.standard", {}, env()))[0], "xai:grok-4.7");
  assert.equal(ids(planRoute("llm.translate", {}, env()))[0], "xai:grok-4.7");
});

test("ranking: premium animation tries Omni Flash, then xAI", () => {
  assert.deepEqual(ids(planRoute("video.animate.premium", {}, env())), [
    "google:gemini-omni-1.1-flash",
    "xai:grok-imagine-video-1.5",
  ]);
});

// ---------------------------------------------------------------- capability filters

test("capability: a multi-image edit takes at most 5 images", () => {
  assert.deepEqual(ids(planRoute("image.edit.multi", { images: 5 }, env())), ["xai:imagine-edit"]);
  const p = planRoute("image.edit.multi", { images: 6 }, env());
  assert.deepEqual(ids(p), []);
  assert.match(p.skipped[0].why, /at most 5 images/);
});

test("capability: clip seconds over the 15 s cap exclude the model", () => {
  assert.deepEqual(ids(planRoute("video.lipsync", { seconds: 15 }, env())), ["xai:grok-imagine-video-1.5"]);
  assert.deepEqual(ids(planRoute("video.lipsync", { seconds: 16 }, env())), []);
});

test("capability: Whisper is skipped above 25 MB; language filter on English-only models", () => {
  keys = new Set(["openai"]);
  assert.deepEqual(ids(planRoute("stt", { bytes: 10e6 }, env())), ["openai:whisper-1"]);
  assert.deepEqual(ids(planRoute("stt", { bytes: 30e6 }, env())), []);
  keys = new Set(["elevenlabs"]);
  const { config } = validateRoutesConfig({ tasks: { tts: { pin: "elevenlabs:eleven_flash_v2" } } });
  assert.deepEqual(ids(planRoute("tts", { language: "en-US" }, env({ config }))), ["elevenlabs:eleven_flash_v2"]);
  assert.deepEqual(ids(planRoute("tts", { language: "fr" }, env({ config }))), []);
});

test("capability: only providers the call site can speak", () => {
  const p = planRoute("llm.flagship", {}, env({ speaks: ["xai"] }));
  assert.deepEqual(ids(p), ["xai:grok-4.7"]);
  // The first choice is taken after the filters, so this is not a fallback.
  assert.equal(p.primary, "xai:grok-4.7");
});

// ---------------------------------------------------------------- missing keys

test("missing keys: unkeyed providers are skipped, the rest keep their order", () => {
  keys = new Set(["xai", "google"]);
  const p = planRoute("llm.flagship", {}, env());
  assert.deepEqual(ids(p), ["xai:grok-4.7", "google:gemini-3.8-flash"]);
  assert.ok(p.skipped.some((s) => s.id === "anthropic:claude-opus-5-5" && s.why === "no key"));
});

test("missing keys: no key anywhere → routeCall fails cleanly without calling", async () => {
  keys = new Set();
  let called = 0;
  const r = await routeCall("image.edit", { xai: async () => (called++, ok(1)) });
  assert.equal(r.ok, false);
  assert.equal(called, 0);
  assert.equal(rows.length, 0);
});

// ---------------------------------------------------------------- fallback + log

test("fallback on error: the next model serves, both attempts are logged", async () => {
  const r = await routeCall(
    "llm.flagship",
    {
      anthropic: async () => fail("error", { http: 500, note: "boom" }),
      xai: async (m) => ok(`from ${m.model}`, { units: { inTok: 1000, outTok: 500 } }),
    },
    { purpose: "scene-plan" }
  );
  assert.equal(r.ok, true);
  assert.equal(r.value, "from grok-4.7");
  assert.equal(r.fallback, true);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((x) => [x.model, x.ok, x.status, x.attempt, x.fallback]),
    [
      ["anthropic:claude-opus-5-5", false, "error", 1, false],
      ["xai:grok-4.7", true, "ok", 2, true],
    ]
  );
  assert.equal(rows[0].callId, rows[1].callId);
  assert.equal(rows[1].purpose, "scene-plan");
  // 1000 in × $2/M + 500 out × $6/M
  assert.equal(rows[1].costUsd, 0.005);
  assert.equal(rows[1].costSrc, "est");
});

test("fallback on a thrown error and on a refusal; actual cost wins over estimate", async () => {
  const r = await routeCall("llm.flagship", {
    anthropic: async () => {
      throw Object.assign(new Error("socket hang up"), { name: "FetchError" });
    },
    xai: async () => fail("refused", { note: "refusal" }),
    google: async () => ok("gemini", { costUsd: 0.0123 }),
  });
  assert.equal(r.ok, true);
  assert.equal(r.value, "gemini");
  assert.deepEqual(rows.map((x) => x.status), ["error", "refused", "ok"]);
  assert.equal(rows[2].costUsd, 0.0123);
  assert.equal(rows[2].costSrc, "actual");
});

test("all candidates fail → failures listed, caller gets ok:false", async () => {
  const r = await routeCall("video.animate.premium", {
    google: async () => fail("error"),
    xai: async () => fail("refused"),
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.failures, [
    { id: "google:gemini-omni-1.1-flash", kind: "error" },
    { id: "xai:grok-imagine-video-1.5", kind: "refused" },
  ]);
});

// ---------------------------------------------------------------- 429 + cool-down

test("429 cools the model: it waits behind a healthy regular model, then returns", async () => {
  const calls = [];
  const ex = {
    xai: async (m) => (calls.push(m.id), httpFail(429, "quota", { get: () => "30" })),
    openai: async (m) => (calls.push(m.id), ok("x")),
  };
  await routeCall("image.generate", ex);
  assert.deepEqual(calls, ["xai:grok-imagine-image-2.0", "openai:dall-e-3"]);

  calls.length = 0;
  clock += 10_000; // inside the 30 s Retry-After
  await routeCall("image.generate", ex);
  assert.deepEqual(calls, ["openai:dall-e-3"], "cooling xAI skipped while DALL-E serves");
  assert.equal(rows.at(-1).fallback, true);
  assert.match(rows.at(-1).note, /deferred xai:grok-imagine-image-2\.0 \(rate-limited for 20 s\)/);
  assert.ok(routerStatus().cooling.some((c) => c.key === "r:xai:grok-imagine-image-2.0"));

  calls.length = 0;
  clock += 25_000; // past it
  await routeCall("image.generate", ex);
  assert.equal(calls[0], "xai:grok-imagine-image-2.0");
});

test("FIX 1: a last resort is never promoted; soft cooling skips only for a healthy regular model", () => {
  const cool = { "xai:grok-4.7": { kind: "soft", why: "rate-limited" }, "anthropic:claude-opus-5-5": { kind: "auth", why: "key refused" } };
  const cooling = (e) => cool[e.id] ?? null;
  // Production keys today (no OpenAI): grok stays first, Gemini stays last.
  keys = new Set(["xai", "anthropic", "google"]);
  assert.deepEqual(ids(planRoute("llm.standard", {}, env({ cooling }))), ["xai:grok-4.7", "anthropic:claude-opus-5-5", "google:gemini-3.8-flash"]);
  assert.deepEqual(ids(planRoute("llm.flagship", {}, env({ cooling }))), ["xai:grok-4.7", "anthropic:claude-opus-5-5", "google:gemini-3.8-flash"]);
  // With a healthy regular model (an OpenAI key) the rate-limited grok waits behind it.
  keys = new Set(["xai", "anthropic", "google", "openai"]);
  assert.deepEqual(ids(planRoute("llm.standard", {}, env({ cooling }))), ["openai:gpt-4o", "xai:grok-4.7", "anthropic:claude-opus-5-5", "google:gemini-3.8-flash"]);
  // An owner-ordered Gemini is a regular choice, not a last resort.
  const { config } = validateRoutesConfig({ tasks: { "llm.standard": { order: ["google:gemini-3.8-flash"] } } });
  assert.equal(ids(planRoute("llm.standard", {}, env({ config })))[0], "google:gemini-3.8-flash");
});

test("FIX 1: only 5xx, timeouts and network errors trip the breaker — not 4xx", async () => {
  for (let k = 0; k < 4; k++) await routeCall("vision.judge", { xai: async () => fail("error", { http: 400 }) });
  for (let k = 0; k < 4; k++) await routeCall("vision.judge", { xai: async () => httpFail(413, "too large") });
  for (let k = 0; k < 4; k++) await routeCall("vision.judge", { xai: async () => httpFail(404, "") });
  assert.deepEqual(routerStatus().cooling, []);
  await routeCall("vision.judge", { xai: async () => httpFail(503, "") });
  await routeCall("vision.judge", { xai: async () => fail("error") }); // network: no status
  await routeCall("vision.judge", { xai: async () => fail("timeout") });
  assert.ok(routerStatus().cooling.some((c) => c.key === "e:vision.judge:xai:grok-4.7"));
});

test("FIX 1: error counters are per task — tasks sharing a model do not add up", async () => {
  const bad = { xai: async () => fail("timeout") };
  await routeCall("vision.judge", bad);
  await routeCall("vision.judge", bad);
  await routeCall("vision.describe", bad);
  await routeCall("llm.search", bad);
  assert.deepEqual(routerStatus().cooling, []);
  await routeCall("vision.judge", bad);
  assert.deepEqual(routerStatus().cooling.map((c) => c.key), ["e:vision.judge:xai:grok-4.7"]);
});

test("FIX 1: a 403 (or a missing-permission 401) cools the model, not the provider", async () => {
  await routeCall("image.edit", { xai: async () => httpFail(403, "forbidden") });
  assert.deepEqual(routerStatus().cooling.map((c) => c.key), ["a:xai:imagine-edit"]);
  assert.equal(httpFail(401, '{"status":"missing_permissions"}').authScope, "model");
  assert.equal(httpFail(401, "invalid x-api-key").authScope, "provider");
  // A real dead key (401) still cools the provider.
  await routeCall("llm.flagship", { anthropic: async () => httpFail(401, "invalid x-api-key"), xai: async () => ok(1) });
  assert.ok(routerStatus().cooling.some((c) => c.key === "p:anthropic"));
});

test("FIX 1: tasks with the breaker off neither read nor write it (TTS)", async () => {
  await routeCall("tts", { xai: async () => httpFail(401, "invalid key") });
  await routeCall("tts", { elevenlabs: async () => httpFail(429, "busy"), xai: async () => ok(1) });
  assert.deepEqual(routerStatus().cooling, []);
});

test("FIX 2: premium animation keeps Omni-then-xAI even while Omni is rate-limited", async () => {
  const calls = [];
  const ex = {
    google: async (m) => (calls.push(m.id), httpFail(429, "quota")),
    xai: async (m) => (calls.push(m.id), ok("x")),
  };
  await routeCall("video.animate.premium", ex);
  await routeCall("video.animate.premium", ex);
  assert.deepEqual(calls, ["google:gemini-omni-1.1-flash", "xai:grok-imagine-video-1.5", "google:gemini-omni-1.1-flash", "xai:grok-imagine-video-1.5"]);
  assert.deepEqual(routerStatus().cooling, []);
});

test("FIX 2: every candidate's cache is checked before any provider is paid", async () => {
  let paid = 0;
  const ex = { google: async () => (paid++, ok("new omni")), xai: async () => (paid++, ok("new xai")) };
  // Only xAI made this shot before: its clip is reused, Omni is not paid.
  const r = await routeCall("video.animate.premium", ex, { units: { seconds: 6 } }, { cached: (m) => (m.provider === "xai" ? "old xai clip" : null) });
  assert.equal(r.ok && r.value, "old xai clip");
  assert.equal(paid, 0);
  assert.deepEqual([rows.at(-1).model, rows.at(-1).note, rows.at(-1).costUsd, rows.at(-1).costSrc], ["xai:grok-imagine-video-1.5", "cache hit", 0, "actual"]);
  // Both cached: rank order decides (Omni first).
  const both = await routeCall("video.animate.premium", ex, {}, { cached: (m) => `old ${m.provider}` });
  assert.equal(both.ok && both.value, "old google");
  // No cache: providers are called as usual.
  const none = await routeCall("video.animate.premium", ex, {}, { cached: () => null });
  assert.equal(none.ok && none.value, "new omni");
  assert.equal(paid, 1);
});

test("FIX 3: fallback is false when the first keyed choice serves", async () => {
  keys = new Set(["xai", "anthropic"]);
  await routeCall("llm.fast", { xai: async () => ok(1), anthropic: async () => ok(2) });
  assert.equal(rows.at(-1).model, "xai:grok-4.7");
  assert.equal(rows.at(-1).fallback, false);
});

test("FIX 4: a cache hit does not clear a cool-down", async () => {
  await routeCall("image.generate", { xai: async () => httpFail(429, "slow"), openai: async () => ok(1) });
  assert.ok(routerStatus().cooling.some((c) => c.key === "r:xai:grok-imagine-image-2.0"));
  keys = new Set(["xai"]);
  await routeCall("image.generate", { xai: async () => ok("from cache", { cached: true, costUsd: 0 }) });
  assert.ok(routerStatus().cooling.some((c) => c.key === "r:xai:grok-imagine-image-2.0"), "still cooling");
  await routeCall("image.generate", { xai: async () => ok("fresh") });
  assert.deepEqual(routerStatus().cooling, []);
});

test("FIX 4: config rejects a pin/order to a model that cannot do the task", () => {
  const { config, errors } = validateRoutesConfig({
    tasks: {
      "image.edit": { pin: "xai:grok-imagine-image-2.0" },
      "llm.standard": { order: ["elevenlabs:music_v1", "xai:grok-4.7"] },
      "vision.picture-qa": { pin: "custom:configured" },
      "video.lipsync": { pin: "xai:grok-imagine-video-1.5" },
    },
  });
  assert.equal(config.tasks["image.edit"], undefined);
  assert.equal(config.tasks["llm.standard"], undefined);
  assert.equal(config.tasks["vision.picture-qa"], undefined);
  assert.deepEqual(config.tasks["video.lipsync"], { pin: "xai:grok-imagine-video-1.5" });
  assert.equal(errors.length, 3);
  assert.match(errors[0], /cannot do image-edit/);
  // A legacy override naming the wrong kind of model is skipped at call time too.
  const p = planRoute("tts", { prefer: "elevenlabs:music_v1" }, env());
  assert.ok(p.skipped.some((x) => x.id === "elevenlabs:music_v1" && /cannot do tts/.test(x.why)));
});

test("a cooling model is still tried last when it is the only one (single-provider tasks unchanged)", async () => {
  let n = 0;
  const ex = { xai: async () => (n++, n === 1 ? httpFail(429, "slow down") : ok("edit")) };
  assert.equal((await routeCall("image.edit", ex)).ok, false);
  const r = await routeCall("image.edit", ex);
  assert.equal(r.ok, true);
  assert.match(rows.at(-1).note, /tried while cooling: rate-limited/);
});

test("401 cools the whole provider for 30 min; refusals never cool", async () => {
  await routeCall("llm.flagship", {
    anthropic: async () => httpFail(401, "invalid x-api-key"),
    xai: async () => ok("x"),
  });
  const plan = () =>
    planRoute("llm.fast", {}, env({ cooling: (e) => (routerStatus().cooling.some((c) => c.key === `p:${e.provider}`) ? { kind: "auth", why: "key refused" } : null) }));
  // llm.fast's anthropic entry shares the provider breaker: last of the
  // regular models, still ahead of the last resort.
  assert.deepEqual(ids(plan()), ["openai:gpt-4o-mini", "xai:grok-4.7", "anthropic:claude-opus-5-5", "google:gemini-3.8-flash"]);
  clock += 29 * 60_000;
  assert.ok(routerStatus().cooling.some((c) => c.key === "p:anthropic"));
  clock += 2 * 60_000;
  assert.ok(!routerStatus().cooling.some((c) => c.key === "p:anthropic"));

  for (let k = 0; k < 5; k++) await routeCall("vision.picture-qa", { xai: async () => fail("refused") });
  assert.deepEqual(routerStatus().cooling, []);
});

test("three errors in a row trip a 60 s breaker; a success resets it", async () => {
  const bad = { xai: async () => fail("timeout") };
  await routeCall("vision.judge", bad);
  await routeCall("vision.judge", bad);
  assert.deepEqual(routerStatus().cooling, []);
  await routeCall("vision.judge", bad);
  assert.ok(routerStatus().cooling.some((c) => c.key === "e:vision.judge:xai:grok-4.7" && /3 failures/.test(c.why)));
  await routeCall("vision.judge", { xai: async () => ok({}) });
  assert.deepEqual(routerStatus().cooling, []);
});

test("TTS never demotes ElevenLabs (a demoted line would flip a cast voice)", async () => {
  const calls = [];
  const ex = {
    elevenlabs: async (m) => (calls.push(m.id), httpFail(429, "busy")),
    xai: async (m) => (calls.push(m.id), ok("x")),
  };
  await routeCall("tts", ex);
  await routeCall("tts", ex);
  assert.deepEqual(calls, ["elevenlabs:eleven_multilingual_v2", "xai:tts", "elevenlabs:eleven_multilingual_v2", "xai:tts"]);
});

// ---------------------------------------------------------------- cost guard

test("cost guard: equal-quality fast-tier models go cheapest first", () => {
  keys = new Set(["anthropic", "xai"]);
  assert.deepEqual(ids(planRoute("llm.fast", {}, env())), ["xai:grok-4.7", "anthropic:claude-opus-5-5"]);
  // costGuard:false is the documented revert: the legacy order (Opus first).
  const off = validateRoutesConfig({ tasks: { "llm.fast": { costGuard: false } } }).config;
  assert.deepEqual(ids(planRoute("llm.fast", {}, env({ config: off }))), ["anthropic:claude-opus-5-5", "xai:grok-4.7"]);
  const { config } = validateRoutesConfig({ tasks: { "llm.fast": { order: [["anthropic:claude-opus-5-5", "xai:grok-4.7"]] } } });
  assert.deepEqual(ids(planRoute("llm.fast", {}, env({ config }))).slice(0, 2), ["xai:grok-4.7", "anthropic:claude-opus-5-5"]);
});

test("cost guard: maxUsd skips candidates whose estimate is over the cap", () => {
  const { config } = validateRoutesConfig({ tasks: { "video.animate.premium": { maxUsd: 0.9 } } });
  const p = planRoute("video.animate.premium", { units: { seconds: 10 } }, env({ config }));
  // Omni 10 s × $0.10 = $1.00 > cap; xAI 10 s × $0.08 = $0.80
  assert.deepEqual(ids(p), ["xai:grok-imagine-video-1.5"]);
  assert.match(p.skipped[0].why, /over the \$0.9 cap/);
});

// ---------------------------------------------------------------- overrides

test("operator override (routing integration) goes first and replaces that provider's model", () => {
  const p = planRoute("llm.flagship", { prefer: "xai:grok-4" }, env());
  assert.deepEqual(ids(p), ["xai:grok-4", "anthropic:claude-opus-5-5", "openai:gpt-4o", "google:gemini-3.8-flash"]);
  // A model the registry does not know yet is cloned from the provider's entry.
  const q = planRoute("llm.standard", { prefer: "xai:grok-4.8" }, env());
  assert.equal(q.candidates[0].entry.model, "grok-4.8");
  assert.ok(q.candidates[0].entry.does.includes("vision"));
});

test("config: pin, order with an equal group, exclude, disabled, new model via like", () => {
  const { config, errors } = validateRoutesConfig({
    models: { "xai:grok-4.8": { like: "xai:grok-4.7", model: "grok-4.8", cost: { usd: 1, outUsd: 3 } } },
    disabled: ["google:gemini-3.8-flash"],
    tasks: {
      "vision.picture-qa": { pin: "xai:grok-4.7" },
      "llm.standard": { order: [["xai:grok-4.8", "xai:grok-4.7"], "anthropic:claude-opus-5"], exclude: ["openai:gpt-4o"] },
    },
  });
  assert.deepEqual(errors, []);
  assert.deepEqual(ids(planRoute("vision.picture-qa", {}, env({ config }))), ["xai:grok-4.7"]);
  assert.deepEqual(ids(planRoute("llm.standard", {}, env({ config }))), [
    "xai:grok-4.8", // cheaper inside the equal group
    "xai:grok-4.7",
    "anthropic:claude-opus-5",
    "anthropic:claude-opus-5-5", // built-in ranks follow as fallbacks
  ]);
});

test("config validation: bad entries are dropped with errors, the rest applies", () => {
  const { config, errors } = validateRoutesConfig({
    tasks: {
      "llm.standard": { pin: "xai:nope" },
      "no.such.task": { pin: "xai:grok-4.7" },
      "image.edit": { maxUsd: -1 },
      stt: { order: ["xai:stt"] },
    },
    disabled: ["made:up"],
    cooldown: { rateLimitSec: 5, authSec: "soon" },
    models: { "openai:x": { like: "xai:grok-4.7" } },
  });
  assert.equal(config.tasks["llm.standard"], undefined);
  assert.equal(config.tasks["image.edit"], undefined);
  assert.deepEqual(config.tasks.stt, { order: ["xai:stt"] });
  assert.equal(config.cooldown.rateLimitSec, 5);
  assert.equal(config.cooldown.authSec, 1800);
  assert.equal(errors.length, 6);
  assert.deepEqual(validateRoutesConfig([1, 2]).errors, ["config must be a JSON object"]);
});

test("config file: read at call time, re-read on change, invalid JSON → built-in defaults", async () => {
  const served = async () => {
    const r = await routeCall("llm.standard", {
      xai: async (m) => ok(m.id),
      anthropic: async (m) => ok(m.id),
    });
    return r.ok ? r.value : null;
  };
  assert.equal(await served(), "xai:grok-4.7");
  writeCfg({ tasks: { "llm.standard": { pin: "anthropic:claude-opus-5" } } });
  assert.equal(await served(), "anthropic:claude-opus-5");
  writeCfg("{ not json");
  assert.equal(await served(), "xai:grok-4.7");
  assert.match(routerStatus().configErrors[0], /not valid JSON/);
  fs.rmSync(cfgFile);
  assert.equal(await served(), "xai:grok-4.7");
  assert.deepEqual(routerStatus().configErrors, []);
});

test("config cooldown values apply", async () => {
  writeCfg({ cooldown: { rateLimitSec: 5 } });
  const ex = { xai: async () => httpFail(429, "x"), openai: async () => ok(1) };
  await routeCall("image.generate", ex);
  assert.ok(routerStatus().cooling[0].secondsLeft <= 5);
  clock += 6_000;
  assert.deepEqual(routerStatus().cooling, []);
});

// ---------------------------------------------------------------- classification + cost

test("HTTP classification", () => {
  assert.equal(httpFail(429).kind, "rate_limited");
  assert.equal(httpFail(429, "", { get: () => "12" }).retryAfterSec, 12);
  assert.equal(httpFail(401, '{"status":"quota_exceeded"}').kind, "rate_limited");
  assert.equal(httpFail(401, "invalid key").kind, "auth");
  assert.equal(httpFail(403).kind, "auth");
  assert.equal(httpFail(504).kind, "timeout");
  assert.equal(httpFail(400, "content moderation flagged").kind, "refused");
  assert.equal(httpFail(400, "bad field").kind, "error");
  assert.equal(thrownFail(Object.assign(new Error("x"), { name: "TimeoutError" })).kind, "timeout");
  assert.equal(thrownFail(Object.assign(new Error("x"), { status: 429 })).kind, "rate_limited");
  assert.equal(thrownFail(new Error("ECONNRESET")).kind, "error");
});

test("notes never carry a key", () => {
  const n = httpFail(401, "bad key xai-AbCdEfGhIjKlMnOpQrStUv123 and sk-ant-api03-zzzzzzzzzzzz").note;
  assert.ok(!/xai-AbC|sk-ant-api03/.test(n), n);
});

test("cost: xAI ticks and unit estimates", () => {
  assert.equal(xaiCost({ usage: { cost_in_usd_ticks: 4518500 } }), 0.00045185);
  assert.equal(xaiCost({}), undefined);
  assert.equal(estimateCost(MODELS["xai:grok-imagine-video-1.5"], { seconds: 12 }), 0.96);
  assert.equal(estimateCost(MODELS["elevenlabs:eleven_multilingual_v2"], { chars: 500 }), 0.04);
  assert.equal(Math.round(estimateCost(MODELS["xai:stt"], { seconds: 1800 }) * 1000) / 1000, 0.05);
  assert.equal(estimateCost(MODELS["xai:imagine-edit"], { images: 1 }), 0.02);
});
