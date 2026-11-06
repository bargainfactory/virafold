# Production Playbook — Lessons Earned on S1E01
*What the first produced episode taught us. Every rule here was paid for by a real defect or a real win in "Let There Be" (render sv-f6975671). New lessons get added the day they are learned, with the episode that taught them.*

## I. The Law of Three Layers (the biggest lesson)
A single instruction anywhere is a wish, not a rule. E01's leaf-clad woman appeared in Day 1–5 shots even though no script line put her there, and painted captions appeared even though every prompt forbids text. What actually works is the same rule enforced at three layers:

1. **Script** — the writer marks the constraint in the beat's `[[direction]]` ("no people anywhere — the world before mankind").
2. **Engine** — the render prompt carries a standing rail (castless story beats: "do NOT add any person…").
3. **QA gate** — a vision check that FAILS the frame and triggers auto-regeneration (check *(g)*: no humans in no-people frames).

**Standing rule: when a new failure mode appears once, encode it at all three layers the same day.** The QA gate only catches what it is told to look for — it caught painted text twice in E01 because text was a named check, and missed the pre-human woman because humans weren't.

## II. Writing-room lessons (bind these when drafting)
- **Follow the chapter's own step-order.** Tell the events in the sequence the text tells them — the command before Eve, the raven before the dove, the naming of Eve after the promise. Compression is allowed; REORDERING is not, and a skipped load-bearing step (dust-and-breath, Seth, "found favor," Babel's name) is a fidelity defect, not a trim. Before a script is called done, walk it against the chapter verse by verse once.
- **No narration block over ~35 spoken seconds.** The Brain Trust flagged this independently on four of five E02–E06 scripts. Break long NARRATOR runs with an Eli/Pip reaction or a hard picture change every 25–35s.
- **Let a child discover the turn before Naomi teaches it.** The tear-beat lands only when a kid voices the realization first and Naomi confirms (E01's "He wasn't far from anyone… was He"). Naomi explaining first = a lecture.
- **The WANT must be audible in the first 90 seconds**, in the child's own words — not only stated in the ARC header. (E02's smell-hunt is the model.)
- **Big words get a character, not a dictionary.** Pip stumbles ("A cov-e… cov-e-nant?"), Naomi glosses in kid-words ("a big forever-promise"). Never leave "enmity / kindred / offspring" bare.
- **Two laugh beats minimum**, silly-not-snarky (Bob the hippo; mortar→melon). One is never enough for 4–8s.
- **The repeatable line must be chanted by the kids inside the episode** ("God walked WITH them!") — kids repeat what Eli and Pip repeated, not what Naomi said once.
- **Silence is a beat.** A two-breath hold after the emotional peak ("Shhh. Just watch it go.") outperforms one more explaining sentence. Trim Naomi's post-peak moral by default.
- **Two-clause directions hold; adjectives drift.** State + motion ("the land rose up, green unrolling") paints reliably; stacked mood adjectives invite style drift.

## III. Visual-grammar lessons
- **Recurring devices need a spoken cue, every time.** The remembering-circle exists only after "Watch the lamp." No surprise insets — a device without a ritual reads as a glitch to a child.
- **Restate the style family on every story beat.** Epic castless narration (creation vistas, storms) is where the painter drifts painterly/photoreal. The one-style clause now rides every story-beat prompt; keep it there forever.
- **Interpretive additions are policy decisions, not shot decisions.** Dinosaurs stay (director's call, Option B: "beasts of the field," no fanfare, consistent wherever the young world appears) — the point is the bible records ONE answer so the series never argues with itself on screen.
- **Characters leak wherever an anchor can reach.** Registry/cast-sheet anchors are powerful: gate them (who-list, empty-world rule) rather than trusting the prompt to decline them.
- **The ~70% beat is the episode's face.** The tear-beat zone reliably holds the strongest frame — it's now what the key-art thumbnail is cut from. Write that beat knowing it's the poster.

## IV. Pipeline lessons
- **Proof one output before trusting a new composer.** The thumbnail's first proof had its headline clipped off-frame; one look caught it. Never batch-run a brand-new visual path without eyeballing output #1.
- **Brain Trust: adopt feel, overrule structure.** Critics reliably improve earned emotion and watchability; they also reliably try to cut locked liturgy/quiz. The director honors the bible over the critique, and says which notes were overruled and why.
- **Surgical beat re-renders are for spot defects; style/policy changes mean a full re-render.** When a fix touches a third of the frames, re-render whole — patchwork shows.
- **Verify counts in logs, not vibes**: "33 frames inspected, 2 regenerated," "6 sounds (4 foley, 0 motif — correct, no vignette)." Every subsystem reports a number; read them after every render.

*Next review: after the S1 batch (E02–E06) — promote any twice-paid lesson here.*
