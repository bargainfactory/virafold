import { resolveField } from "./integrations";
import { hasLang, langOf } from "./lang";

/**
 * Text-to-speech for script videos. ElevenLabs when a voiceover key is
 * connected (best quality), else OpenAI TTS via the existing LLM key.
 * Returns null when neither is available — callers surface a clear
 * connect-a-key error, same contract as every other provider chain.
 */

// ElevenLabs "Rachel" — a neutral, widely-liked narration voice.
const ELEVENLABS_VOICE = "21m00Tcm4TlvDq8ikWAM";
/**
 * What a caller may want to know about how one line was served. The caller
 * passes its own object and reads it after the call, so the answer belongs to
 * that call alone: nothing is kept in the process that could go stale between
 * renders or be changed by another request.
 */
export type TtsReport = {
  /** ElevenLabs refused this line because the account's quota is used up. */
  elQuotaRefused?: boolean;
};

const MAX_TTS_CHARS = 4800;

/**
 * Emotional delivery tags: a script line may carry [whispers], [awe],
 * [excited]… — ElevenLabs' v3-family models interpret them as acting
 * direction. Tagged lines route to the expressive model (operator-overridable
 * via the voiceover integration's elevenTagsModel field); untagged lines stay
 * on the standard model so the cast's everyday timbre never shifts. Fallback
 * engines get the tags stripped so they are never read aloud.
 */
const EMOTION_TAG_RE =
  /\[(whisper(?:s|ing)?|softly|gentl[ey]|excited(?:ly)?|awe|amazed|laughs?|laughing|giggles?|sighs?|gasps?|exhales?|gulps?|sadly?|solemn(?:ly)?|serious(?:ly)?|urgent(?:ly)?|cheerful(?:ly)?|tender(?:ly)?|playful(?:ly)?|curious(?:ly)?|warm(?:ly)?|slowly|brightly)\]/gi;
// A global regex is stateful under .test(); detection uses a fresh non-global copy.
const EMOTION_TEST_RE = new RegExp(EMOTION_TAG_RE.source, "i");

/**
 * Bracketed cues are acting direction, never words — but only ElevenLabs'
 * v3-family models PERFORM them. Every other engine, and EL's standard model,
 * reads them aloud: "[warm giggle]" and "[taking her hand; a long breath]"
 * shipped as spoken words (and burned-in captions) across all of Season 1.
 * So cues are resolved at the synthesis boundary, never passed through raw:
 * a cue that names a performable delivery collapses to its canonical tag
 * (which routes the line to the expressive model); stage business is dropped.
 * First match wins, so the specific sounds precede the broad moods.
 */
