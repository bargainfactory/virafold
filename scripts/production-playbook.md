# Production Playbook — Lessons Earned in Production
*Every rule here was paid for by a real defect or a real win on screen. New lessons get added the day they are learned, with the episode that taught them. Sections I–IV: S1E01. Sections V–VIII: the S1 batch (E02–E06), the fidelity passes, and Season 2 preproduction.*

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

---

# Lessons Earned on the S1 Batch, the Fidelity Passes, and S2 Preprod

## V. The phantom-character laws (paid for by Eve, five episodes running)
- **A recurring ghost is a mechanism, not a mood.** Eve appeared in episode after episode she wasn't in. We repainted her out twice before asking the right question: *what is TRIGGERING her?* Answer: the cast matcher saw "eve" inside **eve**ning, **eve**ry, s**eve**n, beli**eve**, for**eve**r — and attached her sheet as an img2img anchor. One whole-word regex killed her everywhere, forever. **Standing rule: when the same wrong thing appears twice, stop fixing frames and hunt the trigger.** Surgical repaints treat symptoms; one mechanism fix is worth fifty repaints.
- **"Mentioned" and "staged" are different events.** Narration and dialogue say "the LORD" constantly; that must never put a figure on screen. Divine/special characters are cast ONLY when the `[[direction]]` stages them — text-mention casting is how God leaked into E04. Separate the two channels in the engine, permanently.
- **Every epithet is an alias, reconciled before writing.** Cephas = the Rock = the older disciple = Peter; the one Jesus loved = the youngest = John; Mary of Bethany = Magdalene = the woman with the nard (director's canon). If the cast-book doesn't own the epithet, the registry mints a stranger. Reconcile identities at the cast-book level FIRST, register every alias, whole-word match all of them.

- **Divine speech never casts the names it quotes (paid for by E11 b13).** "I am the God of Abraham your father, and of Isaac" painted both patriarchs into Jacob's dream: the cast-matcher read the VOICE line's quoted lineage as scene presence. The engine now excludes VOICE/GOD lines from the cast-matching text (castText); the beat shows the LISTENER and the staged manifestation, never the ancestors being invoked.

## VI. Fidelity skills (paid for across the E03–E06 critique passes)
- **God's quoted speech is verbatim scripture; everything else may be narrated.** Paraphrased VOICE lines are where fidelity critique lands hardest and where it is cheapest to be exact ("Why are you angry... sin is crouching at the door"; "Not so! ...sevenfold"; the rainbow covenant). Compress narration freely; never compress what God is quoted as saying.
- **Where Scripture is silent, the picture must be silent — and the silence must be WRITTEN.** Painters fill vacuums with clichés: a monster at Cain's door, a cross-shaped mark, an old-man God, smokestacks on Babel. The direction must name the absence explicitly: "NO creature, NO eyes — shadow and stillness only"; "a soft glow, NEVER a cross, NEVER a letter"; "pure warm light, NO figure, NO robe." An unmentioned absence is an invitation.
- **The Verse-Walker is a different job than the story critics.** Story/kids/canon critics improve emotion and watchability but do not check scripture; only a critic that walks the chapter verse-by-verse catches reordering, drifted quotes, skipped load-bearing steps, and misattribution. Fidelity needs its own mechanical critic, every script, before render.
- **Anachronism is a drift class, not a one-off.** The model defaults to industrializing ancient cities (factory chimneys on Babel). Period lock is now a standing engine rail ("nothing modern or industrial"), same as the text rail. When a drift class appears once, assume it is systemic and encode it engine-wide — don't patch the one episode.
- **Interpretive theology gets ONE locked answer, then total consistency.** Two-form serpent (legs before the curse, belly after, shown on screen); One Mary with a wardrobe arc; dinosaurs as beasts of the field. The series may make a director's call where tradition varies — what it may never do is argue with itself between episodes.

## VII. Cast & continuity skills (paid for in S2 preprod)
- **Preprod candidates → director picks → registered sheets, BEFORE any episode renders.** Generate 2–3 candidates per character, the director approves by eye, the pick becomes the registry anchor. Never let episode one of a character's life also be their design exploration.
- **Face and hair are identity; clothing is context.** The identity QA holds face/hair non-negotiable but tolerates wardrobe variation — Peter dresses for the boat or the courtyard; Magdalene has a before-sheet and an after-sheet with a scripted swap point. A rigid whole-image identity check false-fails every costume change.
- **Ages in digits, eras in the registry.** "About 33," "about 12" — written as digits so the era parser can band them; word-ages ("sixteen") silently fail. One character, multiple era rows, each with its own sheet.
- **Signature beats get locked plates, not re-rolls.** The universe-birth frame, the E01 key art — once an image is THE image, it is installed as approved art and the recipe records the exception. Hero moments are too important to gamble on a fresh roll per render.
- **Even decorative magic obeys the timeline.** The LORD's blooming wake is gated to Day 3+ — no flower before God made flowers. Every signature effect needs its continuity gate stated where the effect is defined.
- **Locked pronunciations at the synthesis boundary.** Biblical names (Melchizedek, Capernaum...) get a lexicon applied in ONE place — inside TTS — so every voice says them the same way and scripts stay clean.

## VIII. Packaging & pipeline skills
- **The ~70% zone pays three times.** The tear-beat supplies the episode's strongest frame → the thumbnail, the hook clip, AND the emotional peak are all cut from the same zone. Write that beat knowing it is the poster and the first three seconds.
- **The hook is a whisper, not a trailer.** 3–5 seconds, one slow push-in on the hero frame, the repeatable line whispered, a riser — then the cold open. It borrows the episode's best moment without spending it.
- **Ritual endings are retention machinery.** Every episode closes the same way in the same order: quiz → memory verse → Bible send-off ("read Genesis chapter four yourself") → theme song → "Like and follow for the next Lamplight story." Children return for rituals; never improvise the ending.
- **When you touch the mixer, enumerate the stems.** The master re-encode silently dropped the foley track and every prior master shipped without sound effects. Any change to an audio/video mix must list its inputs and verify the COUNT against what the plan says exists (amb + sfx + hook + VO...). "It sounds fine" is not a check; a number is.
- **A deploy is done when the artifact exists, not when the log looks happy.** "Compiled successfully" precedes BUILD_ID by minutes; swapping early crash-looped production once. Gate every stage on the artifact (BUILD_ID file, master file, register row), never on a log line.
- **Out-of-order renders need the register set by hand.** Sequential renders self-count; re-rendering E01 after E05 without resetting the register corrupts star numbering. Any out-of-order render: set the register first, every time.

## IX. The Beat Audit (paid for by 25 defective beats across five mastered episodes)
- **In-render QA is a gate, not an audit.** The render-time inspector catches what it is told to look for at thumbnail resolution, batch by batch; five "finished" masters still carried unstaged divine figures, a ring-shaped mercy mark, a Jesus-leak vignette, and a hooded spectre. Every episode now gets the post-render BEAT AUDIT (locked recipe step; skill: `.claude/skills/beat-audit/SKILL.md`): machine sweep → director triage against each beat's direction → surgical repaint → re-master → re-thumb.
- **The sweep over-flags by design; triage is the director's job.** Remembering-circle imagery, Eden's walking LORD, Gen 1:27's "male and female", Noah's eight, staged builders — all legitimate and all flagged. Repainting a faithful frame is as much a defect as missing a broken one; every flag gets eyes and its direction text before any edit.
- **A prompt rail phrased as a condition reads as an instruction.** "When the direction stages the LORD, paint Him ONLY as..." taught the painter to paint Him everywhere — the vivid description outweighed the 'when'. Conditional rails must pair the description with a blunt negative ("never add any radiant figure the direction does not stage"), and the audit exists because even that is probabilistic.

## X. The Animator's Principles (Williams / Thomas & Johnston, mapped to this pipeline)
*The classic craft (The Animator's Survival Kit; The Illusion of Life) audited against the engine 2026-11-10. Half the principles were already implemented unnamed; this section names them so scripts, critics and rails can invoke the vocabulary.*

**What the ENGINE enforces (do not re-stage these in scripts):**
- **Moving holds.** No still beat ever sits dead: every camera move opens with a short hold then eases in (smoothstep); "held-breath" night beats get the imperceptible creep; ambience drifts palindromically. The only true freeze is the editor's opt-in `freeze` FX.
- **Slow-in / slow-out.** All directed camera moves are eased; magnitude follows scene mood (tension 0.06 → joy 0.16).
- **Timing from performance.** Beat durations derive from the real voice take, with codified comic timing: 0.7s for a laugh to land, 2.5s call-and-response holds, 0.3s line gaps, breaths under 0.5s preserved.
- **Secondary action & arcs & anticipation & follow-through (animated beats).** The i2v motion prompt now names them: eyes decide first; every large action begins with a small opposite preparation; movement travels on gentle arcs; when a body stops, hair/cloth/ears settle a beat later; walkers carry weight (head bob on journey beats); soft bouncy secondary motion + parallax.
- **Staging & appeal (stills).** "Stage ONE readable action, the pose legible even in silhouette" is the Williams silhouette test as a prompt rail; rotating storyboard framing; act-aware color script; locked cast designs with catchlights, one readable emotion per pose.

**What the DIRECTOR must stage (the engine can't invent these):**
- **Anticipation is a beat, not a clause.** Every climax beat gets its preparation beat staged in the script: the sling whirls before the giant falls, the furnace is stoked before the three walk in, the knife-free hand reaches before the ram bleats. If the payoff beat has no wind-up beat before it, add one.
- **Acting is objectives (Ed Hooks).** The ARC header's WANT drives every pose choice: write directions as what the character is trying to DO in the beat, never a mood word alone ("reaching to steady the jar she knows will fall", not "worried").
- **Thinking precedes doing.** On turn beats, stage the decision on the face one beat before the body acts — the audit's reaction push-ins only land when the script gave the face its beat.
- **Silhouette discipline.** One subject, one action per beat direction; two competing actions in one direction is a staging defect the sweep now flags (check G).

**What we deliberately SKIP:** squash-and-stretch beyond "soft bouncy" (fights the painterly house style at child-safe dose), straight-ahead animation (the beat system is pose-to-pose by construction), literal walk-cycle mechanics (the i2v model owns frames; we own weight language).

*Marketing note: this section is the craft/trust page — "directed on the classic principles of the Nine Old Men" is a true claim with receipts.*

*Next review: after the first S2 render — promote any twice-paid lesson here.*
