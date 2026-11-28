// Build 45 finishing tools — Shorts from a finished video, and the thumbnail
// maker. The pure halves (src/lib/server/finish/shorts-plan.ts, thumb-style.ts)
// are loaded as they are, and the last tests run the EXACT production ffmpeg
// arguments on a small synthetic video.
// Run: node --test scripts/finish-shorts-thumb.test.mjs   (ffmpeg + ffprobe on PATH)
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = path.resolve(import.meta.dirname, "..");
const SRV = path.join(ROOT, "src/lib/server");
const S = await import(pathToFileURL(path.join(SRV, "finish/shorts-plan.ts")).href);
const T = await import(pathToFileURL(path.join(SRV, "finish/thumb-style.ts")).href);
const O = await import(pathToFileURL(path.join(SRV, "opening.ts")).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "finish-st-"));

let seed = 11;
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);

/** A spoken film: sentences of 4–14 words, a breath between them, a scene every few sentences. */
function film(totalSec, { lead = 0, punct = true } = {}) {
  const words = [];
  const beats = [];
  let t = lead + 0.4;
  let beatStart = lead;
  let n = 0;
  while (t < totalSec - 8) {
    const len = 4 + Math.floor(rnd() * 11);
    for (let k = 0; k < len; k++) {
      const d = 0.18 + rnd() * 0.3;
      const last = k === len - 1;
      const mark = !punct ? "" : last ? (n % 7 === 3 ? "?" : n % 5 === 2 ? "!" : ".") : "";
      words.push({ w: `w${words.length}${mark}`, s: +t.toFixed(3), e: +(t + d).toFixed(3) });
      t += d + (last ? 0.5 + rnd() * 0.6 : 0.04 + rnd() * 0.08);
    }
    n++;
    if (n % 3 === 0) {
      beats.push({ start: beatStart, end: +(t - 0.2).toFixed(3) });
      beatStart = +(t - 0.2).toFixed(3);
    }
  }
  beats.push({ start: beatStart, end: totalSec });
  return { words, beats };
}

function checkGuarantees(wins, { duration, count, seconds, words }) {
  assert.ok(wins.length <= count, "never more than asked");
  const min = Math.min(S.minLengthFor(seconds), duration);
  let prevEnd = -1;
  for (const w of wins) {
    const len = w.end - w.start;
    assert.ok(w.start >= 0 && w.end <= duration + 0.001, `inside the film: ${JSON.stringify(w)}`);
    assert.ok(len >= min - 0.001 && len <= Math.min(seconds, duration) + 0.001, `length ${len.toFixed(2)} within ${min}..${seconds}`);
    assert.ok(w.start > prevEnd, "windows are in film order and never overlap");
    prevEnd = w.end;
    if (words && (w.snap === "sentence" || w.snap === "word")) {
      for (const x of words) {
        assert.ok(!(x.s < w.start - 0.006 && x.e > w.start + 0.006), `starts mid-word: ${w.start} in ${x.s}-${x.e}`);
        assert.ok(!(x.s < w.end - 0.006 && x.e > w.end + 0.006), `ends mid-word: ${w.end} in ${x.s}-${x.e}`);
      }
    }
  }
}

test("with words: every Short starts on a sentence start and ends on a sentence end", () => {
  const duration = 300;
  const { words, beats } = film(duration, { lead: 9 });
  const starts = new Set(), ends = new Set();
  words.forEach((w, i) => {
    if (i === 0 || /[.!?]$/.test(words[i - 1].w)) starts.add(w.s);
    if (/[.!?]$/.test(w.w)) ends.add(w.e);
  });
  for (const count of [1, 2, 3, 4, 5]) {
    for (const seconds of [20, 30, 45, 60]) {
      const wins = S.pickShorts({ duration, count, seconds, words, beats, turn: 9 + 280 * 0.7 });
      if (count * seconds <= duration * 0.8) assert.equal(wins.length, count, `a 5-minute film has room for ${count} x ${seconds}s`);
      else assert.ok(wins.length >= 3, `${count} x ${seconds}s: ${wins.length}`);
      checkGuarantees(wins, { duration, count, seconds, words });
      for (const w of wins) {
        assert.equal(w.snap, "sentence");
        assert.ok([...starts].some((s) => s - w.start >= -0.006 && s - w.start <= 0.16), `start ${w.start} is a sentence start`);
        assert.ok([...ends].some((e) => w.end - e >= -0.006 && w.end - e <= 0.31), `end ${w.end} is a sentence end`);
      }
    }
  }
});