const CUE_MAP: [RegExp, string][] = [
  [/\bwhisper|\bhush/i, "[whispers]"],
  [/\bgiggl/i, "[giggles]"],
  [/\blaugh|\bchuckl/i, "[laughs]"],
  [/\bsigh|\bgroan/i, "[sighs]"],
  [/\bgasp/i, "[gasps]"],
  [/\bexhal/i, "[exhales]"],
  [/\bgulp/i, "[gulps]"],
  [/\bawed?\b|\bmarvel|\bamaz|\bstunned|\bastonish|\bbreathless|\bwonder(?!ing)/i, "[awe]"],
  [/\bexcit|\bdelight|\bthrill|\beager|\bglee|\bjoy/i, "[excited]"],
  [/\btender|\bloving/i, "[tenderly]"],
  [/\bsad|\bsorrow|\bgrie|\baching|\bmourn|\bbroken|\btroubled/i, "[sadly]"],
  [/\bsolemn|\bgrave|\breveren/i, "[solemnly]"],
  [/\bserious|\bsober|\bfirm|\bstern/i, "[seriously]"],
  [/\burgent|\balarm|\bafraid|\bscared|\bpanic/i, "[urgently]"],
  [/\bplayful|\bteas|\bmischiev|\bcheek/i, "[playfully]"],
  [/\bcheer|\bbright|\bbubbl|\bhappy|\bglad|\bgrin|\bsmil/i, "[cheerfully]"],
  [/\bcurious|\bpuzzl|\bwondering|\bconfus/i, "[curious]"],
  [/\bwarm/i, "[warmly]"],
  [/\bsoft|\bquiet|\bgentl|\bhushed|\bmurmur|\blow\b|\bsmall\b|\btiny\b|\bbarely/i, "[softly]"],
  [/\bslow/i, "[slowly]"],
];
export function normalizeCues(s: string): string {
  return s
    .replace(/\[\[[^\]]*\]\]/g, " ")
    .replace(/\[([^[\]]*)\]/g, (tag: string, inner: string) => {
      if (EMOTION_TEST_RE.test(tag)) return tag;
      const hit = CUE_MAP.find(([re]) => re.test(inner));
      return hit ? hit[1] : " ";
    })
    .replace(/\s{2,}/g, " ")
    .trim();
}
/** For engines that cannot perform cues: every bracketed cue is removed. */
export const stripEmotionTags = (s: string) =>
  s.replace(/\[\[[^\]]*\]\]/g, " ").replace(/\[[^[\]]*\]/g, " ").replace(/\s{2,}/g, " ").trim();

/**
 * Pronunciation lexicon: biblical names every TTS engine reliably mangles,
 * respelled phonetically at the synthesis boundary ONLY. Captions keep the
 * true spelling — they derive from the script text, and forced alignment
 * re-times by audio while ASR normalizes proper names back.
 */
const PRONOUNCE: [RegExp, string][] = [
  [/\bMelchizedek\b/g, "Mel-KIZ-eh-dek"],
  [/\bGethsemane\b/g, "Geth-SEM-uh-nee"],
  [/\bArimathea\b/g, "Air-ih-muh-THEE-uh"],
  [/\bCephas\b/g, "SEE-fuss"],
  [/\bZacchaeus\b/g, "Zack-EE-us"],
  [/\bMagdalene\b/g, "MAG-duh-lin"],
  [/\bCapernaum\b/g, "Kuh-PER-nay-um"],
  [/\bThaddaeus\b/g, "THAD-ee-us"],
  [/\bEmmaus\b/g, "Em-MAY-us"],
  [/\bRabboni\b/g, "Rab-BOH-nye"],
  [/\bBethphage\b/g, "BETH-fuh-jee"],
  [/\bAbednego\b/g, "Uh-BED-neh-go"],
  [/\bNebuchadnezzar\b/g, "Neb-uh-kud-NEZZ-er"],
  [/\bIscariot\b/g, "Iss-KAIR-ee-ut"],
  [/\bShinar\b/g, "SHY-nar"],
  [/\bCananaean\b/g, "Kay-nuh-NEE-un"],
];
// Custom pronunciations: the voiceover integration's `lexicon` field (JSON,
// {"Term":"say it like this", …}) extends the built-ins at runtime — the
// settings UI edits it live, no deploy needed. Bad JSON simply adds nothing.
let customCache: { raw: string; rules: [RegExp, string][] } | null = null;
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function customPronunciations(): [RegExp, string][] {
  const raw = resolveField("voiceover", "lexicon") ?? "";
  if (customCache && customCache.raw === raw) return customCache.rules;
  const rules: [RegExp, string][] = [];
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    for (const [term, say] of Object.entries(obj)) {
      if (term.trim() && typeof say === "string" && say.trim()) {
        rules.push([new RegExp(`\\b${escRe(term.trim())}\\b`, "gi"), say.trim()]);
      }
    }
  } catch {
    /* no custom lexicon configured */
  }
  customCache = { raw, rules };
  return rules;
}
export const applyPronunciations = (s: string): string => {
  let out = s;
  for (const [re, sub] of customPronunciations()) out = out.replace(re, sub);
  for (const [re, sub] of PRONOUNCE) out = out.replace(re, sub);
  return out;
};

