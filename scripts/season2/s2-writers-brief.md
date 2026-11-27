# Season 2 Writers' Brief — everything learned making Season 1, as rules

Read with: `s2-thread-map.md` (what each episode is and what it unlocks), `s2-place-book.txt` (the sets),
`../cast-book.md` (the people), `../nt-directing-notes.md` (the season's directing spine and care rules),
`../series-bible.md` (typology guardrails). Model scripts for FORMAT: `s2e01-the-light-comes-down.txt` (this
season) and `../season1/s1e17-through-the-sea.txt` (the Season 1 standard). Where an older document disagrees with
this brief (word counts, template tokens, ESV wording), THIS BRIEF WINS — it records what production taught us.
§14 (the first five minutes) applies to Season 1 re-writes as well, and wins over every older section it touches.

## 1. Size and shape
- Size: §14.9 sets it (10–12 minutes, about 1,400–1,700 SPOKEN words — directions and # lines not counted — unless
  the owner chooses another length for the episode). Every picture is one line. (castsim prints the totals;
  `tools/firstfive.mts` prints the estimated running time.)
- A script is plain text, one speech per line: `SPEAKER: words`. No blank lines inside the body, no template tokens
  (`{{…}}` are retired — write the liturgy out in full, exactly as in the model script).
- Header, in this order: `# S2E## — Title` · `# PROMISE:` (one sentence) · `# REPEATABLE — "…"` ·
  `# ARC — WANT: … | NEED: … | TURN: "…" | TEAR-BEAT: … (~70%)` · `# SCRIPTURE:` line (copy from the model) ·
  `# CAST —` blocks · `# FORM —` lines (only if a look changes) · `# GROUP —` blocks · `# PLACE —` lines ·
  `# NOTE — GOD:` · `# NOTE — JESUS:` · `# NOTE — RESTRAINT:` (what is never shown tonight) ·
  `# NOTE — HOOK: line NN — <what it shows>` (the moving picture the film opens on, §14.2).
- Fixed skeleton: the opening of §14 (a moving story picture and a question at once → the game set up over story
  pictures → "who lights the lamp?" over the picture and the one lighting line in the lamp room; no liturgy, song,
  greeting or recap at the start) → the story in the Bible's own order, remembering told over pictures (§11) →
  songs, none before 5:00 (see §6) → "So, little ones — tonight's one clear thing:" → "And you, little one, by your lamp —"
  → quiz (two "Shout it out!" questions) → "Lamp down low. Say it slow. So your heart will always know." → memory
  verse with book, chapter, verse spoken in words → "And before bed, lamplighters — ask someone you love to open the
  real Bible with you…" naming tonight's chapters → the song couplet + "Follow the light!" twice → Naomi's tease for
  next time (see the tease chain) → the NARRATOR end card line, last, exactly:
  `NARRATOR: [[End card grammar: the lamp close and warm, the night deep behind it; <tonight's Thread state>.]] Like and follow for the next Lamplight story.`

## 2. Who speaks, and with which voice
- Fireside lines (never tagged): `NAOMI:` `ELI:` `PIP:`. They are painted as the lamp room automatically. Naomi is
  gentle, never stern; Eli asks the WANT question early and discovers the turn himself; Pip counts things, mishears
  big words, and is called "little lamb". Two real laughs per episode. A big word always gets a child-sized gloss.
- Story lines: `NARRATOR:` and EVERY story character tagged `NAME(voice):`. An untagged story character is painted
  as the lamp room and voiced wrongly — never leave one untagged. `VOICE(atlas):` is the Father.
- Season 2 voices (use exactly): JESUS(yeshua) · boy JESUS in E02 only: JESUS(iris) · VOICE(atlas) the Father ·
  GABRIEL(lumen) and every angel, e.g. THE ANGEL(lumen) · MARY(liora) · JOSEPH OF NAZARETH(rigel) · ELIZABETH(ursa) ·
  SIMEON(helios) · ANNA(ursa) · THE MAGI(sirius) · HEROD(rex) · JOHN THE BAPTIST(zagan) · SATAN(sirius) ·
  PETER(leo) · ANDREW(altair) · JOHN THE BELOVED(naksh) · JAMES(cosmo) · PHILIP(castor) · NATHANAEL(orion) ·
  MATTHEW(rigel) · THOMAS(cosmo) · JUDAS(altair) · THADDAEUS(castor) · NICODEMUS(helios) ·
  THE SAMARITAN WOMAN(aurora) · MARTHA(aurora) · MARY MAGDALENE(celeste) · LAZARUS(rigel) · ZACCHAEUS(cosmo) ·
  BARTIMAEUS(castor) · PILATE(rex) · THE HIGH PRIEST(sirius) · THE CENTURION(leo) · CLEOPAS(castor) ·
  crowds and groups: THE SHEPHERDS(castor), THE DISCIPLES(castor), THE CROWD(castor), THE CHILDREN(carina),
  THE WOMEN(carina), THE STEWARD(cosmo), THE LEADERS(sirius), THE THIEF(altair), THE SERVANT GIRL(carina).
- Cues in square brackets are PERFORMED, not read: [softly] [whispers] [awe] [tender] [excited] [giggles] [gasp]
  [puzzled] [warm] [urgent] [joyful]. Use them on fireside lines and sparingly on guests. Never write a stage
  action as a cue ("[taking her hand]") — it may be read aloud.

## 3. Scripture, word for word (checked by machine)
- Translation: the Berean Standard Bible (public domain). Your episode's passages are cut for you in
  `passages/E##.txt`; the whole Bible is `tools/bsb.txt` (grep it for any other verse).
- EVERY guest line — Jesus above all — is spoken text that is a word-for-word run of BSB (one continuous stretch;
  part of a verse is fine; you may break a long saying across several consecutive lines/pictures). Jesus never says
  a word the Gospels do not give Him. No invented dialogue for anyone in the story: if the Bible gives a person no
  words, the NARRATOR tells what they did.
- Any quotation of four or more words inside double quotation marks, in ANY line, must be word-for-word BSB. So a
  paraphrase carries no quotation marks, and the children's own chants and sayings are written without them
  (or kept to three words: "Come and see!").
- The NARRATOR mostly READS the passage (word for word, no quotation marks needed), one picture per clause, and adds
  short child-sized bridges. Keep the Bible's own order of events; skip nothing the story stands on; never merge two
  Gospels' wording inside one quoted sentence.
- Run `node tools/vcheck.mjs <script> tools/bsb.txt s2-place-book.txt` (from scripts/season2) until it prints `VCHECK OK`.

## 4. Pictures: the direction grammar
Every story line begins with ONE silent direction in double square brackets, and it is the single most important
thing you write: `NARRATOR: [[THE GALILEE SHORE: <who, exactly, doing what, the light>.]] words…`
- Start with exactly one place name from this script's `# PLACE` lines, in capitals, then a colon. Never two places.
  Copy place lines exactly from the place book; at most 10 per script; propose a new one only if the book truly
  lacks it (same format, under 400 characters, no character's name inside the place name).
- Then ONE readable moment: who is there (see §5), their pose, what their hands are doing, where they look, the
  light and time of day. Say numbers plainly ("exactly SIX stone jars in a row", "twelve baskets", "three crosses,
  small and far"). Name recurring objects the same way every time.
- One picture per ~8–30 spoken words. A long verse is split over two or three pictures (end a line with "…" and
  begin the next with "…"). No picture carries more than about 35 spoken words; the tear-beat may hold in silence
  with a whispered line.
- A guest line with no direction is where the painter invents wrong pictures. Give EVERY guest line a direction too:
  `JESUS(yeshua): [[THE GALILEE SHORE: JESUS standing at the water's edge, one hand held out toward the two fishermen in their boat.]] Come, follow Me…`
- Fireside pictures need no direction, except the remembering-circle (write it exactly in this grammar):
  `NAOMI: [[Above the clay lamp's flame, the glow gathers into the small round remembering-circle of golden light; inside it: <the Season 1 picture>; no text anywhere.]] Watch the lamp — …`
  Always give a spoken cue ("Watch the lamp") in that same line.
- Never camera words in spoken lines. Never ask for lettering, signs, scrolls with readable writing, or maps.
- Period lock (first-century Judea and Galilee): flat roofs, plastered stone, wooden shutters, clay oil lamps,
  scrolls, woven mats, sandals, cloaks. Never tiled roofs, chimneys, glass or paned windows, glass lanterns,
  candlesticks, bound books, forks, chairs with backs at meals (people RECLINE at low tables), European crowns,
  solid gold-disc halos (a halo is a thin soft ring of golden light behind the head, and only on Jesus, His mother Mary and Joseph — owner 2026-11-25), wings on anyone but angels, potatoes/maize/tomatoes, valve trumpets.
- People are visibly Middle-Eastern Jews of the period: warm tan to deep brown skin, dark hair, period dress. No
  blond or blue-eyed Jesus or disciples.

## 5. Who gets painted (the casting rule — this is how wrong people end up in pictures)
The renderer paints a character into a story picture when THAT LINE (narration + direction together) contains the
character's NAME as a whole word — or, for this script's own `# CAST`/`# GROUP` entries, any of their ALIASES — or
when they are the speaker. Characters registered in earlier episodes ride along by NAME into every later episode.
Consequences, all learned the hard way:
1. Name every person who IS in the picture inside the direction, by cast name or alias.
2. When the narration must mention someone who is NOT in the picture, DENY them in the direction with this exact
   sentence form: `No David in this scene.` (one sentence per absent person) — and keep that name out of the rest
   of the direction. Registered names that New Testament wording constantly mentions: DAVID, JACOB, ABRAHAM, ISAAC,
   MOSES, ELIJAH, ADAM, EVE, NOAH, JONAH, SOLOMON, JOSHUA, DANIEL, JOSEPH (the Joseph of Egypt), JUDAH, SAMUEL,
   AARON, RUTH, BOAZ, RAHAB, SARAH, ABEL, CAIN, JEREMIAH, THE SERPENT, THE MESSENGER (never write "the messenger" —
   say "the angel").
3. JESUS is painted wherever a story line says "Jesus" once He is in the script's cast. If the narration speaks of
   Him in a picture He is not in (a crowd talking about Him, a message sent to Him), write `No Jesus in this scene.`
   A pronoun (He, Him, the Teacher) never paints anyone — so a direction must NAME Him to show Him.
4. The two Josephs: Mary's husband is the cast entry JOSEPH OF NAZARETH. In narration "Joseph" alone would paint the
   Joseph of Egypt from Season 1. So in every direction call him only "the carpenter" (his alias — those two words
   together, never "the sleeping carpenter"), and wherever the LINE says "Joseph" add `No Joseph of Egypt in this
   scene.` Joseph of Arimathea is "the man of Arimathea", with the same denial.
5. The three Marys: the mother is MARY; MARY MAGDALENE is called "the Magdalene" inside directions (give her that
   alias in her cast block); THE OTHER MARY is "the grey-haired woman". In a picture with the Magdalene but not the
   mother, write `No Mary of Nazareth in this scene.` and call her only "the Magdalene" there.
   General rule behind 4 and 5: an alias must appear as the same unbroken words to count, and a denial works only
   if the denied name appears nowhere else in that direction.
6. The Johns: JOHN THE BAPTIST is "the Baptizer" in directions; JOHN THE BELOVED is "the beloved disciple" or "the
   young one". Plain "John" paints nobody.
7. God the Father is NEVER a figure: on a `VOICE(atlas)` line the direction shows ONE soft ray of warm light from
   above resting on the person addressed, and says `No figure of the LORD in this scene.` Never write the words
   "the LORD" in a direction for any other reason (they stage a glowing robed figure). The Holy Spirit is only a
   white dove (the Jordan) or wind and small flames (Pentecost).
8. Angels: only GABRIEL has a design. Other angels are "an angel in white, a figure of gentle light, face too bright
   to see, no wings needed" — and declare them as a cast/group entry if they speak.
9. Children in the story are never drawn as Eli; lambs in the story are never Pip. If a boy appears (the boy with
   the loaves), describe him differently from Eli (e.g. "a small boy of about nine in a short undyed tunic, cropped
   curly hair, a cloth lunch-bundle").
10. If a character's look changes within an episode, declare `# FORM — NAME (KEY): design` and use the KEY word in
    every direction that needs that look (e.g. LAZARUS (WRAPPED): bound head to foot in white linen strips).
Run `node --no-warnings tools/castsim.mts <script> tools/registry.json` — it must print `CASTSIM OK` (no leaks), and every WARN must be
either fixed or deliberately right. `--all` prints who is painted on every line; read that list once, top to bottom.

## 6. Songs, interaction, sound
- A song is a run of 4 consecutive short lines (each under 100 characters) alternating ELI / PIP, rhymed couplets,
  no directions inside it. No song before 5:00 of the film and never before the story (§14): the renderer gives the
  first sung run inside 2:00 the signature jingle, and the early films lost their viewers to two minutes of song.
  At most one story song after 5:00, one heart-song after the tear-beat. The liturgy couplet ("Your word is a lamp
  for my feet…") closes every episode unchanged; it no longer opens it.
- The exact phrase "Shout it out!" ends both quiz questions (it makes the film wait for the child's answer).
- Sound effects fire on these words in narration, once per picture: thunder/lightning · splash / "into the sea" /
  plunged · coins / pieces of silver / denarius · knocked / pounded · whirled / rushed past / swooped · shone /
  "light broke" / healed / miracle / "glowed to life". Storm, sea, night and road words choose the background sound.
- Save the words giant / towered / towering / loomed / enormous / vast / mighty / "wall of" for the ONE picture that
  deserves the film's single dramatic camera move (the Inversion, the calmed sea, the stone rolled away…). Do not
  use any of them earlier in the script.

## 7. Feedbacks and feed-forwards (the season's signature)
- Use the ones the thread map assigns to your episode. ONE Primary feedback gets the full remembering-circle, a
  child's spotting line ("The ram!"), Naomi's confirmation, and the verse named aloud. Up to four others get one or
  two lines each. Each must say which earlier night it comes from in a child's words ("the night of the sea").
- [TEXT] links are stated plainly with the verse. [PATTERN] links are offered as noticing: "Many who love this Book
  have noticed…", "Look how the story rhymes…". Never claim more than the Bible does.
- Feed-forwards are PLANTED, never explained: "Tuck that in your treasure-box — we will open it another night."
- The season's game line, once per episode after a feedback lands: "Did you see the promise KEPT?"
- The Thread: follow the thread map's state for your episode in the end card.

## 8. Care rules (from the directing notes — non-negotiable)
- Jesus: reverent, warm, never cute; firm only against hard-heartedness. His face is the registered face.
- Opposition is named individuals acting from fear (Herod, the high priest, "some of the leaders") — never "the
  Jews" as a people; everyone in the story is Jewish, the heroes too.
- Judas: a friend who chose wrongly; sorrow, never a villain; his end is not shown or described.
- Satan: a smooth voice and a long shadow on the ground. Never a body, horns, or a monster.
- Sickness, death and the cross: the meeting and the mercy are the picture, never the wound. No blood, nails,
  whips, corpses, or weapons raised. The cross only far off, in silhouette. Children are told beforehand that the
  dark night ends in joy. Modesty always: everyone fully and loosely clothed; no bare chests (fishermen wear their
  tunics), baptism is shown standing in the river clothed, wet to the waist.
- Nothing frightening in close-up: storms, demons, soldiers and tombs are seen wide, with a held hand in the words.
- Say only what the Bible says. Where you add a "maybe" (what someone felt, what the road was like), Naomi marks it
  as imagining: "we can imagine…".

## 9. Before you hand a script in
1. `node tools/vcheck.mjs <script> tools/bsb.txt s2-place-book.txt` → `VCHECK OK`.
2. `node --no-warnings tools/castsim.mts <script> tools/registry.json` → `CASTSIM OK`, warnings read and resolved; totals inside §1.
3. Read your own script once as a five-year-old would hear it (no picture) and once as the painter (directions
   only): is each picture one clear moment, in the right place, with only the right people, in the Bible's order?
4. Check the ending lines against the skeleton in §1, and the tease against the thread map's tease chain.
5. `node --no-warnings tools/firstfive.mts <script>` → `FIRSTFIVE OK`, then tick the script half of
   `../first-five-minutes-checklist.md` (§14).

## 10. Pace and fireside (owner's direction, 2026-11-21 — this section OVERRIDES §1 sizes and §6 where they differ)

The films were playing one picture every ten seconds and stopping the story for long fireside talk. A film that
holds a child changes its picture about every five seconds and never leaves the story for long.

### Pace — the story is told shot by shot
- One story line = one shot = about five seconds. A NARRATOR or guest line carries AT MOST 16 spoken words.
  Split a longer verse at its clause boundaries into consecutive lines, each with its own `[[direction]]`
  (each guest line is still a word-for-word run of the BSB; the split falls where the verse breathes).
- 90–120 story pictures per episode. castsim prints "story lines over 22 words" — that number must be 0.
- Every direction names its scale right after the place name, and no two neighbours share a scale:
  `wide:` (the place, figures small) · `medium:` (two or three people, waist up) · `close on` (ONE face, the
  feeling named: "close on MARY's face — wonder and worry together") · `detail:` (hands or one object: the dipper
  falling, a tiny fist round a finger, three open caskets).
- At least one story shot in three is a close-up on a face. The big moment of a scene gets three shots:
  wide, close, detail.
- A line under about 2.5 seconds (five or six words) is folded into its neighbour by the renderer and its
  direction is lost — keep directed lines at seven words or more.

### Fireside — shorter, wittier, and every interruption earns its place
- Between two stretches of story: at most THREE fireside lines, about 30 spoken words together. The only longer
  blocks are the lesson before the quiz and the close (the opening has no liturgy any more — §14).
- Every interruption does ONE job: a laugh, the question a child would really ask, or an insight (a feedback to
  an earlier night, or a feed-forward tucked in the treasure-box). A line that only repeats what the narrator
  just said is cut.
- ELI and PIP: 12 words or fewer. NAOMI: 25 or fewer (a Scripture quotation or a "watch the lamp" look-back may
  run longer).
- Spontaneous, like three people who know each other: they interrupt ("Wait wait wait —"), finish each other's
  sentences, guess ahead and get it wrong, tease. Pip counts things and mishears big words. Naomi answers one
  question an episode with a question, and is allowed to be funny.
- ELI is the enthusiast — the one who cannot sit still. EVERY Eli line starts with a delivery cue
  (`[excited]`, `[gasps]`, `[laughs]`, `[awe]`, `[curious]`, `[playfully]`, `[whispers]`): a line without a cue
  is voiced by the flat standard model, a line with one by the expressive model. Give him exclamations,
  names called twice ("Naomi! NAOMI!"), and the big realisations.
- Songs must RHYME. The renderer now sings only a run of four or more short fireside lines in which
  neighbouring (or alternate) lines rhyme; unrhymed quick exchanges of any length are plain speech. castsim
  `--all` lists each run as SONG or TALK — check that your songs say SONG and your banter says TALK.

### Size
- Superseded by §14.9 (10–12 minutes, about 1,400–1,700 spoken words, fireside no more than a quarter).

### Titles
- The episode title leads with the hero and the miracle, with the two words a parent searches for in capitals:
  "The Night JESUS Was BORN", "JESUS Calms the STORM". It is filed as
  `The Lamp & The Thread — S2E01: The Night JESUS Was BORN`; the YouTube title becomes
  "The Night JESUS Was BORN | Bible Stories for Kids" automatically.
- NAOMI is love and warmth, and her tone follows the moment (owner, 2026-11-21). Her voice settings carry the warmth
  (stability 0.3, style 0.75). Give each line the delivery its moment needs, and vary it — never the same cue three
  lines running: [cheerfully] for the liturgy calls and the quiz · [excited] when a promise clicks ("the forever-throne!")
  · [awe] for a wonder or a look-back · [whispers] for a secret · [solemnly] before Scripture that carries weight ·
  [playfully] when she teases or answers with a question · [laughs] once or twice · [tenderly] to a child's deep
  question and "little one, by your lamp" · [softly] at the hush and "Lamp down low". A plain teaching line (the lesson,
  an explanation) stays uncued — that is her everyday voice. PIP likewise: [giggles], [awe], [whispers], [curious],
  [excited] as the moment asks.

## 11. Picture cues — Bible pictures over the fireside, and pictures shared between episodes (2026-11-23)

A direction that BEGINS with one of four capital words decides where the line's picture comes from. A line with a
cue is always exactly one picture. On a NAOMI / ELI / PIP line the voices stay in the lamp room and the screen shows
the story.

- `NAOMI: [[SHOW: THE STABLE: close on the baby asleep, a lamb beside the manger.]] He was born where lambs are born.`
  A fireside line played over a full-screen story picture. Write the direction exactly like a narrator shot (place,
  scale, who, doing what). Rule of thumb: whatever Naomi DESCRIBES gets a picture; the lamp room is for reactions,
  questions and jokes. A cue line needs seven spoken words or more, or the picture flashes by.
- `NAOMI: [[RECALL s1e29/the-shepherd-anointed: <what it shows, in case the gallery has no picture>.]] Watch the lamp — …`
  A look-back. The picture is the REAL frame of that earlier night, lifted from the gallery; nothing is painted, so
  it cannot drift. Keep the spoken cue "Watch the lamp". It is tinted amber and opens with a soft chime.
- `NAOMI: [[AHEAD s2e08/five-loaves: THE GREEN HILLSIDE: detail: … No people anywhere.]] Tuck that in your treasure-box.`
  A look-ahead to a night not yet told. The picture is painted NOW and kept. Use objects and places only — never a
  person whose look a later episode has still to register (and never the grown JESUS before His own episode).
- `NARRATOR: [[KEEP s2e08/five-loaves: THE GREEN HILLSIDE: detail: … No people anywhere.]] …`
  In the episode the picture belongs to: the same key, the same direction. If an earlier night painted it AHEAD,
  that very picture is used, so the promise and its keeping are one frame. If not, it is painted here and kept, so
  later episodes can RECALL it. Mark five or six key pictures of every new episode with KEEP.
- Keys are `<episode>/<slug>`: `s2e06/six-stone-jars`. One key, one picture, for the whole series.
- Limits per episode: at most three RECALLs and three AHEADs; the remembering-circle direction (§4) is still right
  for the ONE moment the lamp itself is the picture.
- Check: `node --no-warnings tools/cuecheck.mjs . ../season1 --gallery <keys.txt>` → `CUECHECK OK`. It fails a RECALL
  nothing keeps, and an AHEAD whose episode has no KEEP line. castsim treats every cue line as a story picture.
- Season 1 is already filmed: its frames enter the gallery by hand on the server
  (`gallery.mjs add <clipId> <beat> <key> --apply`), and after any repaint `gallery.mjs sync <clipId> --apply`.

## 12. Name the other nights aloud; let feeling, light and weather tell the story (owner's direction, 2026-11-23)

- Every RECALL names its episode in the spoken line, so a family can go and watch it: "…in our story David the
  Shepherd King." Every AHEAD says "in a story still to come" and names it. Titles are spoken WITHOUT quotation
  marks (vcheck reads four quoted words as Scripture) and without a character's registered name if that person
  must not be in the picture (castsim fails it). After "Follow the light!", Naomi gives one line sending viewers
  to the earlier stories. Made-for-kids videos have no end screens or cards — the spoken line is the only link.
- Feeling: each main character has a visible journey of feeling, named in the directions at both ends (Mary:
  startled → at peace; Joseph: hurt → sure; the shepherds: bored → terrified → wild joy; the Magi: weary →
  delighted). A close-up always names the feeling.
- Environment: every new place gets one line of weather or air in its first direction (breath steaming in the
  cold, wind tugging cloaks, dust gold in low sun, lamp-smoke, sand hissing off dunes).
- Effects the renderer plays from the WORDS — spend them on purpose, once each where noted:
  - `Palette: honey gold.` / `Palette: sunset amber.` in a direction grades that act; `Palette: natural …` ends it.
  - Paint-into-being (two per film, first two matches): narration with "light burst", "burst across",
    "glowed to life", "came alive", "bloomed into".
  - The one dolly-zoom: the FIRST story line containing giant / towering / vast / mighty / enormous. Keep those
    words out of every earlier line and direction.
  - Camera jolt: fell, shook, burst, struck. Chime: shone, glowed to life. Knock: knocked.
- Music is composed for the film, not picked from loops. In the header write `# SCORE — GLOBAL:` (the ensemble and
  ONE melody that returns), `# SCORE — NEVER:` (what must not be heard), and one `# SCORE — NAME:` line per act
  saying how it should FEEL and how it changes (start → turn → end), as comma-separated phrases. Put
  `Music: NAME.` at the end of the direction where that act begins. 8–12 sections a film; a section runs to the
  next marker. Section names must not be a character's or group's name (the casting would paint them).
  Without `# SCORE` lines the old mood loops play.

## 13. The story holds the screen (owner's direction, 2026-11-23 — overrides §10 "Fireside" where they differ)

- The Bible story and its pictures are the film. The lamp room is SEEN for under ten seconds at the start
  ("who lights the lamp?" spoken over the story picture, and the answer — and on the answer one of Eli, Pip or Naomi is SEEN lighting the clay lamp with a small flame on a twig, the sign that the show has begun (owner, 2026-11-26); give that line a direction saying so — nothing more; §14.2 sets when: between 0:20 and 0:45, about five seconds), and then only in the closing gathering, where Naomi,
  Eli and Pip bring the story together playfully: what was the trick, who did what, the game's answer, the one
  clear thing, the verse, the song.
- Every fireside line between those two moments is spoken OVER a story picture: `[[SHOW: …]]` when the words
  describe something new, `[[HOLD]]` when they react to the picture already showing
  (`ELI: [[HOLD]] [excited] There it is! The promise!`). At most two HOLD lines in a row, about ten seconds — and in
  the first five minutes the picture with its HOLDs stays inside §14.4's limits (8 s on a still, 10 s moving).
- castsim prints "LAMP ROOM on screen": keep it under a quarter of the words, all of it at the two ends.
- ELI is eager and enthusiastic, never angry: he guesses ahead, cheers, asks because he wants to know. No
  accusing lines ("That's a LIE!", "Why didn't anybody…"); in sad moments he is hushed and hopeful. His cues are
  [excited] [curious] [awe] [cheerfully] [whispers] — never [angry], [shouting] or [indignant].
- Modesty wording: say what a person wears AND what they never wear ("no cloth of any kind — never a towel,
  never a wrap"); the painter turns "a wrap of light" into a bath towel.
- A quick exchange in the closing gathering must not rhyme by accident (castsim `--all` must list it as TALK),
  and the "before bed" line stays over 100 characters so it is not pulled into the closing song.

## 14. The first five minutes (owner's direction, 2026-11-27 — Season 1 re-writes and Season 2 alike; overrides §1, §6, §10 and §13 where they differ)

The owner: "implement the writing and rendering style that will hold viewers in the first 5 minutes." What we
measured: the first films kept viewers for about a sixth of their length (S1E01 13:10, average view 2:15; S1E02
9:02, average 0:43), and S1E01's story began at 2:22, after the lamp song. Faults found since: songs and greetings
before the story; the lamp room on screen too long; one picture every ten seconds and single pictures held far
longer; music holes (an S2E01 render: 45 s near-silent); a hook and title card that open on a still and a
blurred cast sheet. YouTube counts who is still watching at 0:30 ("Intro") and reads it as whether the opening kept
the promise of the title and thumbnail; it advises moving the compelling content earlier, recommends on viewer
satisfaction and not watch time alone, and raises high-quality made-for-kids videos (sources at the end). A child
who is still looking after the first minute grows more likely to keep looking with every second (attentional
inertia). So the work is in the opening. Every time below is FILM time; `tools/firstfive.mts` prints it.

### 14.1 What plays before your first line (the renderer as it is today)
- 0:00 the HOOK: 3.5–5 s of the still nearest 70% of the film under a slow push-in, with the `# REPEATABLE` line
  whispered over a dark riser. Then the TITLE CARD: 3.5 s, the title over the cast sheet, blurred and darkened
  (a plain indigo card when there is no sheet). Your first line starts at about 0:07. Until the owner orders a
  renderer change, the editor replaces both (§14.8). (A renderer change that cuts a cold open from 2–3 moving
  shots with the title over the last, and adds second framings to long scenes, is in preparation; once it is
  live, the editor checks what it did instead of rebuilding.)
- A picture whose direction contains "no people", "no one in", "no person in", "no figure(s) in / anywhere" (or
  "unfallen", "fig-leaf") is NEVER animated: it plays as a still with a 6% push-in. Safety sentences count — "no one
  in the picture is hit" froze the whole S1E05 feast. A RECALL is always a still.
- A picture runs until the next directed line; each HOLD line lengthens it. An animated clip lasts at most 15 s;
  past that it is slowed, then frozen. The first sung run inside 2:00 is given the signature jingle.
- So write guards positively where a picture should move ("they sit side by side, hands round their cups"; "the
  three only tug at the basket and turn away"), and keep "No people anywhere." for pictures that must stay still
  (an empty place, where the animator would invent a visitor).

### 14.2 The clock
- **0:05 — the hook** is the most striking MOVING picture of the film and the one the title and thumbnail promise
  (Noah's Ark → the animals two by two at the door; the Nativity → the gathered stable). Never the lamp, a still, an
  empty place, or the sad or dark tear-beat. Name it: `# NOTE — HOOK: line NN — <what it shows>`. `# REPEATABLE`,
  whispered over it, is six words or fewer and makes sense to a child who has never heard the story.
- **0:10 — the first line**: NARRATOR, a story picture that MOVES (people or animals doing something, no still-only
  wording), and a question the child wants answered, inside its first eight spoken words if you can (fail: no
  question heard by 0:15). "Two tiny snails climb a ramp… Where is everybody going?"
- **0:15** a story picture is on screen, and from here to 5:00 every picture is the story except the lighting.
- **0:45 — the game** is set up: Naomi's game line over a story picture (SHOW), Pip's echo (HOLD) — two lines,
  about 30 words; the answer must be countable in the pictures (`Pip will check at the end`).
- **0:20–0:45 — the lamp room, once**: "Quick — who lights the lamp?" over the story picture (HOLD), then only the
  answer in the room — the lighting line, 7–12 words, about 5 s, never more than 10 s — and straight back to the
  story. Never before 0:20; never again until the closing gathering.
- **1:00** a first wonder (a gasp or a laugh on a moving picture: a sound-effect or paint-into-being word, a
  creature, a reveal), the first close-up on a face with its feeling named, the hero seen clearly (alone, medium or
  close) before he matters, and two open loops planted (§14.3). **1:30** the first real laugh (Pip).
- **5:00** what the title promises is on screen in full (the animals walking in, the baby in the manger); a first
  glimpse of it came in the first 30 s.
- **The turning point** (the ARC `TURN: "…"`) comes no later than 70% of the running time, by the clock.

### 14.3 Open loops — give the child a reason to wait
- By 1:00 plant at least two questions the film will answer, in a child's words: the opening question, the game
  ("Pip will check at the end"), "Wait till you see…", "Remember them. We shall need them."
- In the first five minutes close a small loop at least every two minutes (asked and answered on screen: "So what
  was wrong?" → "Something was wrong with hearts.") and keep one big loop open across the middle. Every loop opened
  in the first minute is paid, and named again when it pays ("The snails made it!").
- A loop is honest: no fake danger, no "you won't believe", no promise the film does not keep.

### 14.4 Something changes every 6–8 seconds (to 5:00)
- A new picture, or a moving picture with clear action, at least every 6–8 s. One picture with its HOLD lines lasts
  at most **8 s if still, 10 s if moving** (one line of about 18 / 23 spoken words). When reactions would run longer, give the
  reaction its own SHOW of what it talks about (Pip's "Is there cake?" → `PIP: [[SHOW: THE FEASTING TOWN: detail:
  the honey-cakes heaped on the low table…]]`, seven words or more so it does not flash by).
- At most one picture in three still-only, never three in a row, never the first.
- One picture in three a `close on` a face, the feeling named.
- No single voice for more than 20 s (about 45 words): break a long NARRATOR, VOICE or angel run with a child's line
  or a sound word. Changes of speaker, children's and women's voices, laughter and sound effects draw a small
  child's eyes to the screen; long adult-male stretches, still shots and long slow zooms go with looking away.
- A pause phrase ("Shout it out!", "Say it with me" — 2.5 s of waiting) sits on a new or moving picture; the answer
  comes on the next picture.

### 14.5 Sound under the opening
- `Music: NAME.` on the first line; that `# SCORE —` section is lively and warm ("a curious tiptoe tune, plucked oud
  and one skipping flute, a smile in it") — never "hushed", "near silence", "held breath", "stillness", or a solo
  instrument "slowly". No hush longer than 3 s in the first five minutes; no dead air under the hook or the title.
- One sound-effect word (§6) in the first minute if the story allows.
- No song before 5:00 and none before the story (§6).

### 14.6 Never in the first five minutes
- A song or jingle; a greeting ("Hello lamplighters, welcome back"); a recap of last time; "today we will learn";
  channel talk ("before we start", "don't forget to like" — "Like and follow" belongs to the end card only); a
  lamp-room conversation.
- A title card over a still or a cast sheet, or any branded card before the first story picture.
- A hook that is frightening, sad, dark or still; a title or thumbnail promising what the first minutes do not show.
- A Scripture quotation or explanation of more than 25 words over one picture; a big word explained in more than
  one line.

### 14.7 Holding a child is not overstimulating — where the line is
Keep the series' voice: gentle, faithful, warm. Nine minutes of a fast, fantastical cartoon (a complete change of
scene about every 11 s, characters rushing constantly) left 4-year-olds doing worse on self-control and
working-memory tasks straight afterwards, where a slower educational cartoon (a scene change about every 34 s) did
not (Lillard & Peterson 2011). Paediatricians advise against fast-paced programmes because young children
understand them less well (AAP 2016); for preschoolers, what a child can follow is what holds their eyes; and
YouTube rates hard-to-follow and sensational videos as low quality. So:
- **Change the shot, not the world.** Shots change every 5–8 s; the PLACE stays for at least 30 s (S1E05's feasting
  town holds about 1:40). One thing happens at a time; a child can always say where we are and who is there.
- **Calm motion.** Slow camera, one dolly-zoom per film, jolts only on the jolt words, no flashing or strobing light,
  no loud sudden hits (`# SCORE — NEVER`), even loudness.
- **Excitement from the story** — a question, a creature, a face, a joke — never from speed, volume or fake danger.
- **The film may slow after the turning point**: at the tear-beat and the bedtime close a meaningful picture may
  hold 12 s.

### 14.8 After the render: the editor's opening pass (until the renderer is changed)
- Open on the `# NOTE — HOOK` picture's MOVING clip at the hook's exact frame count (`preroll.mjs --hero <beat>
  --apply --force`; on animated films `/root/preroll38.mjs`, since stock preroll chooses only among stills).
- Rebuild `card_open.mp4` with the title over moving story footage instead of the blurred cast sheet — same frame
  count, size, rate and codec, so `plan.lead`, the voice and every caption stay where they are.
- Sample 0:00–5:00 (every 0.5 s to 0:30, every second after) and list every stretch over 8 s without a visible
  change. Fix with a second framing cut from the same still (the beat becomes a two- or three-shot clip; no
  generation), or by putting a HOLD line on a neighbouring picture it talks about; re-animate only with the
  owner's spend.
- Measure the music stem over 0:00–5:00 in 1 s windows: no window of 2 s or more 30 dB under its median outside a
  written hush; fill a hole with a crossfaded repeat of the film's own movement, speech ducking kept.
- The thumbnail is a frame of the first five minutes (look book). Lines are never cut without the owner.

### 14.9 Length
- Unless the owner chooses another length for the episode: 10–12 minutes, about 1,400–1,700 spoken words (S2E01:
  1,558 words made an 11:02 film); fireside no more than a quarter of the words. An episode is part of the hour a
  day paediatricians suggest for 2-to-5-year-olds, watched with a parent (AAP 2016).
- A longer film (the owner's "middle length", about 14 minutes — S1E05) plants a second big loop by its halfway
  point. The channel's losses came in the opening; past it, length is what the story earns.

### 14.10 Check
`node --no-warnings tools/firstfive.mts <script>` from scripts/season2 → `FIRSTFIVE OK` (`--all` prints every line
of the first five minutes with its film time, picture kind and STILL marks; its estimates run about 10% long).
Then tick `../first-five-minutes-checklist.md` against the script, and after the render against the film.

Sources read for this section (2026-11-27): YouTube Help, "Measure key moments for audience retention"
(support.google.com/youtube/answer/9314415) · YouTube Help, "How YouTube recommendations work" (answer/16089387) ·
YouTube, "Best practices for kids & family content" (answer/10774223 and its PDF guide) · YouTube Official Blog,
"YouTube Creator Playbook tips: the first 15 seconds" (2011) · L. Alwitt, D. Anderson, E. Lorch, S. Levin,
"Preschool children's visual attention to attributes of television", Human Communication Research 7 (1980), abstract
· D. R. Anderson, "Children's attention to television", Encyclopedia of Communication and Information · A. Lillard &
J. Peterson, "The immediate impact of different types of television on young children's executive function",
Pediatrics 128 (2011) 644–649 · AAP Council on Communications and Media, "Media and Young Minds", Pediatrics 138(5)
(2016) e20162591.
