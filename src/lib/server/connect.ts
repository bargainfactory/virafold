/**
 * Creator platform connections (OAuth 2.0) + real content delivery.
 *
 * X uses OAuth 2.0 + PKCE (S256) with refresh tokens; LinkedIn uses the
 * standard authorization-code flow; YouTube uses Google OAuth (offline access,
 * reusing the google-oauth app credentials unless dedicated ones are set);
 * TikTok uses its v2 OAuth with client_key semantics. Operator app credentials
 * come from the "publishing" integration; each creator connects their own
 * account, and tokens live per-user in platform_accounts.
 *
 * Delivery: text posts to X and LinkedIn, rendered video uploads to YouTube
 * (Shorts) and TikTok. Every successful delivery returns the platform-side id
 * so the metrics poller can read real performance back.
 */

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { resolveField } from "./integrations";
import {
  getPlatformAccount,
  upsertPlatformAccount,
  type PlatformAccount,
} from "./db";

export const CONNECTABLE = ["x", "linkedin", "youtube", "tiktok"] as const;
export type ConnectablePlatform = (typeof CONNECTABLE)[number];

const YOUTUBE_SCOPES = [
  "https://www.googleapis.com/auth/youtube.upload",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/youtube.force-ssl",
  // read-only reports (retention, watch time, traffic sources) for the viewer-data loop
  "https://www.googleapis.com/auth/yt-analytics.readonly",
];

const PLATFORM_NAME: Record<string, string> = {
  x: "X",
  linkedin: "LinkedIn",
  youtube: "YouTube",
  tiktok: "TikTok",
};

/** What to tell someone whose connection can no longer act for them. */
export const reconnectHint = (platform: string): string =>
  `reconnect ${PLATFORM_NAME[platform] ?? platform} under Settings → Connected accounts`;

declare global {
  // Films being read for an upload right now ("<email>|<clipId>"), shared by
  // the save button and the scheduler so the same film never goes up twice.
  var __virafoldUploads: Set<string> | undefined;
}

/** Claim a film for one upload. False = it is already on its way up. */
export function beginUpload(email: string, clipId: string): boolean {
  const set = (globalThis.__virafoldUploads ??= new Set<string>());
  const key = `${email.toLowerCase()}|${clipId}`;
  if (set.has(key)) return false;
  set.add(key);
  return true;
}

export function endUpload(email: string, clipId: string): void {
  globalThis.__virafoldUploads?.delete(`${email.toLowerCase()}|${clipId}`);
}

const BASE_URL = process.env.PUBLIC_BASE_URL || "https://virafold.ai";

export function redirectUri(platform: ConnectablePlatform): string {
  return `${BASE_URL}/api/connect/${platform}/callback`;
}

export function platformCreds(
  platform: ConnectablePlatform
): { clientId: string; clientSecret: string } | null {
  let clientId: string | null | undefined;
  let clientSecret: string | null | undefined;
  switch (platform) {
    case "x":
      clientId = resolveField("publishing", "xClientId");
      clientSecret = resolveField("publishing", "xClientSecret");
      break;
    case "linkedin":
      clientId = resolveField("publishing", "linkedinClientId");
      clientSecret = resolveField("publishing", "linkedinClientSecret");
      break;
    case "youtube":
      // Dedicated fields win; otherwise the Google login app works as-is once
      // the YouTube Data API is enabled on the same Google Cloud project.
      clientId =
        resolveField("publishing", "youtubeClientId") ||
        resolveField("google-oauth", "clientId");
      clientSecret =
        resolveField("publishing", "youtubeClientSecret") ||
        resolveField("google-oauth", "clientSecret");
      break;
    case "tiktok":
      clientId = resolveField("publishing", "tiktokClientKey");
      clientSecret = resolveField("publishing", "tiktokClientSecret");
      break;
  }
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

export function makeState(): string {
  return randomBytes(16).toString("hex");
}

export function makePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function authorizeUrl(
  platform: ConnectablePlatform,
  clientId: string,
  state: string,
  pkceChallenge?: string
): string {
  if (platform === "x") {
    const p = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri("x"),
      scope: "tweet.read tweet.write users.read offline.access",
      state,
      code_challenge: pkceChallenge ?? "",
      code_challenge_method: "S256",
    });
    return `https://twitter.com/i/oauth2/authorize?${p.toString()}`;
  }
  if (platform === "youtube") {
    const p = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri("youtube"),
      // youtube.upload covers uploading and thumbnails ONLY. Making a saved
      // video public (videos.update) and attaching a caption track
      // (captions.insert) both need youtube.force-ssl — without it "Publish"
      // was a guaranteed 403 and captions were never attached. Accounts
      // connected before this scope was requested must reconnect once.
      scope: YOUTUBE_SCOPES.join(" "),
      state,
      access_type: "offline",
      prompt: "consent",
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p.toString()}`;
  }
  if (platform === "tiktok") {
    const p = new URLSearchParams({
      client_key: clientId,
      response_type: "code",
      scope: "user.info.basic,video.publish",
      redirect_uri: redirectUri("tiktok"),
      state,
    });
    return `https://www.tiktok.com/v2/auth/authorize/?${p.toString()}`;
  }
  const p = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri("linkedin"),
    scope: "openid profile w_member_social",
    state,
  });
  return `https://www.linkedin.com/oauth/v2/authorization?${p.toString()}`;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  open_id?: string;
}