/**
 * The narrator of a film in a language of the table (lang.ts), when the film
 * names no voice of its own: the voiceover integration's elevenVoiceMap may
 * name one per language ({"default:fr":"<id>"}), else the table's (French:
 * Guillaume, the narrator of the French dubs, at speed 0.93). Its settings:
 * elevenVoiceSettings["default:fr"], else the table's. English, and a
 * language the table does not hold, return null — the chain below is theirs.
 */
export function languageNarrator(
  language: string,
  voiceMap: Record<string, string>,
  voiceSettings: Record<string, Record<string, number>>
): { voice: string; settings: Record<string, number> | null } | null {
  if (!hasLang(language)) return null;
  const L = langOf(language);
  if (L.code === "en") return null;
  const voice = voiceMap[`default:${L.code}`] || L.narrator?.voice;
  if (!voice) return null;
  return { voice, settings: voiceSettings[`default:${L.code}`] ?? L.narrator?.settings ?? null };
}

/**
 * The scripts use ALL-CAPS for emphasis ("the LORD will FIGHT for you"), but
 * TTS engines sometimes read short caps tokens as acronyms — "US" becomes
 * "you-ess", "NOW" becomes "en-oh-double-you". Title-casing them synthesizes
 * identically while killing the spelling glitch. Runs BEFORE the lexicon so
 * phonetic respellings ("Mel-KIZ-eh-dek") keep their stress caps. Captions
 * derive from the raw script text and keep the true emphasis caps.
 */
