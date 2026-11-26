# Season 2 Writers' Brief — everything learned making Season 1, as rules

Read with: `s2-thread-map.md` (what each episode is and what it unlocks), `s2-place-book.txt` (the sets),
`../cast-book.md` (the people), `../nt-directing-notes.md` (the season's directing spine and care rules),
`../series-bible.md` (typology guardrails). Model scripts for FORMAT: `s2e01-the-light-comes-down.txt` (this
season) and `../season1/s1e17-through-the-sea.txt` (the Season 1 standard). Where an older document disagrees with
this brief (word counts, template tokens, ESV wording), THIS BRIEF WINS — it records what production taught us.

## 1. Size and shape
- 1,900–2,300 SPOKEN words (directions and # lines not counted) — about 11–13 minutes — and 60–75 story pictures. Every picture is one line. (castsim prints both totals.)
- A script is plain text, one speech per line: `SPEAKER: words`. No blank lines inside the body, no template tokens
  (`{{…}}` are retired — write the liturgy out in full, exactly as in the model script).
- Header, in this order: `# S2E## — Title` · `# PROMISE:` (one sentence) · `# REPEATABLE — "…"` ·
  `# ARC — WANT: … | NEED: … | TURN: … | TEAR-BEAT: … (~70%)` · `# SCRIPTURE:` line (copy from the model) ·
  `# CAST —` blocks · `# FORM —` lines (only if a look changes) · `# GROUP —` blocks · `# PLACE —` lines ·
  `# NOTE — GOD:` · `# NOTE — JESUS:` · `# NOTE — RESTRAINT:` (what is never shown tonight).
- Fixed skeleton: cold open (NARRATOR, 2–3 pictures, the hook) → lamp liturgy (the six fixed lines, word for word
  from the model, Naomi's fourth line adapted to tonight) → treasure-box remembering → the story in the Bible's own
  order → songs (see §6) → "So, little ones — tonight's one clear thing:" → "And you, little one, by your lamp —"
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
  no directions inside it. One story song near the middle, one heart-song after the tear-beat. The liturgy couplets
  ("Your word is a lamp for my feet…") open and close every episode unchanged.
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
  blocks are the opening liturgy, the lesson before the quiz, and the close.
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
- 2,300–2,900 spoken words, of which the fireside is no more than one third.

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
  ("who lights the lamp?" and the answer — and on the answer one of Eli, Pip or Naomi is SEEN lighting the clay lamp with a small flame on a twig, the sign that the show has begun (owner, 2026-11-26); give that line a direction saying so — nothing more), and then only in the closing gathering, where Naomi,
  Eli and Pip bring the story together playfully: what was the trick, who did what, the game's answer, the one
  clear thing, the verse, the song.
- Every fireside line between those two moments is spoken OVER a story picture: `[[SHOW: …]]` when the words
  describe something new, `[[HOLD]]` when they react to the picture already showing
  (`ELI: [[HOLD]] [excited] There it is! The promise!`). At most two HOLD lines in a row, about ten seconds.
- castsim prints "LAMP ROOM on screen": keep it under a quarter of the words, all of it at the two ends.
- ELI is eager and enthusiastic, never angry: he guesses ahead, cheers, asks because he wants to know. No
  accusing lines ("That's a LIE!", "Why didn't anybody…"); in sad moments he is hushed and hopeful. His cues are
  [excited] [curious] [awe] [cheerfully] [whispers] — never [angry], [shouting] or [indignant].
- Modesty wording: say what a person wears AND what they never wear ("no cloth of any kind — never a towel,
  never a wrap"); the painter turns "a wrap of light" into a bath towel.
- A quick exchange in the closing gathering must not rhyme by accident (castsim `--all` must list it as TALK),
  and the "before bed" line stays over 100 characters so it is not pulled into the closing song.