async function form(url: string, params: Record<string, string>, basicAuth?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
  };
  if (basicAuth) headers.Authorization = `Basic ${basicAuth}`;
  const resp = await fetch(url, {
    method: "POST",
    headers,
    body: new URLSearchParams(params).toString(),
  });
  if (!resp.ok) throw new Error(`${url} -> ${resp.status}: ${await resp.text()}`);
  return (await resp.json()) as TokenResponse;
}

/** Exchange the authorization code, fetch identity, persist the connection. */
export async function completeConnection(
  email: string,
  platform: ConnectablePlatform,
  code: string,
  pkceVerifier?: string
): Promise<{ handle: string | null }> {
  const creds = platformCreds(platform);
  if (!creds) throw new Error("publishing app not configured");

  if (platform === "x") {
    const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64");
    const tok = await form(
      "https://api.twitter.com/2/oauth2/token",
      {
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri("x"),
        code_verifier: pkceVerifier ?? "",
        client_id: creds.clientId,
      },
      basic
    );
    let externalId: string | null = null;
    let handle: string | null = null;
    try {
      const me = await fetch("https://api.twitter.com/2/users/me", {
        headers: { Authorization: `Bearer ${tok.access_token}` },
      }).then((r) => (r.ok ? r.json() : null));
      externalId = me?.data?.id ?? null;
      handle = me?.data?.username ? `@${me.data.username}` : null;
    } catch {
      /* identity is cosmetic; the connection still works */
    }
    upsertPlatformAccount(email, {
      platform: "x",
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? null,
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      externalId,
      handle,
    });
    return { handle };
  }

  if (platform === "youtube") {
    const tok = await form("https://oauth2.googleapis.com/token", {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri("youtube"),
      client_id: creds.clientId,
      client_secret: creds.clientSecret,
    });
    let externalId: string | null = null;
    let handle: string | null = null;
    try {
      const me = await fetch(
        "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
        { headers: { Authorization: `Bearer ${tok.access_token}` } }
      ).then((r) => (r.ok ? r.json() : null));
      externalId = me?.items?.[0]?.id ?? null;
      handle = me?.items?.[0]?.snippet?.title ?? null;
    } catch {
      /* identity is cosmetic */
    }
    upsertPlatformAccount(email, {
      platform: "youtube",
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? null,
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      externalId,
      handle,
    });
    return { handle };
  }

  if (platform === "tiktok") {
    const tok = await form("https://open.tiktokapis.com/v2/oauth/token/", {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri("tiktok"),
      client_key: creds.clientId,
      client_secret: creds.clientSecret,
    });
    let handle: string | null = null;
    try {
      const me = await fetch(
        "https://open.tiktokapis.com/v2/user/info/?fields=open_id,display_name",
        { headers: { Authorization: `Bearer ${tok.access_token}` } }
      ).then((r) => (r.ok ? r.json() : null));
      handle = me?.data?.user?.display_name ?? null;
    } catch {
      /* identity is cosmetic */
    }
    upsertPlatformAccount(email, {
      platform: "tiktok",
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? null,
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
      externalId: tok.open_id ?? null,
      handle,
    });
    return { handle };
  }

  const tok = await form("https://www.linkedin.com/oauth/v2/accessToken", {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri("linkedin"),
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
  });
  let externalId: string | null = null;
  let handle: string | null = null;
  try {
    const me = await fetch("https://api.linkedin.com/v2/userinfo", {
      headers: { Authorization: `Bearer ${tok.access_token}` },
    }).then((r) => (r.ok ? r.json() : null));
    externalId = me?.sub ?? null;
    handle = me?.name ?? null;
  } catch {
    /* identity is cosmetic */
  }
  upsertPlatformAccount(email, {
    platform: "linkedin",
    accessToken: tok.access_token,
    refreshToken: tok.refresh_token ?? null,
    expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
    externalId,
    handle,
  });
  return { handle };
}