const deAcronym = (s: string): string =>
  s.replace(/\b([A-Z])([A-Z]+(?:'[A-Z]+)?)\b/g, (_, a: string, rest: string) => a + rest.toLowerCase());

export async function synthesizeSpeech(
  text: string,
  language = "en",
  customVoiceId?: string | null,
  report?: TtsReport
): Promise<{ bytes: Buffer; provider: string } | null> {
  // A language of the table other than English: caps are folded accent-safe
  // ("ÉTERNEL"), and the English respelling lexicon is not applied to its words.
  const L = hasLang(language) ? langOf(language) : null;
  const input = (
    L && L.code !== "en"
      ? L.englishPronunciations
        ? applyPronunciations(L.deAcronym(text.trim()))
        : L.deAcronym(text.trim())
      : applyPronunciations(deAcronym(text.trim()))
  ).slice(0, MAX_TTS_CHARS);
  if (!input) return null;
  // Which engine speaks is model-router.ts's call (tts / tts.expressive);
  // each engine's block below is unchanged and runs only when routed to.
  const { routeCall, ok, fail, httpFail } = await import("./model-router");
  type Speech = { bytes: Buffer; provider: string };
  type Exec = import("./model-router").Executor<Speech>;
  type Failed = import("./model-router").Outcome<Speech>;
  const executors: { elevenlabs?: Exec; xai?: Exec; openai?: Exec } = {};

  const elevenKey = resolveField("voiceover", "elevenlabsApiKey");
  const elInput = normalizeCues(input);
  // Lines carrying a performable cue route to the expressive model.
  const tagged = EMOTION_TEST_RE.test(elInput);
  if (elevenKey) {
    // Per-character casting survives the provider: the voiceover integration's
    // elevenVoiceMap (JSON) maps the engine's voice names to ElevenLabs voice
    // IDs — {"eve":"<id>","luna":"<id>","default":"<id>"}. A requested voice
    // with NO mapping skips ElevenLabs for that line (falling through to xAI)
    // instead of collapsing the whole cast into one narrator.
    let elVoice: string | null = null;
    let ownNarrator: { voice: string; settings: Record<string, number> | null } | null = null;
    try {
      const map = JSON.parse(resolveField("voiceover", "elevenVoiceMap") || "{}") as Record<string, string>;
      if (customVoiceId) {
        if (map[customVoiceId]) elVoice = map[customVoiceId];
        else if (/^[A-Za-z0-9]{16,}$/.test(customVoiceId)) elVoice = customVoiceId; // already an ElevenLabs ID
      } else {
        // Narration (no per-character voice): an explicit map.default wins;
        // otherwise an operator-chosen xAI narrator (xaiVoiceId) takes the
        // line — the EL stock voice is only the no-config-at-all fallback.
        // (Without this, connecting an EL key silently flipped the whole
        // narration from the chosen male narrator to EL's female default.)
        // Exception: non-English narration always goes to ElevenLabs — the
        // multilingual model is the one engine proven across every dub
        // language, so the English xAI narrator never hijacks a dubbed film.
        elVoice =
          map.default ||
          (language !== "en" || !resolveField("voiceover", "xaiVoiceId") ? ELEVENLABS_VOICE : null);
        // A film in a language of the table is told by that language's
        // narrator: map.default is the English storyteller, and the stock
        // voice ("Rachel") is nobody's choice for French.
        let vsAll: Record<string, Record<string, number>> = {};
        try {
          vsAll = JSON.parse(resolveField("voiceover", "elevenVoiceSettings") || "{}") as typeof vsAll;
        } catch {
          /* no per-voice settings configured */
        }
        const own = languageNarrator(language, map, vsAll);
        if (own) {
          elVoice = own.voice;
          ownNarrator = own;
        }
      }
    } catch {
      elVoice = customVoiceId ? null : ELEVENLABS_VOICE;
    }
    let voiceSettings: Record<string, number> | null = null;
    try {
      const vs = JSON.parse(resolveField("voiceover", "elevenVoiceSettings") || "{}") as Record<
        string,
        Record<string, number>
      >;
      voiceSettings = (customVoiceId && vs[customVoiceId]) || vs.default || null;
    } catch {
      /* no per-voice settings configured */
    }
    // The language narrator's own delivery (never the English narrator's).
    if (ownNarrator) voiceSettings = ownNarrator.settings;
    if (elVoice) {
      const voice = elVoice;
      executors.elevenlabs = async (m) => {
        // A mapped character voice must NOT silently fall through to xAI: the
        // engine's names (luna/helix) are female xAI voices, so one 429 mid-film
        // used to flip a boy's line into a woman's voice with no trace. Retry
        // transient failures with backoff, and log loudly if we still fall back.
        let lastErr = "";
        let last: Failed | null = null;
        for (let attempt = 0; attempt < 6; attempt++) {
          try {
            const resp = await fetch(
              `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
              {
                method: "POST",
                headers: { "xi-api-key": elevenKey, "Content-Type": "application/json" },
                // The model is the router's (tts / tts.expressive). The
                // voiceover integration's elevenModel / elevenTagsModel fields
                // still win (e.g. "eleven_v4" — probed working 2026-10-28),
                // and the default stays multilingual_v2 so a model change is a
                // deliberate act at a season boundary, never a silent
                // mid-season voice shift.
                body: JSON.stringify({
                  text: elInput,
                  model_id: m.model,
                  // Per-character delivery: the voiceover integration's
                  // elevenVoiceSettings field (JSON) maps engine voice names to
                  // ElevenLabs voice_settings — e.g. {"luna":{"stability":0.3,
                  // "style":0.85}} gives Eli his wide-eyed wonder-and-
                  // enthusiasm read. Editable live, no deploy.
                  ...(voiceSettings ? { voice_settings: voiceSettings } : {}),
                }),
              }
            );
            if (resp.ok) {
              return ok(
                { bytes: Buffer.from(await resp.arrayBuffer()), provider: "elevenlabs:multilingual-v2" },
                { units: { chars: elInput.length }, ...(attempt ? { note: `after ${attempt + 1} tries` } : {}) }
              );
            }
            lastErr = `HTTP ${resp.status}`;
            let body = "";
            // A dead quota poisons EVERY subsequent line: unless the caller is
            // told, the whole film silently ships on fallback voices (E03's
            // "altered" voice of God was exactly this). The render loop reads
            // the report after its call and halts cleanly instead.
            if (resp.status === 401) {
              let quota: boolean;
              try {
                body = await resp.text();
                quota = /quota_exceeded/.test(body);
              } catch {
                // The reason could not be read (the connection dropped
                // mid-body). A 401 never succeeds on retry, and a halted film
                // can be re-queued while a film in the wrong voices cannot be
                // unshipped: assume the quota.
                quota = true;
                body = "quota_exceeded (assumed)";
              }
              if (quota && report) report.elQuotaRefused = true;
            }
            last = httpFail(resp.status, body, resp.headers);
            // Only transient statuses earn a retry; a 401/404 never will succeed.
            if (![429, 500, 502, 503, 504].includes(resp.status)) break;
          } catch (e) {
            lastErr = String(e instanceof Error ? e.message : e).slice(0, 120);
          }
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
        console.error(
          `[tts] ElevenLabs failed for voice "${customVoiceId ?? "default"}" after retries (${lastErr}) — falling back to xAI. Character voices may sound wrong in this render.`
        );
        // Gender-safe landing: the engine's legacy tag names (luna/helix) are
        // FEMALE xAI voices, but they're mapped to boy voices on ElevenLabs —
        // a raw fallback once flipped Eli's line into a woman's voice mid-film.
        // One rare fallback line may sound different, but never the wrong sex.
        const GENDER_SAFE: Record<string, string> = { luna: "kepler", helix: "cosmo", eve: "aurora" };
        if (customVoiceId && GENDER_SAFE[customVoiceId]) customVoiceId = GENDER_SAFE[customVoiceId];
        return last ?? fail("error", { note: lastErr });
      };
    }
  }

  // xAI TTS: Grok voices at $15/1M chars on the key already connected.
  const xaiKey = resolveField("llm", "xaiApiKey");
  if (xaiKey) {
    executors.xai = async () => {
      // The creator's cloned voice wins; then the operator's pick; then eve.
      // A misconfigured voice name (a model name pasted into the voice field
      // once took every render down) falls back to eve instead of failing.
      const picked = customVoiceId || resolveField("voiceover", "xaiVoiceId") || "eve";
      let last: Failed | null = null;
      for (const voice of picked === "eve" ? ["eve"] : [picked, "eve"]) {
        const resp = await fetch("https://api.x.ai/v1/tts", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${xaiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: stripEmotionTags(input), voice_id: voice, language }),
        });
        if (resp.ok) {
          return ok(
            { bytes: Buffer.from(await resp.arrayBuffer()), provider: `xai:tts:${voice}` },
            { units: { chars: input.length }, servedModel: `tts:${voice}` }
          );
        }
        last = httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
      }
      return last ?? fail("error");
    };
  }

  const openaiKey = resolveField("llm", "openaiApiKey");
  if (openaiKey) {
    executors.openai = async (m) => {
      const resp = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: m.model, voice: "onyx", input: stripEmotionTags(input) }),
      });
      if (!resp.ok) return httpFail(resp.status, await resp.text().catch(() => ""), resp.headers);
      return ok(
        { bytes: Buffer.from(await resp.arrayBuffer()), provider: "openai:tts-1" },
        { units: { chars: input.length } }
      );
    };
  }

  const elField = resolveField("voiceover", tagged ? "elevenTagsModel" : "elevenModel");
  const res = await routeCall<Speech>(tagged ? "tts.expressive" : "tts", executors, {
    purpose: `voice:${customVoiceId ?? "narrator"}`,
    language,
    units: { chars: input.length },
    // The integration's model fields stay the operator's override.
    prefer: elField ? `elevenlabs:${elField}` : null,
  });
  return res.ok ? res.value : null;
}
