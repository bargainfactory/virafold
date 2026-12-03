/**
 * In-process background engine, started once per server via instrumentation.ts:
 *
 * - every tick (1 min): deliver due scheduled posts (text AND rendered clips)
 *   and re-kick the clip render worker
 * - every 6 h: pull real post metrics back from X and YouTube for every
 *   delivered post — the flywheel that feeds exemplar-driven generation
 *   without anyone typing numbers in — and settle A/B hook tests
 * - Mondays: send each active creator their weekly operator brief
 *
 * Scheduled times are stored as absolute instants (ISO-8601, "Z") — the
 * browser converts the person's local pick before sending. Rows written by
 * older pages have no zone and keep their old meaning (the server's local
 * time). The tick is coarse (once a minute) by design. A VIDEO post is only
 * ever marked published when the platform took it; a text post without a
 * connected account still performs the demo-mode publish of the manual button.
 */

import path from "node:path";
import {
  abGroupStats,
  cancelPendingClipPosts,
  claimScheduledPost,
  consumeSavedPost,
  createScheduledPost,
  expireTrials,
  getAsset,
  getDb,
  getClip,
  getSavedPost,
  getPlatformAccount,
  getScheduledPost,
  insertAudit,
  insertNotification,
  listAllScheduledPending,
  listPostsNeedingVerify,
  listPublishedWithExternalId,
  listScheduledPosts,
  listRevenue,
  listUsersDueBrief,
  markAbGroupDecided,
  recoverPublishingPosts,
  releasePublishingPost,
  requeueStuckRenders,
  requeueStuckRestorations,
  requeueStuckSideJobs,
  setLastBriefAt,
  setPostVerified,
  settlePublishingPost,
  topPerformers,
  upsertPostMetrics,
  type ScheduledPost,
} from "./db";
import { beginUpload, deliverPost, deliverVideo, endUpload, freshToken } from "./connect";
import { filmIsBeingEdited } from "./film-edit";
import { kickRenderWorker } from "./render";
import { kickSiteAuditWorker } from "./site-audit";
import { kickRestoreWorker } from "./restore";
import { kickSideJobWorker } from "./side-jobs";
import { sweepStaleParts } from "./finish/sharpen-core";
import "./finish";
import { sendEmail, emailConfigured } from "./email";
import { resolveField } from "./integrations";

const TICK_MS = 60 * 1000;
// Evergreen assets are re-queued this long after each automatic publish.
const RECYCLE_DAYS = 14;
const METRICS_EVERY_TICKS = 360; // 6 hours
const BRIEF_CHECK_EVERY_TICKS = 60; // hourly

declare global {
  // Survives Next.js dev-mode module reloads so only one interval ever runs.
  var __virafoldSchedulerStarted: boolean | undefined;
  // True while a publishing pass is still delivering (uploads take minutes).
  var __virafoldPublishing: boolean | undefined;
}

/**
 * One publishing pass. At most one runs at a time: an upload takes minutes and
 * the tick fires every minute, so without the guard the next tick found the
 * same post still "scheduled" and uploaded the film again — and again.
 */
export async function publishDuePosts(): Promise<number> {
  if (globalThis.__virafoldPublishing) return 0;
  globalThis.__virafoldPublishing = true;
  try {
    return await publishDuePostsOnce();
  } finally {
    globalThis.__virafoldPublishing = false;
  }
}

type DuePost = ScheduledPost & { userEmail: string };

/** When the saved-copy switch first failed for a reason that may pass
 *  (post id → time). The 15 minutes of patience count from THAT moment, not
 *  from the post's due time: a post that reached its turn late (a long upload
 *  ahead of it, a deploy) used to be failed on its very first attempt. */
const switchRetrySince = new Map<string, number>();

/** A video post that did NOT reach the platform: closed as failed, with the
 *  reason, and the person is told — never reported as published. */
