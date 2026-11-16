/* The library lists script videos newest render first. That is right for
 * one-off films, but a season rendered - and re-rendered - over weeks then
 * reads as E02, E39, E37, E36 … E01, E08: the order of the last fixes, not of
 * the story. Every re-render reshuffles it again.
 *
 * So episodes are kept together. A title that carries a season/episode tag
 * ("The Lamp & The Thread — S1E07: Leave Your Country") belongs to a season;
 * a season is shown as one run, E01 first, at the place its most recent
 * finished render would have taken; several takes of one episode stay newest
 * first. A dubbed season is its own run, next to - not mixed into - the
 * original. Everything without a tag stays exactly where it was, and so does
 * a render that is still queued or running: what someone is waiting for
 * belongs at the top, where it was put; it joins its season when it is done. */

export type EpisodeTag = {
  /** Series and season, normalised so that small differences in spelling do not split a season. */
  season: string;
  episode: number;
};

type Listed = { title: string; status?: string; lang?: string | null };

// "… S1E07 …", "… S01E7 …", "… s1 e07 …" - a season number, then an episode number.
const TAG = /^(.*?)(?:^|[^A-Za-z0-9])S(\d{1,2})\s?E(\d{1,3})(?![0-9])/i;

/** The season/episode a title names, or null when it names none. */
export function episodeOf(title: string): EpisodeTag | null {
  const m = TAG.exec(title);
  if (!m) return null;
  const series = m[1].toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return { season: `${series}|s${Number(m[2])}`, episode: Number(m[3]) };
}

/**
 * Reorder a newest-first list so that each season's episodes form one run in
 * episode order. The input order is the only notion of "newer" used, so the
 * caller needs no dates: an item earlier in the list is the more recent one.
 */
export function orderEpisodes<T extends Listed>(clips: T[]): T[] {
  const tags = clips.map((c) => {
    if (c.status === "queued" || c.status === "rendering") return null; // stays where it is
    const t = episodeOf(c.title);
    // the language is part of the season: a dub is another season's worth of films, not another take
    return t ? { season: `${t.season}|${c.lang || "en"}`, episode: t.episode } : null;
  });
  const seasons = new Map<string, number[]>();
  tags.forEach((t, i) => {
    if (!t) return;
    const list = seasons.get(t.season);
    if (list) list.push(i);
    else seasons.set(t.season, [i]);
  });
  const out: T[] = [];
  const placed = new Set<string>();
  clips.forEach((clip, i) => {
    const t = tags[i];
    if (!t) {
      out.push(clip);
      return;
    }
    if (placed.has(t.season)) return; // its whole season went out at its newest take
    placed.add(t.season);
    const run = [...(seasons.get(t.season) ?? [])].sort(
      // episode order; takes of one episode keep the list's own order (newest first)
      (a, b) => (tags[a] as EpisodeTag).episode - (tags[b] as EpisodeTag).episode || a - b
    );
    for (const j of run) out.push(clips[j]);
  });
  return out;
}
