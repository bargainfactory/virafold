/**
 * Client-side album ZIP: certified restored photos + untouched originals +
 * captions.csv + an index.html that opens offline in any browser.
 *
 * Built in the browser with fflate's streaming Zip (images are stored, not
 * recompressed — they're already compressed), so the server never assembles
 * a large archive. fflate is imported on demand so it stays out of every
 * page bundle until someone actually downloads.
 */

export interface ZipPhoto {
  id: string;
  who: string;
  when: string;
  where: string;
  story: string;
  likeness: number | null;
}

export interface ZipOptions {
  title: string;
  decade?: string | null;
  photos: ZipPhoto[];
  includeOriginals: boolean;
  /** URL for a photo's bytes; v = which version. */
  urlFor: (id: string, v: "restored" | "original") => string;
  onProgress?: (done: number, total: number) => void;
  /** Number of the first photo in this ZIP (for numbered parts). Default 1. */
  startNumber?: number;
  /** Set when the album is split into several ZIPs. */
  part?: { index: number; count: number };
}

/** Albums bigger than this download as numbered parts, so no single ZIP has
 *  to sit in browser memory at full album size. */
export const ZIP_PART_PHOTOS = 60;

/** Splits photos into ZIP parts of ZIP_PART_PHOTOS, keeping album numbering. */
export function zipParts<T>(photos: T[]): { photos: T[]; startNumber: number; index: number; count: number }[] {
  const count = Math.max(1, Math.ceil(photos.length / ZIP_PART_PHOTOS));
  return Array.from({ length: count }, (_, i) => ({
    photos: photos.slice(i * ZIP_PART_PHOTOS, (i + 1) * ZIP_PART_PHOTOS),
    startNumber: i * ZIP_PART_PHOTOS + 1,
    index: i + 1,
    count,
  }));
}

/** Folds pending chunks into an intermediate Blob every ~64 MB, so the raw
 *  Uint8Arrays don't all stay on the JS heap at once (the browser can page
 *  Blob data out of it). */
const FOLD_BYTES = 64 * 1024 * 1024;

const EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/tiff": "tif",
};

export const slugify = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const csvCell = (s: string | number | null) => {
  const v = s === null ? "" : String(s);
  // Leading = + - @ would run as a formula in a spreadsheet — neutralize.
  const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

async function fetchBytes(url: string): Promise<{ bytes: Uint8Array; ext: string } | null> {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(url);
      if (!r.ok) return null;
      const ct = (r.headers.get("content-type") ?? "").split(";")[0].trim();
      return { bytes: new Uint8Array(await r.arrayBuffer()), ext: EXT[ct] ?? "png" };
    } catch {
      await new Promise((s) => setTimeout(s, 800 * (a + 1)));
    }
  }
  return null;
}