/** Returns a currently-valid access token, refreshing where the platform
 *  supports it (X, YouTube, TikTok). */
export async function freshToken(
  email: string,
  acct: PlatformAccount
): Promise<string | null> {
  const r = await tokenOrProblem(email, acct);
  return r.ok ? r.token : null;
}

type TokenResult = { ok: true; token: string } | { ok: false; problem: string; dead: boolean };

/**
 * A valid access token, or WHY there is none — in words the person can act
 * on. "Reconnect the account" is only true when the platform refused the
 * refresh; a network blip is not a reason to send someone through sign-in.
 */
export async function tokenOrProblem(email: string, acct: PlatformAccount): Promise<TokenResult> {
  const stale = acct.expiresAt !== null && acct.expiresAt < Date.now() + 60_000;
  if (!stale) return { ok: true, token: acct.accessToken };
  const name = PLATFORM_NAME[acct.platform] ?? acct.platform;
  const gone: TokenResult = { ok: false, dead: true, problem: `${name} access has expired or was withdrawn — ${reconnectHint(acct.platform)}` };
  if (!acct.refreshToken) return gone;

  const platform = acct.platform as ConnectablePlatform;
  const creds = platformCreds(platform);
  if (!creds) return { ok: false, dead: true, problem: `${name} publishing is not set up on this site` };
  try {
    let tok: TokenResponse;
    if (platform === "x") {
      const basic = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString("base64");
      tok = await form(
        "https://api.twitter.com/2/oauth2/token",
        {
          grant_type: "refresh_token",
          refresh_token: acct.refreshToken,
          client_id: creds.clientId,
        },
        basic
      );
    } else if (platform === "youtube") {
      tok = await form("https://oauth2.googleapis.com/token", {
        grant_type: "refresh_token",
        refresh_token: acct.refreshToken,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
      });
    } else if (platform === "tiktok") {
      tok = await form("https://open.tiktokapis.com/v2/oauth/token/", {
        grant_type: "refresh_token",
        refresh_token: acct.refreshToken,
        client_key: creds.clientId,
        client_secret: creds.clientSecret,
      });
    } else {
      return gone; // LinkedIn tokens are not refreshable in this flow
    }
    upsertPlatformAccount(email, {
      ...acct,
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token ?? acct.refreshToken,
      expiresAt: tok.expires_in ? Date.now() + tok.expires_in * 1000 : null,
    });
    return { ok: true, token: tok.access_token };
  } catch (e) {
    // form() throws "<url> -> <status>: <body>" when the platform answered.
    // 400/401/403 there mean the refresh token itself is dead (revoked,
    // expired, app credentials changed); anything else — a rate limit, their
    // outage, our network — is worth simply trying again.
    return /-> (400|401|403):/.test(String(e))
      ? gone
      : { ok: false, dead: false, problem: `could not reach ${name} to renew the sign-in — try again in a minute` };
  }
}

/**
 * A Google API failure in words a person can act on. Before this, every
 * failure surfaced as a bare "YouTube init 403" — quota, a revoked grant, a
 * rejected title and a missing permission were indistinguishable.
 */