function failClipPost(post: DuePost, why: string): void {
  settlePublishingPost(post.id, { status: "failed", note: why });
  insertNotification(post.userEmail, {
    id: `n-${crypto.randomUUID()}`,
    title: "Scheduled Post Was Not Delivered",
    message: `"${post.assetName}" did NOT go out to ${post.platform}: ${why}. Fix that, then schedule it again.`,
    time: "Just now",
    read: false,
    type: "warning",
  });
}

/**
 * Deliver one video post that this pass has already taken (status
 * 'publishing'). Every way out settles it: published, failed with the reason,
 * or handed back to the queue for a later tick.
 */
async function deliverClipPost(post: DuePost, now: number): Promise<{ externalId?: string; note: string } | null> {
  const clipId = post.clipId!;
  const clip = getClip(post.userEmail, clipId);
  // DRAFT-CUT: the last gate — a draft cut is never delivered, whatever queued it.
  if (clip?.draft === 1) {
    failClipPost(post, "this video is a draft cut, which is for review only — render the full film and schedule that");
    return null;
  }
  // A film saved privately on YouTube goes public by switching THAT video —
  // the one the owner has seen (and maybe dressed) in YouTube Studio. It needs
  // no file here, so it is tried first, even for a film whose file has since
  // passed its storage limit.
  const saved = post.platform === "YouTube" ? getSavedPost(post.userEmail, clipId, "YouTube") : null;
  if (saved?.externalId) {
    if (!beginUpload(post.userEmail, clipId)) {
      releasePublishingPost(post.id); // the save button is working on it: next tick
      return null;
    }
    try {
      const { setYouTubeVideoPrivacy } = await import("./connect");
      const flip = await setYouTubeVideoPrivacy(post.userEmail, saved.externalId, "public");
      if (flip.ok) {
        switchRetrySince.delete(post.id);
        consumeSavedPost(post.userEmail, clipId, "YouTube");
        // It is live: another post still waiting to publish this film to
        // YouTube would upload it a second time.
        cancelPendingClipPosts(post.userEmail, clipId, "YouTube");
        return { externalId: saved.externalId, note: ` ${flip.detail}.` };
      }
      if (flip.code !== "not_found") {
        // Uploading the film again instead would put a SECOND copy on the
        // channel and publish one the owner never looked at. So: no upload.
        const since = switchRetrySince.get(post.id) ?? now;
        if (!flip.code && now - since < 15 * 60 * 1000) {
          switchRetrySince.set(post.id, since);
          releasePublishingPost(post.id); // YouTube unreachable just now: try the switch again next tick
          return null;
        }
        switchRetrySince.delete(post.id);
        failClipPost(
          post,
          `${flip.detail}. The video is still saved privately on your channel — once that is sorted out, press Publish on its card`
        );
        return null;
      }
      // not_found: the saved video was deleted in YouTube Studio. The save
      // points at nothing; retire it and upload the film fresh, below.
      switchRetrySince.delete(post.id);
      consumeSavedPost(post.userEmail, clipId, "YouTube");
    } finally {
      endUpload(post.userEmail, clipId);
    }
  }

  if (!clip) {
    failClipPost(post, "the video was deleted before its publish time");
    return null;
  }
  if (clip.status === "queued" || clip.status === "rendering") {
    // Not rendered yet — push the slot 10 minutes and let it retry.
    releasePublishingPost(post.id, new Date(now + 10 * 60 * 1000).toISOString());
    return null;
  }
  if (clip.status !== "ready" || !clip.outputPath) {
    // The old code pushed these 10 minutes at a time, forever.
    failClipPost(
      post,
      "the video is not available any more (its render failed, or its file passed the 30-day storage limit) — render it again"
    );
    return null;
  }
  // Never read a film that is being rebuilt, and never upload one that is
  // already on its way up (the Save to YouTube button): next tick.
  if (filmIsBeingEdited(clip.id) || !beginUpload(post.userEmail, clip.id)) {
    releasePublishingPost(post.id);
    return null;
  }
  let result: Awaited<ReturnType<typeof deliverVideo>> = null;
  try {
    // #Shorts only below YouTube's 3-minute line — long-form episodes and
    // ambient loops publish as regular videos.
    const abs = path.join(process.cwd(), clip.outputPath);
    let isShort = clip.kind !== "ambient";
    if (isShort) {
      const { probeDuration } = await import("./render");
      const dur = await probeDuration(abs).catch(() => null);
      if (dur && dur > 178) isShort = false;
    }
    result = await deliverVideo(post.userEmail, post.platform, abs, clip.title, clip.reason, isShort);
  } finally {
    endUpload(post.userEmail, clip.id);
  }

  if (!result) {
    failClipPost(
      post,
      `your ${post.platform} account is not connected — connect it under Settings → Connected accounts`
    );
    return null;
  }
  if (!result.ok) {
    failClipPost(post, result.detail);
    return null;
  }
  const externalId = result.externalId;
  // What did not come through with the video. The video is published either
  // way; these are said in the "published" notification and kept in the log,
  // because a thumbnail lost in silence went unnoticed for a week.
  const missed: string[] = [];
  // Default thumbnail: the film's own, set right after a successful
  // YouTube upload (a Lab pick / A-B test overrides it).
  if (externalId && post.platform === "YouTube" && clip.thumbPath) {
    try {
      const fsx = await import("node:fs");
      const { setYouTubeThumbnail } = await import("./connect");
      const img = fsx.readFileSync(path.join(process.cwd(), clip.thumbPath));
      const r = await setYouTubeThumbnail(post.userEmail, externalId, img);
      if (!r.ok) missed.push(`the thumbnail was not set (${r.detail}) — upload it in YouTube Studio`);
    } catch (e) {
      missed.push("the thumbnail was not set (its file could not be read) — upload it in YouTube Studio");
      console.error(`[schedule] thumbnail for ${post.id}:`, e);
    }
  }
  // Closed captions: films persist a captions.srt sidecar next to
  // their edit plan — uploaded as a real caption track (searchable,
  // toggleable, auto-translatable) alongside the burned-in captions.
  if (externalId && post.platform === "YouTube") {
    try {
      const fsx = await import("node:fs");
      const { planDirFor } = await import("./render");
      const srtPath = path.join(planDirFor(clip.id), "captions.srt");
      if (fsx.existsSync(srtPath)) {
        const { uploadYouTubeCaption } = await import("./connect");
        const r = await uploadYouTubeCaption(post.userEmail, externalId, fsx.readFileSync(srtPath), clip.lang || "en");
        if (!r.ok) missed.push(`the caption track was not attached (${r.detail}) — the burned-in captions are in the video`);
      }
    } catch (e) {
      console.error(`[schedule] captions for ${post.id}:`, e);
    }
  }
  if (missed.length) console.error(`[schedule] ${post.id} published to ${post.platform} ${externalId ?? ""} but: ${missed.join("; ")}`);
  const extra = missed.length ? ` But ${missed.join("; and ")}.` : "";
  return { externalId, note: ` ${result.detail}.${extra}` };
}