test("the strongest moments win: the hook, a question, the turning point", () => {
  const words = [];
  const say = (t, text) => {
    for (const w of text.split(" ")) {
      words.push({ w, s: t, e: t + 0.3 });
      t += 0.34;
    }
    return t + 0.9;
  };
  const filler = (t, until) => {
    let k = 0;
    while (t < until) t = say(t, `and so the day went on quietly number ${k++}.`);
    return t;
  };
  let t = filler(1, 60);
  const hookAt = t;
  t = say(t, "This is the night everything changed.");
  t = filler(t, 150);
  const askAt = t;
  t = say(t, "Who could ever have guessed it?");
  t = filler(t, 280);
  const beats = [{ start: 0, end: hookAt - 0.5 }, { start: hookAt - 0.5, end: 110, hook: true }, { start: 110, end: 300 }];
  const one = S.pickShorts({ duration: 300, count: 1, seconds: 30, words, beats });
  assert.equal(one.length, 1);
  assert.ok(Math.abs(one[0].start - hookAt) < 0.2, `the single Short is the hook (${one[0].start} vs ${hookAt})`);
  assert.ok(one[0].why.includes("the hook"));
  const two = S.pickShorts({ duration: 300, count: 2, seconds: 30, words, beats });
  assert.ok(two.some((w) => Math.abs(w.start - askAt) < 0.2 && w.why.includes("opens on a question")), JSON.stringify(two));
  const turn = S.pickShorts({ duration: 300, count: 1, seconds: 30, words, beats: [], turn: 222 });
  assert.ok(turn[0].start <= 222 && turn[0].end >= 222 || turn[0].why.includes("opens on a question"), JSON.stringify(turn));
  const onlyTurn = S.pickShorts({ duration: 300, count: 1, seconds: 30, words: words.filter((w) => !/\?$/.test(w.w)), beats: [], turn: 222 });
  assert.ok(onlyTurn[0].start <= 222 && onlyTurn[0].end >= 222 && onlyTurn[0].why.includes("the turning point"), JSON.stringify(onlyTurn));
});

test("a sentence longer than the Short ends on a whole word, never inside one", () => {
  const words = [];
  let t = 2;
  for (let i = 0; i < 400; i++) {
    words.push({ w: `run${i}`, s: +t.toFixed(3), e: +(t + 0.33).toFixed(3) });
    t += 0.36; // one unbroken run: no punctuation, no pause
  }
  const wins = S.pickShorts({ duration: 150, count: 2, seconds: 20, words });
  assert.ok(wins.length >= 1);
  checkGuarantees(wins, { duration: 150, count: 2, seconds: 20, words });
  assert.equal(wins.length, 2);
  assert.ok(wins.every((w) => w.snap === "word"), JSON.stringify(wins));
});

test("unpunctuated transcripts are split on pauses", () => {
  const { words, beats } = film(200, { punct: false });
  const wins = S.pickShorts({ duration: 200, count: 3, seconds: 30, words, beats });
  assert.equal(wins.length, 3);
  checkGuarantees(wins, { duration: 200, count: 3, seconds: 30, words });
});

test("without words: evenly spread, moved onto silences; plain even cuts with none", () => {
  const silences = [];
  for (let t = 7; t < 600; t += 9.5) silences.push({ s: t, e: t + 0.8 });
  const wins = S.pickShorts({ duration: 600, count: 4, seconds: 40, silences });
  assert.equal(wins.length, 4);
  checkGuarantees(wins, { duration: 600, count: 4, seconds: 40 });
  for (const w of wins) {
    assert.equal(w.snap, "silence");
    assert.ok(silences.some((x) => w.start >= x.s - 0.006 && w.start <= x.e + 0.006), `start ${w.start} lies in a silence`);
    assert.ok(silences.some((x) => w.end >= x.s - 0.006 && w.end <= x.e + 0.006), `end ${w.end} lies in a silence`);
  }
  // spread over the film, not bunched at its head
  assert.ok(wins[0].start < 150 && wins[3].start > 450);
  const even = S.pickShorts({ duration: 600, count: 5, seconds: 60 });
  assert.equal(even.length, 5);
  checkGuarantees(even, { duration: 600, count: 5, seconds: 60 });
  assert.ok(even.every((w) => w.snap === "even" && Math.abs(w.end - w.start - 60) < 0.01));
});

test("short films: fewer Shorts than asked, never an overlap; a film under the length is one Short", () => {
  const whole = S.pickShorts({ duration: 25, count: 3, seconds: 60 });
  assert.deepEqual(whole.map((w) => [w.start, w.end]), [[0, 25]]);
  const tight = S.pickShorts({ duration: 70, count: 5, seconds: 30 });
  assert.ok(tight.length >= 1 && tight.length <= 3, String(tight.length));
  checkGuarantees(tight, { duration: 70, count: 5, seconds: 30 });
  assert.deepEqual(S.pickShorts({ duration: 0, count: 1, seconds: 30 }), []);
  // out-of-range asks are clamped to 1–5 and 20–60
  const clamped = S.pickShorts({ duration: 900, count: 50, seconds: 500 });
  assert.equal(clamped.length, 5);
  assert.ok(clamped.every((w) => w.end - w.start <= 60.001));
});

test("picker invariants hold on random films", () => {
  for (let run = 0; run < 60; run++) {
    const duration = 30 + Math.floor(rnd() * 900);
    const { words, beats } = film(duration, { lead: rnd() * 12, punct: rnd() > 0.3 });
    const count = 1 + Math.floor(rnd() * 5);
    const seconds = 20 + Math.floor(rnd() * 41);
    const sparse = rnd() > 0.7 ? words.filter((_, i) => i % 40 < 12) : words;
    const wins = S.pickShorts({ duration, count, seconds, words: sparse, beats, turn: duration * 0.7 });
    checkGuarantees(wins, { duration, count, seconds, words: sparse });
  }
});

test("silencedetect output becomes intervals", () => {
  const err =
    "[silencedetect @ 0x1] silence_start: 8.99979\n[silencedetect @ 0x1] silence_end: 10.0002 | silence_duration: 1.00042\n" +
    "[silencedetect @ 0x1] silence_start: 18.9998\n[silencedetect @ 0x1] silence_end: 20 | silence_duration: 1\n[silencedetect @ 0x1] silence_start: 38.5\n";
  assert.deepEqual(S.parseSilences(err, 40), [{ s: 8.99979, e: 10.0002 }, { s: 18.9998, e: 20 }, { s: 38.5, e: 40 }]);
});