async function googleProblem(res: Response, doing: string): Promise<{ detail: string; reason: string }> {
  let reason = "";
  let message = "";
  try {
    const j = (await res.json()) as {
      error?: { message?: string; status?: string; errors?: { reason?: string }[] } | string;
      error_description?: string;
    };
    if (j.error && typeof j.error === "object") {
      reason = j.error.errors?.[0]?.reason ?? j.error.status ?? "";
      message = j.error.message ?? "";
    } else if (typeof j.error === "string") {
      reason = j.error;
      message = j.error_description ?? "";
    }
  } catch {
    /* not JSON — the status code is all there is */
  }
  const permission = `YouTube did not allow it: this connection lacks the needed permission — ${reconnectHint("youtube")} and accept every permission it asks for`;
  const quota = "YouTube's daily limit for this app is used up — it resets at midnight Pacific time, try again then";
  const known: Record<string, string> = {
    insufficientPermissions: permission,
    ACCESS_TOKEN_SCOPE_INSUFFICIENT: permission,
    PERMISSION_DENIED: permission,
    quotaExceeded: quota,
    dailyLimitExceeded: quota,
    rateLimitExceeded: "YouTube is asking this app to slow down — try again in a few minutes",
    uploadLimitExceeded: "YouTube says this channel has reached its upload limit for now — try again in 24 hours",
    youtubeSignupRequired: "this Google account has no YouTube channel yet — create the channel on youtube.com first",
    invalidTitle: "YouTube rejected the title — keep it under 100 characters, without < or >",
    invalidDescription: "YouTube rejected the description — it is too long or contains < or >",
    videoNotFound: "that video no longer exists on YouTube",
    authError: `YouTube no longer accepts this connection — ${reconnectHint("youtube")}`,
  };
  if (res.status === 401 && !known[reason]) {
    return { reason: reason || "unauthorized", detail: `YouTube no longer accepts this connection — ${reconnectHint("youtube")}` };
  }
  return {
    reason,
    detail: known[reason] ?? `${doing} failed (YouTube answered ${res.status}${message ? `: ${message.slice(0, 140)}` : ""})`,
  };
}

export interface DeliveryResult {
  ok: boolean;
  detail: string;
  externalId?: string;
  /** Why it failed, where the caller acts differently: the video is gone from
   *  the platform, the connection lacks a permission, or sign-in is dead. */
  code?: "not_found" | "permission" | "auth";
}

/**
 * Posts asset text to the creator's connected account. Returns null when no
 * usable connection exists (caller falls back to demo publish), otherwise a
 * success flag plus an error detail for honest notifications.
 */
export async function deliverPost(
  email: string,
  platform: string,
  text: string
): Promise<DeliveryResult | null> {
  const key = platform.toLowerCase() === "x" ? "x" : platform.toLowerCase();
  if (key !== "x" && key !== "linkedin") return null;
  const acct = getPlatformAccount(email, key);
  if (!acct) return null;
  const token = await freshToken(email, acct);
  if (!token) return { ok: false, detail: "token expired — reconnect the account" };

  try {
    if (key === "x") {
      const resp = await fetch("https://api.twitter.com/2/tweets", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ text: text.slice(0, 280) }),
      });
      if (resp.ok) {
        const data = await resp.json().catch(() => null);
        return { ok: true, detail: "posted to X", externalId: data?.data?.id ?? undefined };
      }
      return { ok: false, detail: `X API ${resp.status}` };
    }

    if (!acct.externalId) return { ok: false, detail: "missing LinkedIn member id — reconnect" };
    const resp = await fetch("https://api.linkedin.com/v2/ugcPosts", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "X-Restli-Protocol-Version": "2.0.0",
      },
      body: JSON.stringify({
        author: `urn:li:person:${acct.externalId}`,
        lifecycleState: "PUBLISHED",
        specificContent: {
          "com.linkedin.ugc.ShareContent": {
            shareCommentary: { text: text.slice(0, 2900) },
            shareMediaCategory: "NONE",
          },
        },
        visibility: { "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC" },
      }),
    });
    if (resp.ok) {
      return {
        ok: true,
        detail: "posted to LinkedIn",
        externalId: resp.headers.get("x-restli-id") ?? undefined,
      };
    }
    return { ok: false, detail: `LinkedIn API ${resp.status}` };
  } catch (e) {
    return { ok: false, detail: String(e).slice(0, 120) };
  }
}

/** A Buffer as a request body, without the full copy `new Uint8Array(buf)` makes. */
const asBody = (b: Buffer): BodyInit => b as unknown as BodyInit;

/** JPEG or PNG by content. The film thumbnails are JPEGs and used to be sent
 *  labelled image/png. */
function imageType(bytes: Buffer): string {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  return "application/octet-stream";
}

/** The YouTube account and a working token, or the reason there is none. */
async function youtubeToken(email: string): Promise<TokenResult> {
  const acct = getPlatformAccount(email, "youtube");
  if (!acct) return { ok: false, dead: true, problem: "YouTube is not connected — connect it under Settings → Connected accounts" };
  return tokenOrProblem(email, acct);
}

/**
 * Set a YouTube video's custom thumbnail (thumbnails.set — covered by the
 * youtube.upload scope). Note: YouTube requires a phone-verified channel for
 * custom thumbnails; an unverified channel gets a 403 here, which we surface
 * honestly.
 */