async function publishDuePostsOnce(): Promise<number> {
  let published = 0;
  for (const listed of listAllScheduledPending()) {
    const now = Date.now();
    const due = new Date(listed.scheduledAt).getTime();
    if (Number.isNaN(due) || due > now) continue;
    // The list was read at the start of the pass; an earlier post in it may
    // have taken minutes to upload. Take THIS post only if it is still
    // waiting — cancelled, moved or already-published posts are left alone —
    // and from here on it shows as "publishing" and cannot be changed.
    if (!claimScheduledPost(listed.id)) continue;
    // ...and deliver what the post says NOW: it may have been moved to another
    // time or platform since the list was read (it was still "scheduled", so
    // the change was accepted). Moved into the future: hand it back.
    const fresh = getScheduledPost(listed.userEmail, listed.id);
    if (!fresh) continue;
    const post: DuePost = { ...fresh, userEmail: listed.userEmail };
    const freshDue = new Date(post.scheduledAt).getTime();
    if (Number.isNaN(freshDue) || freshDue > now) {
      releasePublishingPost(post.id);
      continue;
    }

    let deliveryNote = "";
    let externalId: string | undefined;

    try {
      if (post.clipId) {
        const done = await deliverClipPost(post, now);
        if (!done) continue; // settled inside: failed, or handed back for a later tick
        deliveryNote = done.note;
        externalId = done.externalId;
      } else {
        // Text post: real delivery when the creator has connected this platform;
        // demo-mode publish (status only) otherwise — same contract as the
        // manual button.
        const asset = getAsset(post.userEmail, post.assetId);
        if (asset?.content) {
          const result = await deliverPost(post.userEmail, post.platform, asset.content);
          if (result) {
            deliveryNote = result.ok
              ? ` Delivered to your connected account (${result.detail}).`
              : ` Delivery to your connected account failed (${result.detail}) — marked published locally.`;
            externalId = result.externalId;
          }
        }
      }
    } catch (e) {
      // Nothing may leave a post stuck in "publishing".
      if (post.clipId) {
        failClipPost(post, `something went wrong on this site while delivering it (${String(e instanceof Error ? e.message : e).slice(0, 120)}) — check ${post.platform} before scheduling it again`);
      } else {
        releasePublishingPost(post.id, new Date(Date.now() + 10 * 60 * 1000).toISOString());
      }
      continue;
    }

    // Nothing more is said or done for a post this pass did not settle itself.
    if (!settlePublishingPost(post.id, { status: "published", externalId })) continue;
    insertNotification(post.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "Scheduled Post Published",
      message: `"${post.assetName}" went out to ${post.platform} as scheduled.${deliveryNote}`,
      time: "Just now",
      read: false,
      // Published, but something that should have come with it did not.
      type: deliveryNote.includes(" But ") ? "warning" : "success",
    });
    published++;

    // Evergreen recycling: top content goes back in the queue automatically.
    const asset = post.clipId ? null : getAsset(post.userEmail, post.assetId);
    if (asset?.evergreen) {
      const next = new Date(now + RECYCLE_DAYS * 24 * 60 * 60 * 1000);
      createScheduledPost(post.userEmail, {
        id: `sch-${crypto.randomUUID()}`,
        assetId: post.assetId,
        assetName: post.assetName,
        platform: post.platform,
        scheduledAt: next.toISOString(),
        status: "scheduled",
      });
      insertNotification(post.userEmail, {
        id: `n-${crypto.randomUUID()}`,
        title: "Evergreen Re-queued",
        message: `"${post.assetName}" is evergreen — scheduled again for ${post.platform} in ${RECYCLE_DAYS} days.`,
        time: "Just now",
        read: false,
        type: "info",
      });
    }
  }
  return published;
}