test("the Shorts recipe draws no text except the free-plan mark", () => {
  for (const layout of S.SHORTS_LAYOUTS) {
    const plain = S.shortsFilter(layout);
    assert.ok(!/drawtext|ass=|subtitles/.test(plain), plain);
    assert.match(plain, /fps=30/);
    assert.match(plain, /1080:1920/);
    assert.match(S.shortsFilter(layout, "wm.ass"), /,ass=wm\.ass,format=yuv420p\[v\]$/);
  }
  assert.match(S.shortsFilter("fit"), /boxblur/);
  assert.match(S.shortsFilter("fill"), /crop='min\(iw,ih\*9\/16\)'/);
  const ass = S.shortsWatermarkAss(60);
  assert.match(ass, /Style: WM,DejaVu Sans,46,/); // render.ts withWatermark at 1920 high: 2.4% = 46 px, 23 px margins
  assert.match(ass, /Dialogue: 1,0:00:00\.00,0:01:01\.00,WM,,0,0,0,,virafold\.ai/);
  const a = S.shortsArgs({ src: "in.mp4", out: "out.mp4", start: 12.345, end: 42.345, layout: "fit", hasAudio: false });
  assert.ok(a.includes("-an") && !a.includes("-af"));
  assert.equal(a[a.indexOf("-ss") + 1], "12.35");
  assert.ok(a.indexOf("-ss") < a.indexOf("-i"), "seek before the input: only the window is decoded");
});

// ---- thumbnail: words, colours, fit ---------------------------------------------

test("thumbnail words: capitals, 1–5 words, 28 characters, Latin only", () => {
  assert.deepEqual(T.cleanThumbWords("  noah’s   ark "), { ok: true, words: "NOAH'S ARK" });
  assert.deepEqual(T.cleanThumbWords("Adam & Eve"), { ok: true, words: "ADAM & EVE" });
  assert.equal(T.cleanThumbWords("é à ñ ü ok").ok, true);
  assert.equal(T.cleanThumbWords("").ok, false);
  assert.equal(T.cleanThumbWords("one two three four five six").ok, false);
  assert.equal(T.cleanThumbWords("X".repeat(29)).ok, false);
  assert.equal(T.cleanThumbWords("X".repeat(28)).ok, true);
  assert.equal(T.cleanThumbWords("100% TRUE").ok, false, "% is ffmpeg text expansion");
  assert.equal(T.cleanThumbWords("BACK\\SLASH").ok, false);
  assert.equal(T.cleanThumbWords("Привет").ok, false, "Anton has no Cyrillic");
  assert.equal(T.cleanThumbWords("!!!").ok, false);
});

test("colour presets: 4–5 pairs, each lettering/outline pair strongly contrasted, red is the channel's", () => {
  assert.ok(T.THUMB_COLORS.length >= 4 && T.THUMB_COLORS.length <= 5);
  assert.equal(new Set(T.THUMB_COLORS.map((c) => c.id)).size, T.THUMB_COLORS.length);
  for (const c of T.THUMB_COLORS) {
    assert.ok(T.contrastRatio(c.ink, c.outline) >= 4.5, `${c.id}: ${T.contrastRatio(c.ink, c.outline).toFixed(2)}`);
    // one member of every pair is light enough for a dark frame and one dark enough for a bright one
    assert.ok(Math.max(T.contrastRatio(c.ink, "0x000000"), T.contrastRatio(c.outline, "0x000000")) >= 12, c.id);
    assert.ok(Math.max(T.contrastRatio(c.ink, "0xFFFFFF"), T.contrastRatio(c.outline, "0xFFFFFF")) >= 4.5, c.id);
  }
  assert.equal(T.THUMB_COLORS[0].ink, O.CHANNEL_RED);
  assert.equal(T.thumbColor("nope"), null);
  assert.equal(T.css("0xE1121E"), "#E1121E");
});

test("the line auto-fits one line: 128 px, smaller only when it would run past the margin", () => {
  assert.equal(T.fitThumbSize("NOAH", 400, "top"), 128);
  for (const band of T.THUMB_BANDS) {
    for (const w200 of [300, 1500, 2400, 4000, 6000]) {
      const size = T.fitThumbSize("X", w200, band);
      assert.ok(size <= 128 && size >= 16);
      if (size < 128) assert.ok((w200 * size) / 200 <= T.thumbLineWidth(band), `${band} ${w200}`);
    }
    // unmeasurable: still a size that fits by estimate
    const est = T.fitThumbSize("W".repeat(28), null, band);
    assert.ok(est < 128 && est >= 16);
  }
  assert.ok(T.thumbLineWidth("bottom") < T.thumbLineWidth("top"), "the foot line stays clear of the duration stamp");
});