export async function setYouTubeThumbnail(
  email: string,
  videoId: string,
  image: Buffer
): Promise<{ ok: boolean; detail: string }> {
  const auth = await youtubeToken(email);
  if (!auth.ok) return { ok: false, detail: auth.problem };
  try {
    // uploadType=media on the documented upload host. Without it every
    // scheduled publish silently lost its thumbnail (found 2026-11-30: S1E02
    // and the four 29 Nov releases all showed a YouTube-picked frame; the
    // same request with uploadType=media was accepted at once).
    const res = await fetch(
      `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": imageType(image) },
        body: asBody(image),
        signal: AbortSignal.timeout(120_000),
      }
    );
    if (res.ok) return { ok: true, detail: "thumbnail set" };
    const why = await googleProblem(res, "setting the thumbnail");
    if (res.status === 403 && why.reason !== "insufficientPermissions") {
      return {
        ok: false,
        detail: "YouTube rejected the thumbnail — custom thumbnails need a phone-verified channel (youtube.com/verify)",
      };
    }
    return { ok: false, detail: why.detail };
  } catch {
    return { ok: false, detail: "could not reach YouTube" };
  }
}

/**
 * Flip a saved video's privacy (videos.update, part=status). This is how a
 * cloud-saved private upload gets published: one metadata call, instant, no
 * re-upload — and immune to upload failures at the scheduled moment.
 * Needs the youtube.force-ssl permission.
 */
export async function setYouTubeVideoPrivacy(
  email: string,
  videoId: string,
  privacyStatus: "public" | "private" | "unlisted"
): Promise<DeliveryResult> {
  const auth = await youtubeToken(email);
  // "auth" only when the connection itself is dead. A passing failure to
  // renew the sign-in carries no code, so callers simply try again later.
  if (!auth.ok) return { ok: false, detail: auth.problem, code: auth.dead ? "auth" : undefined };
  try {
    // part=status replaces the whole status, so carry the video's audience
    // over: hard-coding "not made for kids" here used to strip the kids flag
    // from every scheduled kids' video at the moment it went public.
    const status: { privacyStatus: string; selfDeclaredMadeForKids?: boolean } = { privacyStatus };
    try {
      const cur = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(videoId)}`,
        { headers: { Authorization: `Bearer ${auth.token}` }, signal: AbortSignal.timeout(20_000) }
      );
      if (cur.ok) {
        const s = ((await cur.json()) as { items?: { status?: { selfDeclaredMadeForKids?: boolean; madeForKids?: boolean } }[] })
          .items?.[0]?.status;
        const kids = s?.selfDeclaredMadeForKids ?? s?.madeForKids;
        if (typeof kids === "boolean") status.selfDeclaredMadeForKids = kids;
      }
    } catch {
      /* unknown audience: leave it out and YouTube keeps the channel's default */
    }
    const res = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
      method: "PUT",
      headers: { Authorization: `Bearer ${auth.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: videoId, status }),
      signal: AbortSignal.timeout(30_000),
    });
    if (res.ok) return { ok: true, detail: `video is now ${privacyStatus}`, externalId: videoId };
    const why = await googleProblem(res, "changing the video's visibility");
    return {
      ok: false,
      detail: why.detail,
      code:
        res.status === 404 || why.reason === "videoNotFound"
          ? "not_found"
          : why.reason === "insufficientPermissions" || why.reason === "ACCESS_TOKEN_SCOPE_INSUFFICIENT" || why.reason === "PERMISSION_DENIED"
            ? "permission"
            : res.status === 401
              ? "auth"
              : undefined,
    };
  } catch {
    return { ok: false, detail: "could not reach YouTube — try again in a minute" };
  }
}

/**
 * Upload an SRT caption track to a YouTube video (captions.insert, multipart).
 * Needs the youtube.force-ssl permission; connections made before that was
 * requested get a 403 until they reconnect — the caller reports it softly.
 */
export async function uploadYouTubeCaption(
  email: string,
  videoId: string,
  srt: Buffer,
  language = "en"
): Promise<{ ok: boolean; detail: string }> {
  const auth = await youtubeToken(email);
  if (!auth.ok) return { ok: false, detail: auth.problem };
  try {
    const meta = JSON.stringify({
      snippet: { videoId, language, name: "", isDraft: false },
    });
    const boundary = `vf-cap-${Date.now().toString(36)}`;
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
          `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`
      ),
      srt,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const res = await fetch(
      "https://uploads.googleapis.com/upload/youtube/v3/captions?part=snippet&uploadType=multipart",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${auth.token}`,
          "Content-Type": `multipart/related; boundary=${boundary}`,
        },
        body: asBody(body),
        signal: AbortSignal.timeout(120_000),
      }
    );
    if (res.ok) return { ok: true, detail: "captions uploaded" };
    return { ok: false, detail: (await googleProblem(res, "attaching the captions")).detail };
  } catch {
    return { ok: false, detail: "could not reach YouTube" };
  }
}

