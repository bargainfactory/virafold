/**
 * Build 45 finishing tools: importing this module registers every side-job
 * handler (each feature module calls registerSideJob at import time). The
 * scheduler imports it once at boot. One import line per feature, below.
 */
// ── feature handlers (one import per feature; keep alphabetical) ──
import "./dub"; // dub-draft: runs itself (a translation need not wait for a render) — see the file
import "./melody"; // melody: a public-domain tune laid under one moment, saved as a new video
import "./quality"; // quality: the measured report on a finished file
import "./shorts"; // shorts: vertical cuts of a finished landscape video
export {};
