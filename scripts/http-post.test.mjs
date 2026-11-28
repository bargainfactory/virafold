// Unit tests for src/lib/server/http-post.ts — the LLM chat call's one deadline
// (build 44): no hidden 300 s undici timer, a socket that dies before any reply
// is sent once more, a deadline that passes is never retried.
// Run: node --test scripts/http-post.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const { postJson } = await import(pathToFileURL(path.resolve(import.meta.dirname, "../src/lib/server/http-post.ts")).href);

async function server(handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${s.address().port}/v1/chat/completions`, close: () => new Promise((r) => s.close(r)), s };
}

test("a reply comes back whole, with its status and headers", async () => {
  let body = "";
  const srv = await server((req, res) => {
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      res.writeHead(200, { "Content-Type": "application/json", "Retry-After": "7" });
      res.end(JSON.stringify({ choices: [{ message: { content: "{}" } }] }));
    });
  });
  const r = await postJson(srv.url, { "Content-Type": "application/json" }, JSON.stringify({ a: 1 }), { deadlineMs: 5000 });
  assert.equal(r.status, 200);
  assert.equal(r.retried, false);
  assert.equal(r.headers.get("retry-after"), "7");
  assert.equal(JSON.parse(r.text).choices[0].message.content, "{}");
  assert.equal(body, '{"a":1}');
  await srv.close();
});

test("a packed (gzip / br) and chunked reply is unpacked like fetch did", async () => {
  const zlib = await import("node:zlib");
  const json = JSON.stringify({ choices: [{ message: { content: "{\"long\":\"" + "x".repeat(50_000) + "\"}" } }] });
  const srv = await server((req, res) => {
    const br = req.url.endsWith("br");
    res.writeHead(200, { "Content-Type": "application/json", "Content-Encoding": br ? "br" : "gzip", "Transfer-Encoding": "chunked" });
    const packed = br ? zlib.brotliCompressSync(json) : zlib.gzipSync(json);
    res.write(packed.subarray(0, 100));
    setTimeout(() => res.end(packed.subarray(100)), 50);
  });
  for (const tail of ["gz", "br"]) {
    const r = await postJson(`${srv.url}?${tail}`, {}, "{}", { deadlineMs: 5000 });
    assert.equal(r.text, json, tail);
  }
  await srv.close();
});

test("a slow reply inside the deadline is waited for (no hidden timer)", async () => {
  const srv = await server((req, res) => setTimeout(() => res.end("{\"ok\":true}"), 600));
  const r = await postJson(srv.url, {}, "{}", { deadlineMs: 3000 });
  assert.equal(r.text, '{"ok":true}');
  await srv.close();
});

test("a passed deadline rejects as a TimeoutError and is NOT retried", async () => {
  let calls = 0;
  const srv = await server(() => { calls++; /* never answers */ });
  const t0 = Date.now();
  await assert.rejects(postJson(srv.url, {}, "{}", { deadlineMs: 300 }), (e) => e.name === "TimeoutError");
  assert.ok(Date.now() - t0 < 2000);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(calls, 1, "sent once");
  srv.s.closeAllConnections?.();
  await srv.close();
});

test("a deadline that passes mid-reply is still a TimeoutError", async () => {
  const srv = await server((req, res) => { res.writeHead(200); res.write("{\"partial\":"); });
  await assert.rejects(postJson(srv.url, {}, "{}", { deadlineMs: 300 }), (e) => e.name === "TimeoutError");
  srv.s.closeAllConnections?.();
  await srv.close();
});

test("a socket that dies before any reply is sent once more", async () => {
  let calls = 0;
  const srv = await server((req, res) => {
    calls++;
    if (calls === 1) return req.socket.destroy(); // reset before any reply
    res.end("{\"second\":true}");
  });
  const r = await postJson(srv.url, {}, "{}", { deadlineMs: 3000 });
  assert.equal(r.retried, true);
  assert.equal(calls, 2);
  assert.equal(r.text, '{"second":true}');
  await srv.close();
});

test("an HTTP error is returned as it is, never retried", async () => {
  let calls = 0;
  const srv = await server((req, res) => { calls++; res.writeHead(500); res.end("boom"); });
  const r = await postJson(srv.url, {}, "{}", { deadlineMs: 3000 });
  assert.equal(r.status, 500);
  assert.equal(r.text, "boom");
  assert.equal(calls, 1);
  await srv.close();
});