test("channelThumbArgs is unchanged for existing callers; colour and band are additions", () => {
  const base = { still: "beat7.png", out: "thumb.jpg", font: "Anton-Regular.ttf", textfile: "thumb_line.txt", size: 128 };
  const args = O.channelThumbArgs(base);
  // The graph exactly as build 44 wrote it.
  const expected =
    "[0:v]scale=1280:720:force_original_aspect_ratio=increase:flags=lanczos,crop=1280:720,eq=saturation=1.12:contrast=1.04,setsar=1,split[tp][tq];" +
    "[tq]boxblur=20:2,eq=brightness=-0.24:saturation=0.9[tb];" +
    "[tb][tp]overlay=0:96[tpic];" +
    "color=c=black:s=1280x720:r=30:d=0.033,format=rgba[vink];" +
    "color=c=black:s=1280x720:r=30:d=0.033,drawtext=fontfile=Anton-Regular.ttf:textfile=thumb_line.txt:fontsize=128:fontcolor=white:borderw=9:bordercolor=white:x=(w-text_w)/2+6:y=10+6,boxblur=6:2,format=gray[vmask];" +
    "[vink][vmask]alphamerge,colorchannelmixer=aa=0.55[vsh];" +
    "[tpic][vsh]overlay=format=auto[vpre];" +
    "[vpre]drawtext=fontfile=Anton-Regular.ttf:textfile=thumb_line.txt:fontsize=128:fontcolor=0xE1121E:borderw=9:bordercolor=white:x=(w-text_w)/2+0:y=10+0[v]";
  assert.deepEqual(args, ["-y", "-i", "beat7.png", "-filter_complex", expected, "-map", "[v]", "-frames:v", "1", "-q:v", "2", "thumb.jpg"]);
  assert.deepEqual(O.channelThumbArgs({ ...base, band: "top" }), args);

  const yellow = T.thumbColor("yellow");
  const bottom = O.channelThumbArgs({ ...base, color: yellow.ink, outline: yellow.outline, band: "bottom" })[4];
  assert.match(bottom, /overlay=0:-96\[tpic\]/);
  assert.match(bottom, /fontcolor=0xFFD60A:borderw=9:bordercolor=0x000000:x=\(w-text_w\)\/2\+0:y=h-text_h-10\+0\[v\]$/);
  assert.match(bottom, /fontcolor=white:borderw=9:bordercolor=white/, "the shadow mask stays white on black");

  const composed = T.thumbComposeArgs(O.channelThumbArgs, { source: "film.mp4", at: 12.5, out: "o.jpg", font: "f.ttf", textfile: "line.txt", size: 100, color: yellow, band: "top" });
  assert.deepEqual(composed.slice(0, 5), ["-y", "-ss", "12.50", "-i", "film.mp4"]);
  assert.deepEqual(composed.slice(-3), ["-threads", "2", "o.jpg"]);
  assert.ok(!T.thumbComposeArgs(O.channelThumbArgs, { source: "a.png", out: "o.jpg", font: "f.ttf", textfile: "line.txt", size: 100, color: yellow, band: "top" }).includes("-ss"));
});

test("picture files are told by their bytes", () => {
  assert.equal(T.sniffImage(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])), "jpg");
  assert.equal(T.sniffImage(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0])), "png");
  assert.equal(T.sniffImage(Buffer.from("GIF89a........")), null);
  assert.equal(T.sniffImage(Buffer.from("<svg xmlns=")), null);
});

// ---- the real ffmpeg paths ---------------------------------------------------------

const ff = (args, cwd = tmp) => spawnSync("ffmpeg", args, { cwd, encoding: "buffer", maxBuffer: 1 << 28 });
function probe(file) {
  const r = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,sample_rate,channels:format=duration", "-of", "json", file],
    { encoding: "utf8" }
  );
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  return { v: j.streams.find((s) => s.codec_type === "video"), a: j.streams.find((s) => s.codec_type === "audio"), duration: Number(j.format.duration) };
}
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

// A 64 s landscape "film" at 25 fps (so the 30 fps conversion is real): a tone
// that falls silent for the last second of every 8.
const FILM = path.join(tmp, "film.mp4");
if (haveFfmpeg) {
  const r = ff([
    "-y", "-v", "error",
    "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=25:d=64",
    "-f", "lavfi", "-i", "sine=f=330:d=64:r=44100",
    "-af", "volume='if(lt(mod(t,8),7),0.5,0)':eval=frame",
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", FILM,
  ]);
  assert.equal(r.status, 0, String(r.stderr));
}