/**
 * Pull real performance numbers back from the platforms for every delivered
 * post. X uses each creator's own token (public_metrics); YouTube uses the
 * operator's Data API key (statistics are public). Results land in
 * post_metrics, which topPerformers() and exemplar-fed generation already
 * consume — closing the loop with zero manual entry.
 */
export async function ingestMetrics(): Promise<void> {
  const worklist = listPublishedWithExternalId();

  // X: batch per user (up to 100 ids per call).
  const xByUser = new Map<string, typeof worklist>();
  for (const p of worklist) {
    if (p.platform.toLowerCase() === "x") {
      const arr = xByUser.get(p.userEmail) ?? [];
      arr.push(p);
      xByUser.set(p.userEmail, arr);
    }
  }
  for (const [email, posts] of xByUser) {
    const acct = getPlatformAccount(email, "x");
    if (!acct) continue;
    const token = await freshToken(email, acct);
    if (!token) continue;
    try {
      const ids = posts.slice(0, 100).map((p) => p.externalId).join(",");
      const resp = await fetch(
        `https://api.twitter.com/2/tweets?ids=${ids}&tweet.fields=public_metrics`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!resp.ok) continue;
      const data = await resp.json();
      const byId = new Map<string, Record<string, number>>(
        (data?.data ?? []).map((t: { id: string; public_metrics: Record<string, number> }) => [
          t.id,
          t.public_metrics,
        ])
      );
      for (const p of posts) {
        const m = byId.get(p.externalId!);
        if (!m) continue;
        upsertPostMetrics(email, p.id, {
          views: m.impression_count ?? 0,
          likes: m.like_count ?? 0,
          comments: m.reply_count ?? 0,
          source: "auto:x",
        });
      }
    } catch {
      /* next user */
    }
  }

  // YouTube: public statistics via the operator's Data API key.
  const ytKey = resolveField("audit", "youtubeApiKey");
  const ytPosts = worklist.filter((p) => p.platform.toLowerCase() === "youtube");
  if (ytKey && ytPosts.length) {
    try {
      const ids = ytPosts.slice(0, 50).map((p) => p.externalId).join(",");
      const resp = await fetch(
        `https://www.googleapis.com/youtube/v3/videos?part=statistics&id=${ids}&key=${ytKey}`
      );
      if (resp.ok) {
        const data = await resp.json();
        const byId = new Map<string, Record<string, string>>(
          (data?.items ?? []).map((v: { id: string; statistics: Record<string, string> }) => [
            v.id,
            v.statistics,
          ])
        );
        for (const p of ytPosts) {
          const s = byId.get(p.externalId!);
          if (!s) continue;
          upsertPostMetrics(p.userEmail, p.id, {
            views: Number(s.viewCount ?? 0),
            likes: Number(s.likeCount ?? 0),
            comments: Number(s.commentCount ?? 0),
            source: "auto:youtube",
          });
        }
      }
    } catch {
      /* metrics are best-effort */
    }
  }

  settleAbTests();
}

