# Feature Roadmap — differentiation build-out (2026-11-10)

*Status of the combined impact ranking (internal productization list + external
differentiation research). Everything marked SHIPPED is live in code as of this
date; RETRY/NEXT items carry their concrete plan.*

## Shipped this pass
1. **GPU Master queue + agent** — "GPU master" button on every ready clip
   (`POST /api/clips/[id]/master`), `master_queue` table, laptop
   `tools/master-agent.mjs` drains it; local encode in `tools/master-pass.mjs`
   (24-core pool, `--nvenc`) proved 37 segments in 43s vs ~50 min server.
2. **Auto-Shorts** — `tools/make-shorts.mjs <clipId>` (server): three branded
   9:16 Shorts per episode (hook zone, tear-beat ~70%, quiz chant ~85%),
   blur-pad layout, pre-title band + episode code. Proven on E03.
3. **Family Pack** — `tools/family-pack.mjs <clipId>` (server): 3 coloring
   pages (hero beats → line art via edits API), printable guide.html (memory
   verse, quiz w/ answers, Bible passage, 3 grok discussion questions).
   Proven on E03.
4. **Fix-this-frame + Frame review** — "Frames" button on every clip: full
   beat grid (`GET /api/clips/[id]/beats[?img=N]`), per-frame repaint
   (`POST` with instruction; keeps `.user.bak`, retries, auto-queues the GPU
   re-master). The render QA note (`clips.qa_note`) shows in the panel —
   the trust surface.
5. **Custom pronunciations** — voiceover integration `lexicon` field (JSON
   term→phonetic), merged live at the TTS boundary ahead of the built-ins.
6. **Series dubbing** — `tools/series-dub.mjs <lang> <ids…>` orchestrates
   el-dub per episode (start→poll→fetch→mux `<id>-<lang>.mp4`).
   SPENDS EL CREDITS — run only on the user's explicit word.

## Blocked upstream
- **Lip-synced speaking characters** (impact #1): xAI still 403s
  caller-supplied `reference_audios` (re-probed 2026-11-10). Decision stands:
  no third-party lipsync, no local models. Unblock path: user emails xAI
  support (draft exists); then switch generateSpeakClip to EL-audio-driven
  sync and re-probe with `/home/echoforge/probe-xai-lipsync3.mjs`.

## Next (small, UI-layer)
- **Hook toggle** — per-clip `hook` flag + checkbox in the render dialog
  (engine already auto-hooks any script with a REPEATABLE line).
- **Series kit settings** — per-project `seriesBrand` + thumbnail template
  choice; generalizes the hardcoded Lamplight pre-title override in
  makeFilmCards/makeEpisodeThumb/make-thumb.mjs.
- **Shorts & Family Pack buttons** — surface both server tools per clip in
  the console (same queue pattern as the GPU master).
- **Per-project lexicon** — graduate the voiceover `lexicon` field to a
  per-project table once multi-tenant pronunciation needs appear.

## Next (medium)
- **Shorts auto-captions option** — burned captions already ride the master;
  add an optional big-type vertical caption re-burn for Shorts.
- **Trust page per episode** — public QA report (frames inspected/regenerated,
  fidelity verdict, restraint rules) + content rating on the share page.

## Frontier (design before build)
- **Interactive episodes** — the quiz/call-response grammar as a tap-to-answer
  player (PBS Kids is piloting the category; our scripts already carry the
  interaction points). Needs: web player with pause-points keyed to plan
  beats, answer branches recorded per child. Prototype: one episode, two
  pause-points, no AI chat.
- **C2PA provenance stamps** — sign masters at master-pass time (VeroLoop
  c2pa learnings apply; python sidecar or c2patool binary on the laptop).
- **White-label series licensing (B2B)** — tenant = series bible + cast book
  + pre-title kit; the engine/QA stack runs it unchanged. Needs: tenant
  scoping of registry/canon tables + a licensing front door. Highest revenue
  leverage, build last on proven demand.
