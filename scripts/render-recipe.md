# Render Recipe — Canonical Chapters (locked)

The one way every canonical episode renders. Deviations are deliberate and noted.

## Key-art exceptions (locked)
- **S1E01 thumbnail**: light floods the frame in soft golden waves — NO
  figures of any kind (approved art: `storycast/approved-e01-keyart.png`;
  compose with `node make-thumb.mjs <clipId> <path-to-art>`). Every other
  episode uses the ~70% hero-beat default unless the director names a beat.

## Season 2 registry runbook (locked)
- MARY MAGDALENE has TWO approved sheets (the wardrobe arc): the BEFORE sheet
  (elegant Bethany finery) is active for E11 and earlier; BEFORE RENDERING
  E13+ swap her registry row to the after-design and after-sheet
  (`approved-mary-magdalene-after.png` — covered, deep-red scarf).
- JESUS has two era rows: the boy (era 1 — E02's block says "about 12") and
  the man (era -1, "about 33"). Never edit the ages out of the cast blocks;
  they drive the era gate.
- MARY likewise: era 1 ("about 16", Annunciation, blue-and-white linen)
  registered; the ministry era ("about 45") auto-registers at her first
  ministry-era render.
- GOD has no registry row and never gets one — THE LORD is the one
  sanctioned depiction.

## Chapter defaults
- **Format**: landscape (16:9), 8–12 minutes (script 1,400–2,100 words).
- **Look**: **ILLUSTRATED (animate 0) — locked by the showrunner 2026-11-04.**
  Painted storybook stills with the cinematic auto-camera (Ken Burns grammar);
  no generated motion, no motion billing, no animation artifacts. Directed
  writing stays two-clause (state + motion) — motion clauses drive the camera
  paths and remain live if a beat is ever upgraded.
- **Motion upgrades are surgical, never default**: an individual hero beat may
  be animated after review via the Cutting Room / animate-film (premium flag →
  Omni), by explicit decision per beat.
- **Style**: `bold` captions, `cartoon` vstyle, fireside trio as persona cast.
- **Budget target**: ~$3–6 per chapter all-in (voice + paint + QA + foley).
  Season 1 (6 chapters) ≈ $20–35. The full 53-chapter arc ≈ $180–300.
  Extended tellings (the Abraham/Isaac/Jacob features) remain the deluxe
  animated format at $40–60, produced only by explicit decision.

## Pipeline per episode (locked order)
1. Write from the outline + bible + cast book, using template tokens
   ({{LITURGY}}, {{HOOK}}, {{VIGNETTE:object}}, {{THREAD:era}}).
2. `node tools/expand-templates.mjs <script>` — expand + lint (must pass).
3. `node /home/echoforge/brain-trust.mjs <script>` — must be READY, or one
   revision addressing the top fixes, then re-run.
4. Queue (landscape, animate 2). The engine runs: registry/plates → QA gate →
   motion (Omni heroes) → grades → foley/motifs/leitmotifs → splice → publish kit.
5. **Beat audit (locked step — see `.claude/skills/beat-audit/SKILL.md`)**:
   `node /home/echoforge/sweep-ep.mjs <clipId>` → director triage of every
   flag against its direction text → surgical repaints of true defects →
   re-upscale repainted beats → re-run master-encode → re-cut thumb.
6. Operator review on the Clips tab (tap-to-flag anything).
7. `node tools/master-pass.mjs <clipId>` — the GPU master before publishing.
8. Pre-title check: thumb band and open card must read "Lamplight Bible
   Stories" (locked brand override in makeEpisodeThumb/makeFilmCards and
   tools/make-thumb.mjs).

## The Register
Reset to 0 at the start of the canonical numbering: each S#E## chapter adds
its star at render. (The pre-canon features kept their own count era.)
Out-of-order renders set `register.json` by hand first: E01→0, E02→1, E03→2,
E04→3, E05→4, E06→5, E07→6, E08→7 (stars = episode index, 0-based).

## S1E07–E08 registry notes (2026-11-07)
- ABRAM era 5 (about 75) pre-seeded from the approved era-7 ABRAHAM face
  (`storycast/abram-5-seed.png`) so the whole Abraham arc keeps one face;
  scripts name him ABRAM until Genesis 17 renames him on screen.
- SARAI (about 65), LOT, MELCHIZEDEK, KING OF SODOM auto-register at first
  render from the cast-book designs embedded in the scripts.
- GOD still never gets a row; the LORD's glory-form is staged by direction
  only (one staged appearance in E07 at the Shechem oak, Gen 12:7).

## Episode thumbnail template (locked)
One composition for feed recognition: the episode's single most shareable
frame fills the card; the lamp mark bottom-left; the Thread as a thin gold
line entering from frame-left; episode code (S1E03) small, top-right, in the
title-card font. Dark vignette edges. No other text.