/**
 * Publish-verification loop: "marked published locally" is a claim until the
 * platform confirms it. For recent YouTube publishes, ask the Data API whether
 * the video actually processed — a deleted, rejected, or stuck upload gets the
 * creator a notification instead of silently showing "published" forever.
 */
export async function verifyRecentPublishes(): Promise<void> {
  const ytKey = resolveField("audit", "youtubeApiKey");
  if (!ytKey) return; // nothing to verify with — leave posts unchecked, not failed

  const since = new Date(Date.now() - 48 * 3600_000);
  const posts = listPostsNeedingVerify(since.toISOString()).filter((p) => {
    // Give uploads 10 minutes to settle before judging them.
    const t = new Date(p.scheduledAt).getTime();
    return !Number.isNaN(t) && Date.now() - t > 10 * 60 * 1000;
  });
  if (posts.length === 0) return;

  try {
    const ids = posts.map((p) => p.externalId).join(",");
    const resp = await fetch(
      `https://www.googleapis.com/youtube/v3/videos?part=status&id=${ids}&key=${ytKey}`
    );
    if (!resp.ok) return; // quota/outage — retry next hour, decide nothing
    const data = await resp.json();
    const byId = new Map<string, Record<string, string>>(
      (data?.items ?? []).map((v: { id: string; status: Record<string, string> }) => [
        v.id,
        v.status,
      ])
    );
    for (const p of posts) {
      const status = byId.get(p.externalId!);
      const upload = status?.uploadStatus;
      if (upload === "processed" || upload === "uploaded") {
        setPostVerified(p.id, 1);
      } else if (!status || upload === "failed" || upload === "rejected" || upload === "deleted") {
        setPostVerified(p.id, -1);
        const why = status
          ? status.failureReason || status.rejectionReason || upload
          : "the video no longer exists on YouTube";
        insertNotification(p.userEmail, {
          id: `n-${crypto.randomUUID()}`,
          title: "Published Post Needs Attention",
          message: `"${p.assetName}" shows as published here, but YouTube reports a problem: ${why}. Open YouTube Studio to check, then re-schedule if needed.`,
          time: "Just now",
          read: false,
          type: "warning",
        });
      }
      // Any other transient uploadStatus: leave verified=0, re-check next hour.
    }
  } catch {
    /* verification is best-effort — never let it affect publishing */
  }
}