test("Shorts cut from a real file: 1080x1920, 30 fps, H.264 yuv420p + AAC, the picked length", { skip: !haveFfmpeg }, () => {
  const duration = probe(FILM).duration;
  // production silence pass (shorts.ts silencesOf)
  const sd = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-v", "info", "-vn", "-i", FILM, "-af", "silencedetect=noise=-35dB:d=0.35", "-threads", "2", "-f", "null", "-"], { encoding: "utf8" });
  const silences = S.parseSilences(sd.stderr, duration);
  assert.ok(silences.length >= 7, `silences found: ${silences.length}`);
  const wins = S.pickShorts({ duration, count: 2, seconds: 20, silences });
  assert.equal(wins.length, 2);
  checkGuarantees(wins, { duration, count: 2, seconds: 20 });
  assert.ok(wins.every((w) => w.snap === "silence"), JSON.stringify(wins));

  fs.writeFileSync(path.join(tmp, "wm.ass"), S.shortsWatermarkAss(60), "utf8");
  const formats = new Set();
  const cases = [
    { w: wins[0], layout: "fit", assFile: null },
    { w: wins[1], layout: "fill", assFile: "wm.ass" }, // the free-plan mark
  ];
  for (const [k, c] of cases.entries()) {
    const out = path.join(tmp, `short-${k}.mp4`);
    const r = ff(S.shortsArgs({ src: FILM, out, start: c.w.start, end: c.w.end, layout: c.layout, hasAudio: true, assFile: c.assFile }));
    assert.equal(r.status, 0, String(r.stderr));
    const p = probe(out);
    assert.equal(p.v.width, 1080);
    assert.equal(p.v.height, 1920);
    assert.equal(p.v.codec_name, "h264");
    assert.equal(p.v.r_frame_rate, "30/1");
    assert.equal(p.a.codec_name, "aac");
    assert.equal(p.a.sample_rate, "48000");
    assert.ok(Math.abs(p.duration - (c.w.end - c.w.start)) < 0.15, `${c.layout}: ${p.duration} vs ${c.w.end - c.w.start}`);
    formats.add(p.v.pix_fmt);
  }
  assert.deepEqual([...formats], ["yuv420p"]);

  // fit keeps the whole frame: its middle band is the film, above and below is the dark blur
  const row = (file, y) => {
    const r = ff(["-v", "error", "-ss", "1", "-i", file, "-frames:v", "1", "-vf", `crop=1080:8:0:${y},scale=1:1:flags=area,format=gray`, "-f", "rawvideo", "-"]);
    return r.stdout[0];
  };
  const fit = path.join(tmp, "short-0.mp4");
  assert.ok(row(fit, 950) > row(fit, 200) + 10, `picture ${row(fit, 950)} is brighter than the darkened blur ${row(fit, 200)}`);
  // loudness kept: the tone's level in the Short is the film's (within 1 dB)
  const meanDb = (file, ss, t) => {
    const r = spawnSync("ffmpeg", ["-hide_banner", "-nostats", "-ss", String(ss), "-t", String(t), "-i", file, "-vn", "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
    return Number(/mean_volume:\s*(-?[\d.]+)/.exec(r.stderr)[1]);
  };
  const a = meanDb(FILM, wins[0].start + 1, 4), b = meanDb(fit, 1, 4);
  assert.ok(Math.abs(a - b) < 1, `film ${a} dB, short ${b} dB`);
});

test("a video with no sound still cuts", { skip: !haveFfmpeg }, () => {
  const mute = path.join(tmp, "mute.mp4");
  assert.equal(ff(["-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30:d=24", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", mute]).status, 0);
  const [w] = S.pickShorts({ duration: 24, count: 1, seconds: 20 });
  const out = path.join(tmp, "short-mute.mp4");
  assert.equal(ff(S.shortsArgs({ src: mute, out, start: w.start, end: w.end, layout: "fit", hasAudio: false })).status, 0);
  const p = probe(out);
  assert.deepEqual([p.v.width, p.v.height, p.a], [1080, 1920, undefined]);
});

/** Bounding box and count of pixels matching `is` in a 1280x720 picture. */
function ink(file, is) {
  const r = ff(["-v", "error", "-i", file, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]);
  assert.equal(r.status, 0, String(r.stderr));
  const px = r.stdout;
  assert.equal(px.length, 1280 * 720 * 3);
  const box = { n: 0, x0: 1280, x1: -1, y0: 720, y1: -1 };
  for (let y = 0; y < 720; y++) {
    for (let x = 0; x < 1280; x++) {
      const i = (y * 1280 + x) * 3;
      if (!is(px[i], px[i + 1], px[i + 2])) continue;
      box.n++;
      if (x < box.x0) box.x0 = x;
      if (x > box.x1) box.x1 = x;
      if (y < box.y0) box.y0 = y;
      if (y > box.y1) box.y1 = y;
    }
  }
  return box;
}

test("thumbnails composed from a real file: 1280x720 JPEG, one colour format, lettering on one line inside the margins", { skip: !haveFfmpeg }, async () => {
  const run = async (cmd, args, cwd) => {
    const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
    return { code: r.status ?? -1, err: r.stderr ?? "" };
  };
  const font = O.channelFont(tmp, ROOT);
  assert.ok(font, "Anton is in public/fonts");
  // a flat grey film and a portrait PNG: the lettering is the only saturated colour
  const grey = path.join(tmp, "grey.mp4");
  assert.equal(ff(["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x777777:s=1920x1080:r=30:d=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", grey]).status, 0);
  const own = path.join(tmp, "own.png");
  assert.equal(ff(["-y", "-v", "error", "-f", "lavfi", "-i", "color=c=0x777777:s=900x1400", "-frames:v", "1", own]).status, 0);

  const isYellow = (r, g, b) => r > 215 && g > 170 && b < 90;
  const isRed = (r, g, b) => r > 180 && g < 70 && b < 80;
  const isBlue = (r, g, b) => b > 190 && r < 70 && g < 130;
  const cases = [
    { name: "frame-top-red", source: grey, at: 2.5, words: "NOAH'S ARK", color: "red", band: "top", is: isRed },
    { name: "frame-bottom-yellow", source: grey, at: 4, words: "JESUS WAS BORN", color: "yellow", band: "bottom", is: isYellow },
    { name: "long-top-yellow", source: grey, at: 1, words: "W".repeat(28), color: "yellow", band: "top", is: isYellow },
    { name: "long-bottom-blue", source: grey, at: 1, words: "MMMMM WWWWW MMMMM WWWWW MMMM", color: "blue", band: "bottom", is: isBlue },
    { name: "upload-top-yellow", source: own, at: null, words: "ADAM & EVE", color: "yellow", band: "top", is: isYellow },
    { name: "testsrc-frame", source: FILM, at: 30, words: "ÉTÉ 2026!", color: "white", band: "top", is: null },
  ];
  const formats = new Set();
  for (const c of cases) {
    const cleaned = T.cleanThumbWords(c.words);
    assert.equal(cleaned.ok, true, c.name);
    fs.writeFileSync(path.join(tmp, "line.txt"), cleaned.words, "utf8");
    const w200 = await O.textWidthAt200(run, tmp, "line.txt", font);
    assert.ok(w200 > 0, "ffmpeg measured the line");
    const size = T.fitThumbSize(cleaned.words, w200, c.band);
    const out = path.join(tmp, `${c.name}.jpg`);
    const r = ff(T.thumbComposeArgs(O.channelThumbArgs, { source: c.source, at: c.at, out, font, textfile: "line.txt", size, color: T.thumbColor(c.color), band: c.band }));
    assert.equal(r.status, 0, `${c.name}: ${String(r.stderr).slice(-400)}`);
    const p = probe(out);
    assert.deepEqual([p.v.codec_name, p.v.width, p.v.height], ["mjpeg", 1280, 720], c.name);
    formats.add(p.v.pix_fmt);
    if (!c.is) continue;
    const box = ink(out, c.is);
    assert.ok(box.n > 2000, `${c.name}: lettering was drawn (${box.n} px)`);
    const border = Math.max(4, Math.round(size * 0.07));
    const maxW = T.thumbLineWidth(c.band);
    assert.ok(box.x1 - box.x0 + 1 <= maxW + 2, `${c.name}: line is ${box.x1 - box.x0 + 1} px wide, limit ${maxW}`);
    assert.ok(box.x0 >= (1280 - maxW) / 2 - 2 && box.x1 <= (1280 + maxW) / 2 + 2, `${c.name}: inside the margins (${box.x0}..${box.x1})`);
    assert.ok(box.y1 - box.y0 < size * 1.25, `${c.name}: one line (${box.y1 - box.y0} px tall at ${size} px)`);
    if (c.band === "top") assert.ok(box.y0 >= 8 && box.y1 < 96 + 110, `${c.name}: across the top (${box.y0}..${box.y1})`);
    else {
      assert.ok(box.y1 <= 720 - 8 && box.y0 > 720 - 96 - 110, `${c.name}: across the foot (${box.y0}..${box.y1})`);
      assert.ok(box.x1 + border < 1150, `${c.name}: clear of the duration stamp (ink ends at ${box.x1})`);
    }
    if (c.words.length === 28) assert.ok(size < 128, `${c.name}: a long line is set smaller (${size})`);
    else assert.equal(size, 128, `${c.name}: a short line keeps the full size`);
  }
  assert.equal(formats.size, 1, `one colour format: ${[...formats]}`);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// ───────────────────────────── review fixes ─────────────────────────────

const M = await import(pathToFileURL(path.join(SRV, "finish/st-media.ts")).href);
const ffmpeg = (args) => {
  const r = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
};

test("a picture upload that does not say how large it is is refused before any of it is read", () => {
  const MAX = T.THUMB_LIMITS.maxUploadBytes;
  assert.equal(MAX, 10 * 1024 * 1024);
  // no Content-Length (a chunked body): 411 — this used to count as 0 bytes and be read whole into memory
  for (const missing of [null, undefined, "", "   "]) {
    const p = T.uploadLengthProblem(missing);
    assert.equal(p.status, 411, String(missing));
    assert.match(p.error, /did not say how large/);
  }
  // not a plain whole number: also 411
  for (const odd of ["abc", "NaN", "Infinity", "-5", "1e3", "12.5", "10, 10", "0x10"]) assert.equal(T.uploadLengthProblem(odd).status, 411, odd);
  // too large: 413, with the form's own little overhead allowed for
  assert.equal(T.uploadLengthProblem(String(MAX + 64 * 1024)), null);
  assert.equal(T.uploadLengthProblem(String(MAX + 64 * 1024 + 1)).status, 413);
  assert.equal(T.uploadLengthProblem("5000000000").status, 413);
  assert.equal(T.uploadLengthProblem("0"), null, "an empty form is refused later, as 'attach a picture'");
  assert.equal(T.uploadLengthProblem("123456"), null);
  // the route asks before it touches the body
  const route = fs.readFileSync(path.join(ROOT, "src/app/api/clips/[id]/thumb-compose/upload/route.ts"), "utf8");
  assert.ok(route.indexOf("uploadLengthProblem(req.headers.get(\"content-length\"))") > 0);
  assert.ok(route.indexOf("uploadLengthProblem(") < route.indexOf("req.formData()"), "the length is judged before formData() buffers the body");
});

test("at most two thumbnails are composed at a time, whoever asks", () => {
  const a = M.enterSlot("test-compose", 2);
  const b = M.enterSlot("test-compose", 2);
  assert.ok(a && b);
  assert.equal(M.enterSlot("test-compose", 2), null, "the third is turned away");
  assert.ok(M.enterSlot("another-kind", 1), "other work has its own count");
  a();
  a(); // giving a place back twice gives back one
  const c = M.enterSlot("test-compose", 2);
  assert.ok(c);
  assert.equal(M.enterSlot("test-compose", 2), null);
  b();
  c();
  const d = M.enterSlot("test-compose", 2);
  const e = M.enterSlot("test-compose", 2);
  assert.ok(d && e);
  d();
  e();
  // the route holds a place only while it composes, and answers 503 with Retry-After when there is none
  const route = fs.readFileSync(path.join(ROOT, "src/app/api/clips/[id]/thumb-compose/route.ts"), "utf8");
  assert.match(route, /enterSlot\("thumb-compose", 2\)/);
  assert.match(route, /status: 503, headers: \{ "Retry-After": "5" \}/);
  assert.match(route, /finally \{\s+leave\(\);/);
});

test("files from outside are opened as what their bytes say they are, from the local disk only", async () => {
  const mp4 = path.join(tmp, "pin.mp4");
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=25:duration=2", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", mp4]);
  assert.equal(M.isIsoBmff(mp4), true);
  assert.deepEqual(M.clipInputArgs(mp4), ["-f", "mov", "-protocol_whitelist", "file"]);
  assert.deepEqual([...M.MP4_INPUT], ["-f", "mov", "-protocol_whitelist", "file"]);

  // a playlist dressed as a video: text that tells ffmpeg to go and read another local file
  const victim = path.join(tmp, "victim.mp4");
  fs.copyFileSync(mp4, victim);
  const playlist = path.join(tmp, "playlist.mp4");
  fs.writeFileSync(playlist, `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\n${victim.replace(/\\/g, "/")}\n#EXT-X-ENDLIST\n`);
  assert.equal(M.isIsoBmff(playlist), false);
  assert.equal(M.clipInputArgs(playlist), null, "not opened at all");
  // the same with the right four letters put where the signature goes: the signature passes, the pinned container does not
  const forged = path.join(tmp, "forged.mp4");
  fs.writeFileSync(forged, Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.from(`\n#EXTM3U\n#EXTINF:10,\n${victim.replace(/\\/g, "/")}\n#EXT-X-ENDLIST\n`)]));
  assert.equal(M.isIsoBmff(forged), true);
  assert.equal(await M.probeMedia(forged, M.clipInputArgs(forged)), null, "read as MP4 and nothing else, it is not a video");
  // too short, missing, a folder
  const tiny = path.join(tmp, "tiny.mp4");
  fs.writeFileSync(tiny, "ftyp");
  assert.equal(M.isIsoBmff(tiny), false);
  assert.equal(M.isIsoBmff(path.join(tmp, "nope.mp4")), false);
  assert.equal(M.isIsoBmff(tmp), false);

  // a real video reads the same pinned as it did unpinned
  const pinned = await M.probeMedia(mp4, M.clipInputArgs(mp4));
  assert.deepEqual([pinned.width, pinned.height, pinned.hasAudio, pinned.vcodec], [640, 360, true, "h264"]);
  assert.deepEqual(pinned, await M.probeMedia(mp4));

  // the sharpen upload check uses the same pin, and refuses before ffprobe is even started when the bytes are not an MP4's
  const sharpen = fs.readFileSync(path.join(SRV, "finish/sharpen.ts"), "utf8");
  assert.match(sharpen, /const pin = clipInputArgs\(abs\);\s+if \(!pin\) return Promise\.resolve\(null\);/);
  assert.match(sharpen, /"-of", "json", \.\.\.pin, abs\]/);

  // pictures: the JPEG or PNG the bytes said, never guessed
  assert.deepEqual(M.imageInputArgs("jpg"), ["-f", "jpeg_pipe", "-protocol_whitelist", "file"]);
  assert.deepEqual(M.imageInputArgs("png"), ["-f", "png_pipe", "-protocol_whitelist", "file"]);
  const jpg = path.join(tmp, "pin.jpg");
  const png = path.join(tmp, "pin.png");
  ffmpeg(["-i", mp4, "-frames:v", "1", "-vf", "scale=1280:720", jpg]);
  ffmpeg(["-i", mp4, "-frames:v", "1", "-vf", "scale=1280:720", png]);
  const j = await M.probeMedia(jpg, M.imageInputArgs(T.sniffImage(fs.readFileSync(jpg))));
  const p = await M.probeMedia(png, M.imageInputArgs(T.sniffImage(fs.readFileSync(png))));
  assert.deepEqual([j.vcodec, j.width, j.height], ["mjpeg", 1280, 720]);
  assert.deepEqual([p.vcodec, p.width, p.height], ["png", 1280, 720]);
  // a picture that is not the kind it is opened as is not read
  assert.equal(await M.probeMedia(playlist, M.imageInputArgs("jpg")), null);
  // a film's still can be its owner's own upload, kept as it arrived under a .png name: it is judged by its bytes
  const webp = path.join(tmp, "pin.webp");
  ffmpeg(["-i", jpg, webp]);
  const asPng = path.join(tmp, "really-a-jpeg.png");
  fs.copyFileSync(jpg, asPng);
  const fakeStill = path.join(tmp, "edit3_12345.png");
  fs.copyFileSync(playlist, fakeStill);
  assert.deepEqual([M.sniffStill(jpg), M.sniffStill(png), M.sniffStill(webp), M.sniffStill(asPng)], ["jpg", "png", "webp", "jpg"]);
  assert.equal(M.sniffStill(fakeStill), null, "a playlist called .png is not opened");
  assert.equal(M.sniffStill(mp4), null);
  assert.equal(M.sniffStill(path.join(tmp, "missing.png")), null);
  assert.deepEqual(M.imageInputArgs("webp"), ["-f", "webp_pipe", "-protocol_whitelist", "file"]);
  assert.equal((await M.probeMedia(webp, M.imageInputArgs("webp"))).width, 1280);
  assert.equal((await M.probeMedia(asPng, M.imageInputArgs(M.sniffStill(asPng)))).vcodec, "mjpeg");
  const composeSrc = fs.readFileSync(path.join(SRV, "finish/thumb-compose.ts"), "utf8");
  assert.match(composeSrc, /const kind = sniffStill\(source\);\s+if \(!kind\) return \{ ok: false, status: 422/);
});

test("every pass over a library video or an uploaded picture carries the pin in front of that input", async () => {
  const pin = ["-f", "mov", "-protocol_whitelist", "file"];
  const before = (args, file) => {
    const i = args.indexOf(file);
    assert.ok(i > 0 && args[i - 1] === "-i", `${file} is an input`);
    return args.slice(0, i - 1);
  };
  // Shorts
  const cut = S.shortsArgs({ src: "film.mp4", out: "o.mp4", start: 3, end: 30, layout: "fit", hasAudio: true, input: pin });
  assert.deepEqual(before(cut, "film.mp4").slice(-4), pin);
  assert.ok(cut.indexOf("-ss") < cut.indexOf("-f"), "the seek stays in front of the input too");
  assert.deepEqual(S.shortsArgs({ src: "film.mp4", out: "o.mp4", start: 3, end: 30, layout: "fit", hasAudio: true }).filter((x) => x === "-protocol_whitelist"), [], "the pure recipe adds nothing by itself");
  // thumbnail: a frame of the video, and an uploaded picture
  const col = T.thumbColor(T.THUMB_COLORS[0].id);
  const frame = T.thumbComposeArgs(O.channelThumbArgs, { source: "film.mp4", at: 12.5, out: "t.jpg", font: "f.ttf", textfile: "l.txt", size: 100, color: col, band: "top", input: pin });
  assert.deepEqual(before(frame, "film.mp4").slice(-6), ["-ss", "12.50", ...pin]);
  const up = T.thumbComposeArgs(O.channelThumbArgs, { source: "img-abc.png", out: "t.jpg", font: "f.ttf", textfile: "l.txt", size: 100, color: col, band: "bottom", input: M.imageInputArgs("png") });
  assert.deepEqual(before(up, "img-abc.png").slice(-4), ["-f", "png_pipe", "-protocol_whitelist", "file"]);
  assert.ok(!up.includes("-ss"));
  // and the exact arguments still make the thumbnail
  const mp4 = path.join(tmp, "pin.mp4");
  const jobDir = fs.mkdtempSync(path.join(tmp, "pinthumb-"));
  const font = O.channelFont(jobDir);
  fs.writeFileSync(path.join(jobDir, "line.txt"), "PINNED", "utf8");
  const out = path.join(jobDir, "out.jpg");
  const r = spawnSync("ffmpeg", T.thumbComposeArgs(O.channelThumbArgs, { source: mp4, at: 1, out, font, textfile: "line.txt", size: 100, color: col, band: "top", input: M.clipInputArgs(mp4) }), { cwd: jobDir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const made = await M.probeMedia(out);
  assert.deepEqual([made.width, made.height], [1280, 720]);
  const short = path.join(jobDir, "short.mp4");
  const r2 = spawnSync("ffmpeg", S.shortsArgs({ src: mp4, out: short, start: 0, end: 2, layout: "fit", hasAudio: true, input: M.clipInputArgs(mp4) }), { cwd: jobDir, encoding: "utf8" });
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual([(await M.probeMedia(short)).width, (await M.probeMedia(short)).height], [1080, 1920]);

  // the handlers: no pass over the customer's video is left to guess
  const read = (f) => fs.readFileSync(path.join(SRV, "finish", f), "utf8");
  const shorts = read("shorts.ts");
  assert.match(shorts, /const input = clipInputArgs\(abs\);/);
  assert.match(shorts, /probeMedia\(abs, input\)/);
  assert.match(shorts, /silencesOf\(src\.abs, src\.info\.duration, src\.input\)/);
  assert.match(shorts, /input: src\.input \}\)/);
  const compose = read("thumb-compose.ts");
  assert.match(compose, /probeMedia\(source, pin\)/);
  assert.match(compose, /probeMedia\(abs, imageInputArgs\(ext\)\)/);
  assert.match(compose, /band: o\.band, input \}\)/);
  const melody = read("melody.ts");
  assert.match(melody, /probeFilm\(abs, pin\)/);
  assert.match(melody, /input: src\.input,/);
  const mcore = read("melody-core.ts");
  for (const re of [/probeFilm\(j\.film, pin\)/, /measureLoud\(j\.film, undefined, undefined, pin\)/, /measureLoud\(j\.film, from, to, pin\)/, /windowPeak\(j\.film, wetWav, from, window, gainDb, sound, duckAt, pin\)/, /duckAt, input: pin \}\)/, /\.\.\.\(m\.input \?\? \[\]\), "-i", m\.film/]) assert.match(mcore, re);
  const quality = read("quality.ts");
  assert.match(quality, /const input = clipInputArgs\(src\.abs\);/);
  const qcore = read("quality-core.ts");
  assert.equal((qcore.match(/\.\.\.pin, (?:"-i", )?abs/g) ?? []).length, 5, "the probe, the packets, the frames, the picture pass and the sound pass");
});
