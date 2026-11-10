---
name: beat-audit
description: Post-render visual audit and surgical correction of every beat still in a Lamplight episode. Use this whenever an episode finishes rendering, before (or after) its master pass — and whenever the user asks to "check", "double check", "audit", "review frames", or "fix inconsistencies" in any rendered episode. Catches unstaged divine figures, lamp-room leaks, timeline breaks, style drift, phantom characters, and symbol violations, then repaints only the defective beats.
---

# Beat Audit — view and correct every beat after rendering

Every rendered episode gets this pass. It was paid for by the glow-figure
epidemic of 2026-11-09: five mastered episodes carried 25 defective beats the
in-render QA missed. The audit is three stages: **sweep → triage → surgical
repaint**. Never skip triage — the vision sweep over-flags, and repainting a
faithful frame is as much a defect as missing a broken one.

## Stage 1 — machine sweep

On the server: `node /home/echoforge/sweep-ep.mjs <clipId>` (repo copy:
`tools/sweep-ep.mjs`). It thumbnails every beat still in
`plan-<clipId>/` and asks grok-4 vision, per beat class:

- **(A)** unstaged radiant/glowing humanoid — story beats whose `Shot
  direction` does not contain "the LORD"
- **(B)** non-trio person inside a lamp-room frame beat
- **(C)** humans in no-people beats
- **(D)** photoreal/3D style break  **(E)** painted text  **(F)** duplicated character
- **(G)** unreadable staging (the Williams silhouette test) — no clear single
  main action; triage note: calm establishing scenes legitimately PASS, and a
  G-flag usually means the script direction staged two competing actions —
  consider fixing the direction, not just the paint

Triage addendum — STAGED LORD beats (exempt from A) still get a conformance
look: the locked form is straight, calm, vertically falling garments in still
air with soft-edged radiance. Wind-blown/billowing robes or sharp spiky rays
are repaint defects even on legitimately staged beats (director's lock after
wave 2). Likewise the blooming wake is GROUND-ONLY: flowers trailing Him in
the air or on water are repaint defects — there the train trails pure light.

## Stage 2 — director triage (the judgment calls)

Pull every flagged beat (`scp` the PNGs) and LOOK at each one beside its
direction text (`plan.json` → the `Shot direction (...)...The shot:` segment).
Rules of thumb earned so far:

- **The LORD's form is legitimate** where the direction stages Him, where the
  scene is Eden (He walked the garden — E02 keeps Him throughout), and across
  a continuous judgment scene He is speaking in (E03's sentencing/exile).
- **The LORD's form is a defect** in temptation scenes (the woman is ALONE
  with the serpent), wherever the script says "light only / no figure", in
  VOICE beats the script stages as light, and anywhere post-Eden the episode
  keeps God as light-and-Voice (E04–E07 standard).
- **Remembering-circle / dream-vignette imagery is exempt** from (B): story
  people INSIDE the floating circle are the device working as designed.
  People in the ROOM beside the trio are the defect.
- **(C) flags need the narration**: "male and female created He them",
  Noah's eight, staged builders — all legitimate. Children on the ark,
  people before mankind, Eve before her making — defects.
- **Watch for symbol violations** while you look: Cain's mark must be a
  shapeless glow (never ring/cross/letter), no weapons anywhere, nothing
  modern, no premature flora (no flower before Day 3), serpent legged only
  pre-curse, Jesus only in scripted vignettes (never auto-recalled OT-side).

## Stage 3 — surgical repaint, re-master, re-thumb

- Copy `tools/repaint-beats-example.mjs` → a one-off with a `FIXES` list:
  `[episodeKey, beatIndex, editPrompt]`. Every prompt names what to REMOVE
  and what to KEEP, and ends with the style-identical clause. Originals are
  kept as `beat<N>.orig*.bak.png`. The edits API 400s transiently — retry
  with backoff (6 attempts).
- Eyeball every repainted frame before accepting it.
- Re-upscale ONLY the repainted beats locally
  (`realesrgan-ncnn-vulkan.exe -n realesr-animevideov3 -s 2`), rename to
  `up_beat<N>.png`, push to the plan dir, `chown echoforge:echoforge`.
- Re-run `sudo -u echoforge node /home/echoforge/master-encode.mjs <clipId>`
  (re-encodes all segments from up_ files, resplices, remixes; verify the log
  ends `MASTERED <id> <seconds>`).
- Re-cut the thumbnail (`make-thumb.mjs <clipId>` — forced art path for
  episodes with locked key art, e.g. E01) so the hero frame reflects the
  repaint. The pre-title band must read "Lamplight Bible Stories" (locked).

## Scale rule

A handful of same-class defects → repaint. When defects touch roughly a
third of the story beats, or the engine cause isn't yet fixed → fix the
engine rail + QA check first, deploy, and re-render the whole episode
(playbook: patchwork shows).