/** Declare A/B hook winners once both variants have measured posts. */
function settleAbTests(): void {
  const rows = abGroupStats();
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const k = `${r.userEmail}|${r.abGroup}`;
    const arr = groups.get(k) ?? [];
    arr.push(r);
    groups.set(k, arr);
  }
  for (const [, variants] of groups) {
    if (variants.length < 2) continue;
    if (!variants.every((v) => v.measuredPosts > 0)) continue;
    const sorted = [...variants].sort((a, b) => b.views - a.views);
    const [winner, loser] = sorted;
    if (winner.views === loser.views) continue; // no signal yet
    markAbGroupDecided(winner.userEmail, winner.abGroup);
    insertNotification(winner.userEmail, {
      id: `n-${crypto.randomUUID()}`,
      title: "A/B Hook Test Decided",
      message: `"${winner.assetName}" beat "${loser.assetName}" (${winner.views.toLocaleString()} vs ${loser.views.toLocaleString()} views). The winning hook now steers future generations.`,
      time: "Just now",
      read: false,
      type: "success",
    });
  }
}

/** Monday operator brief: what won, what's queued, money, one next action. */
export async function sendWeeklyBriefs(): Promise<void> {
  if (new Date().getDay() !== 1) return; // Mondays, server-local

  // Autopilot riders: draft the week for every opted-in creator (idempotent —
  // an existing draft means this week already awaits their approval).
  try {
    const { listAutopilotUsers } = await import("./db");
    const { runAutopilotFor } = await import("./autopilot");
    for (const email of listAutopilotUsers()) {
      try {
        runAutopilotFor(email);
      } catch {
        /* one bad autopilot run must not block the rest */
      }
    }
  } catch {
    /* autopilot is best-effort */
  }
  for (const u of listUsersDueBrief()) {
    try {
      const top = topPerformers(u.email, 3);
      const posts = listScheduledPosts(u.email);
      const weekAhead = Date.now() + 7 * 24 * 60 * 60 * 1000;
      const queued = posts.filter((p) => {
        if (p.status !== "scheduled") return false;
        const t = new Date(p.scheduledAt).getTime();
        return !Number.isNaN(t) && t < weekAhead;
      }).length;

      const thisMonth = new Date().toISOString().slice(0, 7);
      const prev = new Date();
      prev.setUTCMonth(prev.getUTCMonth() - 1);
      const lastMonth = prev.toISOString().slice(0, 7);
      const revenue = listRevenue(u.email);
      const sum = (m: string) =>
        revenue.filter((r) => r.month === m).reduce((a, r) => a + r.amount, 0);
      const revNow = sum(thisMonth);
      const revPrev = sum(lastMonth);

      const action =
        queued === 0
          ? "Your queue is empty — schedule at least 3 posts today to stay consistent."
          : top.length === 0
            ? "No measured results yet — connect X or YouTube so results flow in automatically."
            : `Double down on what won: make this week's content in the style of "${top[0].assetName}".`;

      const lines = [
        top.length
          ? `Top post: "${top[0].assetName}" — ${top[0].views.toLocaleString()} views on ${top[0].platform}.`
          : "No measured posts yet this period.",
        `Queue: ${queued} post${queued === 1 ? "" : "s"} scheduled for the next 7 days.`,
        `Revenue: $${revNow.toLocaleString()} booked this month (last month $${revPrev.toLocaleString()}).`,
        `Next action: ${action}`,
      ];

      insertNotification(u.email, {
        id: `n-${crypto.randomUUID()}`,
        title: "Your Weekly Brief",
        message: lines.join(" "),
        time: "Just now",
        read: false,
        type: "info",
      });
      // Never email unverified addresses — spam bots sign victims up, and a
      // weekly brief to a victim is us delivering their spam cadence.
      const { isEmailVerified } = await import("./db");
      if (emailConfigured() && isEmailVerified(u.email)) {
        await sendEmail({
          to: u.email,
          subject: "Your Virafold weekly brief",
          html: `<h2 style="font-family:sans-serif">Your week at a glance</h2><ul style="font-family:sans-serif;line-height:1.7">${lines
            .map((l) => `<li>${l}</li>`)
            .join("")}</ul><p style="font-family:sans-serif"><a href="https://virafold.ai/dashboard">Open your dashboard →</a></p>`,
        });
      }
      // Trend Radar rides the same weekly cadence — current niche signal
      // from Grok live search, landing as scored ideas.
      const { runTrendRadar } = await import("./trends");
      await runTrendRadar(u.email).catch(() => {});

      setLastBriefAt(u.email);
    } catch {
      /* one bad brief must not block the rest */
    }
  }
}

