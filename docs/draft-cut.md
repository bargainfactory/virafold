# Draft cut

A cheap first look at a script film, made to judge **story, pacing and staging** before the expensive render.

A draft is an ordinary script clip (`kind = 'script'`) with `clips.draft = 1`. It goes through the same renderer (`renderScriptVideo` in `src/lib/server/render.ts`); every place it differs is marked `DRAFT-CUT` in the code.

## What a draft keeps

- The planner and the beats. The beat split is computed exactly as for the full film, including the `animate` level on the row: at `animate = 3` a spoken line still gets its own beat (the one a full render lip-syncs), so the draft cuts where the full film will cut.
- The final voices: the same cast, the same engines, the same voice effects, the same gaps.
- Captions, hook, title and end cards, score, songs, ambience, foley and the mix (`spliceFilm`, -14 LUFS).

## What a draft leaves out

| Full render | Draft |
|---|---|
| Stills re-rolled for painted bars, repainted when the inspector flags them | Painted **once**. Bars are cropped or extended, never re-rolled. |
| Picture inspector (`qa-gate.ts`), including the modesty check | Not run. **A draft's pictures have not been checked for modesty or continuity.** |
| Animation, lip-sync, speaking close-ups | None. Every beat is an eased still. |
| Clip gate and its re-rolls | Not run (there are no clips). |
| Finished-film vision check (`qaRender`) | Not run. |
| Upscaling after finish (`users.upscale` / `clips.upscale`) | Not run. |
| 1080p | 720p (1280x720 widescreen, 720x1280 vertical). |
| New characters, forms and places registered in the series registry; KEEP/AHEAD pictures filed in the gallery | Nothing is registered or filed. A draft leaves no permanent look behind, so a design changed after the draft is not overruled by the draft's sheet. |

Still size: the image endpoint is called exactly as in a full render. The renderer already asks for the provider's default (smallest) size at $0.04 a picture; the code has no cheaper size or quality to ask for, so a draft saves on stills only by painting each one once.

## The mark, and publishing

- `DRAFT` is burned into the top-right corner for the whole film, cards and hook included. It is added in `spliceFilm` whenever `plan.draft` is set, so a re-splice from the Cutting Room is marked too.
- The app will not publish a draft: `POST /api/schedule` and `POST /api/clips/[id]/yt-save` answer 409 (`code: "draft"`), and the scheduler fails any post of a draft clip instead of delivering it. A draft is also left out of the inbox's "schedule me" list.
- A draft cannot be mastered (the master is rebuilt from the stills and would lose the mark), animated from the Cutting Room, or dubbed.
- The clip's QA note says it is a draft. The file can still be downloaded; the mark is what protects it outside the app.

## Queueing

- API: `POST /api/script-video` with `"draft": true`.
- On the server: `node tools/queue-draft.mjs --script <file> --title "<title>" --email <account> [--animate 3 --vstyle cartoon --orient landscape --props id1,id2] --apply`. Without `--apply` it only prints the row. It refuses a database that has no `clips.draft` column, because an older build would make the full film from that row.

## Promotion

A draft's plan folder (`data/renders/plan-<draft id>/`) holds `plan.json` (beats, timing, each still's prompt), the stills, and `voices/`: every voice line the draft paid for, raw (before voice effects), named by a hash of language + voice + exact text, with `voices/index.json` listing line, speaker, voice and engine.

A full render queued with `clips.promote_from = <draft id>` (`"promoteFrom"` in the API, `--promote <draft id>` in the tool):

- takes each line whose language, voice and text are unchanged from the draft's bank instead of paying for it again. A line that was reworded, recast, or added is voiced as usual;
- computes gaps, the stitch and the beats from those files with the same code, so an unchanged script lands on the draft's timing. The log says so: `[draft-cut] <id> promoted from <draft>: voices reused N, paid M; draft 612.40s / 97 beats, this render 612.40s / 97 beats — same timing`;
- paints every still again at full quality, with the inspector, animation, gate and upscaling of an ordinary render;
- makes no speaking close-ups (the close-up clip's own speech would replace the draft's line and move the timing). Those lines are lip-synced like any other spoken line.

`promote_from` is ignored, with a warning, unless it names a draft of the same account. The draft must still have its plan folder.

Not reused: stills, character sheets, songs, score and effects, and the planning calls. If the account's voice mapping (`elevenVoiceMap`) or pronunciations changed since the draft, do not promote — the bank holds the old voices. A line the draft voiced on a fallback engine is reused as it is; check the engines in `voices/index.json` first.

## Cost: a 10-minute film

From the prices in `src/lib/server/model-router.ts` (`MODELS`), for a 10-minute widescreen premium film (`animate = 3`) shaped on the ledger's first renders (`scripts/production-ledger.csv`: 95-115 beats, 500-940 animated seconds for 10-12 minutes). The arithmetic is `estimateFilmCost` in `src/lib/server/draft-cut.ts`; `npm run test:draft` recomputes it from the live price table and fails if these totals drift.

Assumed: 100 beats, 6 new sheets or plates, 9,500 spoken characters on ElevenLabs, 600 s animated of which 80 s are lip or premium clips, 15% of stills painted twice, 10% of clips re-rolled by the gate, 3 minutes of composed music, 5 minutes of effects.

| | Draft | Full render | Full, promoted from a draft |
|---|---|---|---|
| Voices ($0.08 / 1,000 characters) | $0.76 | $0.76 | $0.00 |
| Stills and sheets ($0.04 each) | $4.24 | $4.24 | $4.24 |
| Stills painted a second time | - | $0.60 | $0.60 |
| Picture inspector | - | $0.92 | $0.92 |
| Animation (lite $0.03/s, lip/premium $0.08/s, $0.01 a request) | - | $23.00 | $23.00 |
| Clip gate and its re-rolls | - | $2.53 | $2.53 |
| Music and effects | $1.05 | $1.05 | $1.05 |
| Planning calls | $0.48 | $0.48 | $0.48 |
| **Total** | **$6.53** | **$33.58** | **$32.82** |

A draft costs about a fifth of a full render. A draft followed by its promoted full render costs about $39.35, which is $5.77 more than going straight to the full render: the draft's stills, music and planning are paid twice and only the voices are saved. The draft pays for itself when it stops one full render from being made on a script that needed changing.

These are estimates from list prices. Measured first renders of 10-12 minute films cost $20-27 before build 47 raised animation to 720p ($0.03/s instead of $0.02/s); the ledger is the truth after a render. Three inputs are assumptions, not measurements: the vision tokens per picture, the music minutes and the planning tokens.

## Deploy

- Migration: two columns, added by the app's own start-up migration in `db.ts` (`clips.draft INTEGER NOT NULL DEFAULT 0`, `clips.promote_from TEXT`). Existing rows read as not-a-draft.
- No new environment variable, no new dependency.
- `RENDER_DRAFT_RES=1` (the older half-size switch for every render) is unrelated and unchanged; a draft cut is 720p whether it is set or not.