/** Resumable-upload chunk: must be a multiple of 256 KiB. 16 MiB keeps a
 *  feature film at a few dozen requests and the server's memory flat. */
const YT_CHUNK = 16 * 1024 * 1024;

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** YouTube refuses < and > anywhere in a title or description. */
const ytText = (s: string) => s.replace(/[<>]/g, " ").replace(/[ \t]{2,}/g, " ").trim();

/** Cut to a UTF-8 byte budget without splitting a character. */
function clipBytes(s: string, max: number): string {
  if (Buffer.byteLength(s, "utf8") <= max) return s;
  return Buffer.from(s, "utf8").subarray(0, max).toString("utf8").replace(/�+$/, "");
}

/** The Lamplight Bible stories ("The Lamp & The Thread"), made for children. */
export const isLamplight = (text: string): boolean =>
  /\blamplight\b|\bthe lamp\s*(?:&|and)\s*the thread\b/i.test(text);

/**
 * A Lamplight film is filed as "The Lamp & The Thread — S2E01: The Night JESUS
 * Was BORN". On YouTube a parent searches for the hero and the miracle, not
 * for a series they have never heard of — so the public title leads with the
 * episode's own title and names the audience: "The Night JESUS Was BORN |
 * Bible Stories for Kids". Any other title passes through unchanged.
 */
export function lamplightYtTitle(title: string): string {
  const m = /^\s*the lamp\s*(?:&|and)\s*the thread\s*[—–-]\s*(?:S\d+\s*E\d+\s*[:.—–-]\s*)?(.+?)\s*$/i.exec(title);
  if (!m || m[1].includes("|")) return title;
  const out = `${m[1]} | Bible Stories for Kids`;
  // The series name goes last, where the channels this genre is led by put
  // theirs: the story sells the click, the series name builds recognition.
  const withSeries = `${out} | The Lamp & The Thread`;
  if (withSeries.length <= 100) return withSeries;
  return out.length <= 100 ? out : title;
}