let lastSweepDay = "";

export function startScheduler(): void {
  if (globalThis.__virafoldSchedulerStarted) return;
  globalThis.__virafoldSchedulerStarted = true;

  // Renders interrupted by a restart go back in the queue.
  try {
    requeueStuckRenders();
    requeueStuckRestorations();
    requeueStuckSideJobs();
  } catch {
    /* table may not exist yet on very first boot */
  }
  // Photo videos interrupted by a restart resume (the worker only takes back
  // jobs that have been "processing" for a while, never a live one).
  import("./photo-video")
    .then(({ requeueStuckPhotoVideos }) => requeueStuckPhotoVideos())
    .catch((e) => console.error("[photo-video] requeue at boot failed", e));
  // A delivery interrupted by a restart is NOT repeated: whether the platform
  // got the video cannot be known from here, and repeating it blindly is how
  // a film ends up on a channel twice. It is closed as failed, and said.
  try {
    for (const post of recoverPublishingPosts()) {
      insertNotification(post.userEmail, {
        id: `n-${crypto.randomUUID()}`,
        title: "Scheduled Post Was Interrupted",
        message: `The site restarted while "${post.assetName}" was being delivered to ${post.platform}. It may or may not have gone out — check ${post.platform} before scheduling it again.`,
        time: "Just now",
        read: false,
        type: "warning",
      });
    }
  } catch {
    /* table may not exist yet on very first boot */
  }

  let tick = 0;
  const timer = setInterval(() => {
    tick++;
    publishDuePosts().catch(() => {
      /* a bad tick must never kill the interval */
    });
    // Crash-recovery nets only: every enqueue route already kicks its worker
    // directly, so the periodic kick exists just to resurrect work after a
    // process restart. Every 5 minutes is plenty — the per-minute
    // statfs+SELECT was idle heat on a 1-vCPU box.
    if (tick % 5 === 1) {
      try {
        kickRenderWorker();
      } catch {
        /* render worker is best-effort */
      }
      try {
        kickSiteAuditWorker();
      } catch {
        /* audit worker is best-effort */
      }
      try {
        kickRestoreWorker();
      } catch {
        /* restore worker is best-effort */
      }
      void kickSideJobWorker().catch(() => {});
    }
    // Half-uploaded sharpened files nobody is coming back for (a day old,
    // their job not running). Hourly, and on this path so they go even when
    // no helper ever asks for work again.
    if (tick % 60 === 2) {
      try {
        sweepStaleParts(getDb(), path.join(process.cwd(), "data", "sharpen-tmp"), Date.now());
      } catch {
        /* the sweep is best-effort */
      }
    }
    if (tick % METRICS_EVERY_TICKS === 0) {
      ingestMetrics().catch(() => {});
    }
    // Outbound heartbeat: ping a dead-man's-switch URL (healthchecks.io,
    // UptimeRobot push) every 5 minutes so the OPERATOR gets paged when the
    // process dies — inbound /api/health monitoring can't see a dead box
    // behind a still-alive Caddy.
    if (tick % 5 === 0) {
      const hb = resolveField("ops", "heartbeatUrl");
      if (hb && /^https:\/\//.test(hb)) {
        fetch(hb, { method: "GET", signal: AbortSignal.timeout(10_000) }).catch(() => {});
      }
    }
    if (tick % BRIEF_CHECK_EVERY_TICKS === 0) {
      sendWeeklyBriefs().catch(() => {});
      verifyRecentPublishes().catch(() => {});
      // Storage retention: one sweep per day, in the quiet early hours.
      const today = new Date().toISOString().slice(0, 10);
      if (new Date().getHours() >= 4 && lastSweepDay !== today) {
        lastSweepDay = today;
        import("./maintenance")
          .then(({ runRetentionSweep }) => runRetentionSweep())
          .catch(() => {});
        // Operator digest rides the same daily cadence — the admin's
        // morning read: signups, revenue, fulfillment, errors, queue.
        import("./ops-digest")
          .then(({ runOpsDigest }) => runOpsDigest())
          .catch(() => {});
      }
      // Thumbnail A/B tests: swap B in at 72h, decide by views/hour at 144h.
      (async () => {
        const { listDueThumbTests, updateThumbTest, getPostViews, insertNotification: notif } =
          await import("./db");
        const { setYouTubeThumbnail } = await import("./connect");
        const fsx = await import("node:fs");
        const pathx = await import("node:path");
        for (const t of listDueThumbTests(new Date().toISOString())) {
          try {
            const views = getPostViews(t.userEmail, t.postId);
            if (t.phase === "a") {
              const r = await setYouTubeThumbnail(
                t.userEmail,
                t.videoId,
                fsx.readFileSync(pathx.join(process.cwd(), t.imageB))
              );
              if (r.ok) updateThumbTest(t.postId, { phase: "b", viewsAtSwap: views });
            } else if (t.phase === "b") {
              const hoursA = (new Date(t.swapAt).getTime() - new Date(t.startedAt).getTime()) / 3600_000;
              const hoursB = (Date.now() - new Date(t.swapAt).getTime()) / 3600_000;
              const rateA = ((t.viewsAtSwap ?? 0) - t.viewsAtStart) / Math.max(1, hoursA);
              const rateB = (views - (t.viewsAtSwap ?? 0)) / Math.max(1, hoursB);
              // Decay favors A, so B must only match A to count as the winner.
              const winner = rateB >= rateA ? "b" : "a";
              const img = winner === "b" ? t.imageB : t.imageA;
              const set = await setYouTubeThumbnail(
                t.userEmail,
                t.videoId,
                fsx.readFileSync(pathx.join(process.cwd(), img))
              );
              if (!set.ok) console.error(`[thumb-ab] ${t.postId}: winner ${winner} not set: ${set.detail}`);
              updateThumbTest(t.postId, { phase: "done", winner });
              notif(t.userEmail, {
                id: `n-${crypto.randomUUID()}`,
                title: "Thumbnail A/B decided",
                message: `Thumbnail ${winner.toUpperCase()} won (${rateA.toFixed(1)} vs ${rateB.toFixed(1)} views/hour) and is now set on the video. Note: natural view decay favors the first thumbnail, so a B win is strong evidence; an A win is weaker.`,
                time: "Just now",
                read: false,
                type: "info",
              });
            }
          } catch {
            /* one bad test must not block the rest */
          }
        }
      })().catch(() => {});
      // Site monitors: weekly re-scores, a few per hour (polite crawling).
      import("./site-monitor")
        .then(({ runSiteMonitors }) => runSiteMonitors())
        .catch(() => {});
      // Competitor watchlist: weekly re-audits, a few per hour (YouTube quota).
      (async () => {
        const { listWatchDue } = await import("./db");
        const { checkWatchEntry } = await import("./watch");
        for (const entry of listWatchDue(3)) {
          await checkWatchEntry(entry.userEmail, entry).catch(() => {});
        }
      })().catch(() => {});
      // Operator-granted free trials revert automatically on expiry.
      try {
        for (const trial of expireTrials()) {
          insertNotification(trial.email, {
            id: `n-${crypto.randomUUID()}`,
            title: "Trial Ended",
            message: `Your ${trial.trialPlan} trial has ended — you're back on the ${trial.plan} plan. Upgrade anytime to keep the higher limits.`,
            time: "Just now",
            read: false,
            type: "info",
          });
          insertAudit("system", "user.trial_expired", `${trial.email}: ${trial.trialPlan} → ${trial.plan}`);
        }
      } catch {
        /* trial expiry is best-effort per tick */
      }
    }
  }, TICK_MS);
  // Never hold the process open (build workers, scripts, graceful shutdown).
  timer.unref?.();
}