function indexHtml(title: string, decade: string | null | undefined, rows: {
  n: number; restored: string; original: string | null; p: ZipPhoto;
}[], withOriginals: boolean): string {
  const figures = rows
    .map(({ n, restored, original, p }) => {
      const meta = [p.when, p.where].filter(Boolean).map(esc).join(" · ");
      return `<figure id="photo-${n}">
  <a href="${esc(restored)}"><img src="${esc(restored)}" alt="${esc(p.who || `Photo ${n}`)}" loading="lazy"></a>
  <figcaption>
    <p class="n">No. ${n}</p>
    ${p.who ? `<h2>${esc(p.who)}</h2>` : ""}
    ${meta ? `<p class="meta">${meta}</p>` : ""}
    ${p.story ? `<p class="story">${esc(p.story).replace(/\n/g, "<br>")}</p>` : ""}
    <p class="links">${original ? `<a href="${esc(original)}">Original scan</a> · ` : ""}<a href="${esc(restored)}">Restored</a>${p.likeness !== null ? ` · likeness ${p.likeness}/100` : ""}</p>
  </figcaption>
</figure>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
:root{color-scheme:light dark;--bg:#faf7f2;--fg:#2a2420;--muted:#7a6f66;--card:#fff;--line:#e8e0d6}
@media (prefers-color-scheme:dark){:root{--bg:#15130f;--fg:#efe7dc;--muted:#a59a8d;--card:#1e1b16;--line:#2f2a23}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 Georgia,"Times New Roman",serif}
header{max-width:1100px;margin:0 auto;padding:48px 16px 24px;text-align:center}
h1{font-size:2.2rem;margin:0 0 6px}header p{color:var(--muted);margin:0}
main{max-width:1100px;margin:0 auto;padding:0 16px 64px;display:grid;gap:24px;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}
figure{margin:0;background:var(--card);border:1px solid var(--line);border-radius:10px;overflow:hidden}
figure img{display:block;width:100%;height:auto;background:#000}
figcaption{padding:14px 16px 16px}.n{margin:0;color:var(--muted);font-size:.8rem;letter-spacing:.08em;text-transform:uppercase}
h2{font-size:1.15rem;margin:4px 0}.meta{margin:0;color:var(--muted)}.story{margin:10px 0 0}
.links{margin:12px 0 0;font:13px/1.4 system-ui,sans-serif;color:var(--muted)}a{color:inherit}
footer{text-align:center;color:var(--muted);font:13px system-ui,sans-serif;padding:0 16px 40px}
</style></head><body>
<header><h1>${esc(title)}</h1><p>${decade ? `${esc(decade)} · ` : ""}${rows.length} photograph${rows.length === 1 ? "" : "s"}</p></header>
<main>
${figures}
</main>
<footer>Restored with a likeness check at virafold.ai. ${withOriginals ? "The untouched original scans are in the “originals” folder; c" : "C"}aptions are also in captions.csv.</footer>
</body></html>`;
}

/** Builds the ZIP and returns it as a Blob. Photos that fail to download
 *  are skipped and counted in `missing`. */
export async function buildAlbumZip(opts: ZipOptions): Promise<{ blob: Blob; missing: number }> {
  const { Zip, ZipPassThrough, ZipDeflate, strToU8 } = await import("fflate");
  const parts: Blob[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const fold = () => {
    if (!pending.length) return;
    parts.push(new Blob(pending as BlobPart[]));
    pending = [];
    pendingBytes = 0;
  };
  let resolveDone!: () => void;
  let rejectDone!: (e: unknown) => void;
  const done = new Promise<void>((res, rej) => { resolveDone = res; rejectDone = rej; });
  const zip = new Zip((err, chunk, final) => {
    if (err) { rejectDone(err); return; }
    pending.push(chunk);
    pendingBytes += chunk.length;
    if (pendingBytes >= FOLD_BYTES) fold();
    if (final) resolveDone();
  });

  const partSuffix = opts.part && opts.part.count > 1 ? `-part-${opts.part.index}-of-${opts.part.count}` : "";
  const partTitle = opts.part && opts.part.count > 1 ? `${opts.title} (part ${opts.part.index} of ${opts.part.count})` : opts.title;
  const root = (slugify(opts.title) || "family-album") + partSuffix;
  const addStored = (name: string, bytes: Uint8Array) => {
    const f = new ZipPassThrough(`${root}/${name}`);
    zip.add(f);
    f.push(bytes, true);
  };
  const addText = (name: string, text: string) => {
    const f = new ZipDeflate(`${root}/${name}`, { level: 6 });
    zip.add(f);
    f.push(strToU8(text), true);
  };

  const rows: { n: number; restored: string; original: string | null; p: ZipPhoto }[] = [];
  let missing = 0;
  const total = opts.photos.length;
  const first = opts.startNumber ?? 1;
  for (let i = 0; i < total; i++) {
    const p = opts.photos[i];
    const n = first + i;
    const base = [String(n).padStart(3, "0"), slugify(p.who), slugify(p.when)].filter(Boolean).join("-");
    const restored = await fetchBytes(opts.urlFor(p.id, "restored"));
    if (!restored) { missing++; opts.onProgress?.(i + 1, total); continue; }
    const rName = `restored/${base}.${restored.ext}`;
    addStored(rName, restored.bytes);
    let oName: string | null = null;
    if (opts.includeOriginals) {
      const original = await fetchBytes(opts.urlFor(p.id, "original"));
      if (original) {
        oName = `originals/${base}-original.${original.ext}`;
        addStored(oName, original.bytes);
      }
    }
    rows.push({ n, restored: rName, original: oName, p });
    opts.onProgress?.(i + 1, total);
  }

  const csv = [
    ["number", "restored_file", "original_file", "who", "when", "where", "story", "likeness"].join(","),
    ...rows.map((r) =>
      [r.n, r.restored, r.original ?? "", r.p.who, r.p.when, r.p.where, r.p.story, r.p.likeness]
        .map((c) => csvCell(c as string | number | null))
        .join(",")
    ),
  ].join("\r\n");
  addText("captions.csv", "﻿" + csv + "\r\n"); // BOM so Excel reads accents correctly
  addText("index.html", indexHtml(partTitle, opts.decade, rows, opts.includeOriginals));
  zip.end();
  await done;
  fold();
  return { blob: new Blob(parts, { type: "application/zip" }), missing };
}

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}