/** The audience the creator set for their whole channel, if any. */
async function channelMadeForKids(token: string): Promise<boolean | undefined> {
  try {
    const res = await fetch("https://www.googleapis.com/youtube/v3/channels?part=status&mine=true", {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return undefined;
    const s = ((await res.json()) as { items?: { status?: { madeForKids?: boolean; selfDeclaredMadeForKids?: boolean } }[] })
      .items?.[0]?.status;
    const kids = s?.selfDeclaredMadeForKids ?? s?.madeForKids;
    return typeof kids === "boolean" ? kids : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Send one film to YouTube with the resumable protocol, a chunk at a time
 * straight from disk.
 *
 * The old version read the whole file into memory, copied it, and sent it in
 * one request: a 500 MB film held a gigabyte on a 2 GB server, and any
 * network hiccup anywhere in the upload threw the whole thing away. Here the
 * memory is one chunk, a failed chunk is retried, and after an interruption
 * YouTube is asked how much it has and the upload carries on from there.
 */
async function uploadToYouTube(
  token: string,
  filePath: string,
  meta: {
    title: string;
    description: string;
    privacyStatus: "public" | "private" | "unlisted";
    isShort: boolean;
    /** Overrides the automatic audience choice when set. */
    madeForKids?: boolean;
  }
): Promise<DeliveryResult> {
  let fd: number;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return { ok: false, detail: "the video file is missing on the server" };
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size === 0) return { ok: false, detail: "the video file is empty" };

    const clean = lamplightYtTitle(ytText(meta.title) || "Untitled");
    const ytTitle = !meta.isShort
      ? clean.slice(0, 100)
      : /#shorts/i.test(clean)
        ? clean.slice(0, 100)
        : `${clean.slice(0, 90)} #Shorts`;
    // Audience (COPPA): the Lamplight Bible stories are made for kids; every
    // other film follows the audience the creator set on their own channel
    // (YouTube Studio → Settings → Channel → Advanced), "not for kids" if unset.
    const lamplight = isLamplight(`${meta.title}\n${meta.description}`);
    const madeForKids = meta.madeForKids ?? (lamplight ? true : (await channelMadeForKids(token)) ?? false);
    const init = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "video/mp4",
          "X-Upload-Content-Length": String(size),
        },
        body: JSON.stringify({
          snippet: {
            title: ytTitle,
            description: clipBytes(ytText(meta.description), 4900),
            // 27 = Education (the Lamplight Bible stories), 22 = People & Blogs.
            categoryId: lamplight ? "27" : "22",
          },
          status: { privacyStatus: meta.privacyStatus, selfDeclaredMadeForKids: madeForKids },
        }),
        signal: AbortSignal.timeout(60_000),
      }
    );
    if (!init.ok) return { ok: false, detail: (await googleProblem(init, "starting the upload")).detail };
    const uploadUrl = init.headers.get("location");
    if (!uploadUrl) return { ok: false, detail: "YouTube gave no upload address — try again" };

    const done = async (res: Response): Promise<DeliveryResult> => {
      const data = (await res.json().catch(() => null)) as { id?: string } | null;
      if (!data?.id) {
        // The film is on YouTube but we do not know its id: saying "failed"
        // here would invite a retry and a duplicate.
        return {
          ok: false,
          detail:
            "YouTube took the video but did not confirm its id — look in YouTube Studio before trying again, a second try would upload a duplicate",
        };
      }
      return {
        ok: true,
        externalId: data.id,
        detail:
          meta.privacyStatus === "public"
            ? meta.isShort
              ? "uploaded to YouTube as a Short"
              : "uploaded to YouTube"
            : `saved to YouTube (${meta.privacyStatus} — not published)`,
      };
    };
    /** Where YouTube wants the next byte: "Range: bytes=0-N" → N + 1. */
    const received = (res: Response): number => {
      const m = (res.headers.get("range") ?? "").match(/bytes=0-(\d+)/);
      return m ? Number(m[1]) + 1 : 0;
    };

    const chunk = Buffer.allocUnsafe(Math.min(YT_CHUNK, size));
    let offset = 0;
    let failures = 0;
    // When the LAST piece went out and no answer came back, YouTube may hold
    // the whole film: from then on "it failed" is not known — until YouTube
    // itself says "send more" (308), which settles that it does not.
    let maybeComplete = false;
    const dropped: DeliveryResult = { ok: false, detail: "YouTube kept dropping the upload — try again later" };
    const unconfirmed: DeliveryResult = {
      ok: false,
      detail:
        "YouTube received the whole video but did not confirm it — look in YouTube Studio before trying again, a second try would upload a duplicate",
    };
    while (offset < size) {
      const len = Math.min(YT_CHUNK, size - offset);
      const isLast = offset + len >= size;
      if (fs.readSync(fd, chunk, 0, len, offset) !== len) {
        return { ok: false, detail: "the video file changed while it was being uploaded — try again" };
      }
      let res: Response | null = null;
      try {
        res = await fetch(uploadUrl, {
          method: "PUT",
          headers: {
            "Content-Type": "video/mp4",
            "Content-Range": `bytes ${offset}-${offset + len - 1}/${size}`,
          },
          body: asBody(len === chunk.length ? chunk : chunk.subarray(0, len)),
          // 308 is YouTube's "got it, send more" — never a redirect to follow.
          redirect: "manual",
          signal: AbortSignal.timeout(15 * 60_000),
        });
      } catch {
        res = null; // dropped connection or timeout — resumed below
      }
      if (res && (res.status === 200 || res.status === 201)) return done(res);
      if (res && res.status === 308) {
        maybeComplete = false;
        const next = Math.min(received(res), size);
        // Normally exactly offset + len; if YouTube kept less, resend from there.
        if (next > offset) {
          failures = 0;
          offset = next;
          continue;
        }
        // "Send more" without having kept anything new: that is not progress,
        // and an endless run of them must not hold the scheduler forever.
        offset = next;
        if (++failures > 7) return dropped;
        await pause(Math.min(60_000, 2000 * 2 ** (failures - 1)));
        continue;
      }
      if (res && res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
        return { ok: false, detail: (await googleProblem(res, "the upload")).detail };
      }
      // A hiccup (network, 5xx, 429): wait, ask how much arrived, carry on.
      if (isLast && (!res || res.status >= 500)) maybeComplete = true;
      failures++;
      await pause(Math.min(60_000, 2000 * 2 ** (failures - 1)));
      try {
        const ask = await fetch(uploadUrl, {
          method: "PUT",
          headers: { "Content-Range": `bytes */${size}` },
          redirect: "manual",
          signal: AbortSignal.timeout(60_000),
        });
        if (ask.status === 200 || ask.status === 201) return done(ask);
        if (ask.status === 308) {
          maybeComplete = false;
          offset = Math.min(received(ask), size);
        } else if (ask.status === 404 || ask.status === 410) {
          return maybeComplete
            ? unconfirmed
            : { ok: false, detail: "YouTube closed the upload before it finished — try again" };
        }
      } catch {
        /* still unreachable — the same chunk is tried again after the next pause */
      }
      // Giving up is decided only now, after YouTube was asked what it has.
      if (failures > 7) return maybeComplete ? unconfirmed : dropped;
    }
    // Every byte was acknowledged but no finished video came back: ask once.
    try {
      const ask = await fetch(uploadUrl, {
        method: "PUT",
        headers: { "Content-Range": `bytes */${size}` },
        redirect: "manual",
        signal: AbortSignal.timeout(60_000),
      });
      if (ask.status === 200 || ask.status === 201) return done(ask);
    } catch {
      /* reported below */
    }
    return unconfirmed;
  } catch (e) {
    return { ok: false, detail: `could not reach YouTube (${String(e instanceof Error ? e.message : e).slice(0, 80)})` };
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
  }
}

