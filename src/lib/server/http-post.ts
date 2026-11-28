/**
 * One JSON POST with ONE deadline for the whole exchange (build 44).
 *
 * Global fetch runs on undici, whose own 300 s headers timeout killed slow
 * LLM replies before any deadline of ours could matter: S1E05's re-render lost
 * its story cast to it (successful cast calls take 55–259 s). node:http has no
 * such hidden timer, so the deadline here is the only one. A socket that
 * fails BEFORE any response (reset, refused, DNS) is tried once more — that
 * request never reached a model and costs nothing; a deadline that passes is
 * never retried (the provider may already be generating, and billing).
 *
 * Plain TypeScript with node: imports only (the unit tests import this file).
 */
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";

// fetch asked for gzip/deflate/br and unpacked it; node:http asks for nothing
// (identity) — but a body that comes back packed anyway is unpacked here.
function unpack(body: Buffer, encoding: string | undefined): Buffer {
  const e = (encoding ?? "").trim().toLowerCase();
  if (!e || e === "identity") return body;
  if (e === "gzip" || e === "x-gzip") return zlib.gunzipSync(body);
  if (e === "deflate") return zlib.inflateSync(body);
  if (e === "br") return zlib.brotliDecompressSync(body);
  return body;
}

export interface PostReply {
  status: number;
  /** Response headers, with the `get` the model router's httpFail reads. */
  headers: { get(name: string): string | null };
  text: string;
  /** The first attempt died on its socket before any response and was sent again. */
  retried: boolean;
}

const RETRYABLE = /ECONNRESET|ECONNREFUSED|EPIPE|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|socket hang up/i;

function attempt(url: string, headers: Record<string, string>, body: string, deadlineMs: number): Promise<Omit<PostReply, "retried">> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "http:" ? http : https;
    let responded = false;
    let timedOut = false;
    let settled = false;
    const done = (f: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      f();
    };
    const timeoutError = () => {
      const e = new Error(`no complete reply in ${Number((deadlineMs / 1000).toFixed(1))} s`);
      e.name = "TimeoutError";
      return e;
    };
    const req = mod.request(
      u,
      { method: "POST", headers: { ...headers, "Content-Length": String(Buffer.byteLength(body)) } },
      (res) => {
        responded = true;
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          done(() => {
            let packed: Buffer;
            try {
              packed = unpack(Buffer.concat(chunks), res.headers["content-encoding"] as string | undefined);
            } catch (e) {
              reject(e);
              return;
            }
            resolve({
              status: res.statusCode ?? 0,
              headers: {
                get: (name: string) => {
                  const v = res.headers[name.toLowerCase()];
                  return v === undefined ? null : Array.isArray(v) ? v.join(", ") : String(v);
                },
              },
              text: packed.toString("utf8"),
            });
          })
        );
        res.on("error", (e) => done(() => reject(timedOut ? timeoutError() : e)));
        res.on("aborted", () => done(() => reject(timedOut ? timeoutError() : new Error("socket hang up (reply cut off)"))));
      }
    );
    const timer = setTimeout(() => {
      timedOut = true;
      req.destroy(timeoutError());
    }, deadlineMs);
    req.on("error", (e: Error & { beforeResponse?: boolean }) => {
      if (timedOut) return done(() => reject(timeoutError()));
      e.beforeResponse = !responded;
      done(() => reject(e));
    });
    req.end(body);
  });
}

/** POST `body` (JSON text); resolves with any HTTP status, rejects on a deadline (name "TimeoutError") or a network failure. */
export async function postJson(
  url: string,
  headers: Record<string, string>,
  body: string,
  o: { deadlineMs: number }
): Promise<PostReply> {
  try {
    return { ...(await attempt(url, headers, body, o.deadlineMs)), retried: false };
  } catch (e) {
    const err = e as Error & { beforeResponse?: boolean; code?: string };
    if (err.name === "TimeoutError" || !err.beforeResponse || !RETRYABLE.test(`${err.code ?? ""} ${err.message ?? ""}`)) throw e;
    return { ...(await attempt(url, headers, body, o.deadlineMs)), retried: true };
  }
}