/**
 * Uploads a rendered clip to the creator's connected video platform.
 * YouTube: resumable upload (tagged #Shorts only when `isShort`). TikTok: v2
 * direct post — uploaded as private (SELF_ONLY) because TikTok only allows
 * public posting for audited apps; the creator flips it public in the TikTok
 * app. Returns null when the platform has no connection at all.
 */
export async function deliverVideo(
  email: string,
  platform: string,
  filePath: string,
  title: string,
  description: string,
  /** false for long-form (ambient loops) — no #Shorts tag. */
  isShort = true,
  /** "private" saves the video to the channel WITHOUT publishing it — the
   *  cloud-save feature. Publishing later is a one-call privacy flip
   *  (setYouTubeVideoPrivacy), instant instead of a re-upload. YouTube only;
   *  TikTok ignores it. */
  privacyStatus: "public" | "private" | "unlisted" = "public"
): Promise<DeliveryResult | null> {
  const key = platform.toLowerCase();
  if (key !== "youtube" && key !== "tiktok") return null;
  const acct = getPlatformAccount(email, key);
  if (!acct) return null;
  const auth = await tokenOrProblem(email, acct);
  if (!auth.ok) return { ok: false, detail: auth.problem };
  const token = auth.token;

  if (key === "youtube") {
    return uploadToYouTube(token, filePath, { title, description, privacyStatus, isShort });
  }

  let bytes: Buffer;
  try {
    bytes = fs.readFileSync(filePath);
  } catch {
    return { ok: false, detail: "rendered clip file is missing on disk" };
  }

  try {
    // TikTok direct post (v2). Unaudited apps may only create SELF_ONLY posts.
    const init = await fetch("https://open.tiktokapis.com/v2/post/publish/video/init/", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        post_info: { title: title.slice(0, 150), privacy_level: "SELF_ONLY" },
        source_info: {
          source: "FILE_UPLOAD",
          video_size: bytes.length,
          chunk_size: bytes.length,
          total_chunk_count: 1,
        },
      }),
    });
    if (!init.ok) return { ok: false, detail: `TikTok init ${init.status}` };
    const initData = await init.json().catch(() => null);
    const uploadUrl: string | undefined = initData?.data?.upload_url;
    const publishId: string | undefined = initData?.data?.publish_id;
    if (!uploadUrl) return { ok: false, detail: "TikTok gave no upload URL" };
    const up = await fetch(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
      },
      body: new Uint8Array(bytes),
    });
    if (!up.ok) return { ok: false, detail: `TikTok upload ${up.status}` };
    return {
      ok: true,
      detail: "uploaded to TikTok (as private — approve it in the TikTok app)",
      externalId: publishId,
    };
  } catch (e) {
    return { ok: false, detail: String(e).slice(0, 120) };
  }
}
