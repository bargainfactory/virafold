import { resolveField } from "./integrations";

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
  const input = applyPronunciations(deAcronym(text.trim())).slice(0, MAX_TTS_CHARS);
  if (!input) return null;

  const elevenKey = resolveField("voiceover", "elevenlabsApiKey");
  if (elevenKey) {
    // Per-character casting survives the provider: the voiceover integration's
    // elevenVoiceMap (JSON) maps the engine's voice names to ElevenLabs voice
    // IDs — {"eve":"<id>","luna":"<id>","default":"<id>"}. A requested voice
    // with NO mapping skips ElevenLabs for that line (falling through to xAI)
    // instead of collapsing the whole cast into one narrator.
    let elVoice: string | null = null;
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
    if (elVoice) {
      const elInput = normalizeCues(input);
      // A mapped character voice must NOT silently fall through to xAI: the
      // engine's names (luna/helix) are female xAI voices, so one 429 mid-film
      // used to flip a boy's line into a woman's voice with no trace. Retry
      // transient failures with backoff, and log loudly if we still fall back.
      let lastErr = "";
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const resp = await fetch(
            `https://api.elevenlabs.io/v1/text-to-speech/${elVoice}?output_format=mp3_44100_128`,
            {
              method: "POST",
              headers: { "xi-api-key": elevenKey, "Content-Type": "application/json" },
              // Operator-configurable model (voiceover integration's
              // elevenModel field, e.g. "eleven_v4" — probed working
              // 2026-10-28). The default stays multilingual_v2 so a model
              // change is a deliberate act at a season boundary, never a
              // silent mid-season voice shift.
              body: JSON.stringify({
                text: elInput,
                model_id: EMOTION_TEST_RE.test(elInput)
                  ? resolveField("voiceover", "elevenTagsModel") || "eleven_v3"
                  : resolveField("voiceover", "elevenModel") || "eleven_multilingual_v2",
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
            return {
              bytes: Buffer.from(await resp.arrayBuffer()),
              provider: "elevenlabs:multilingual-v2",
            };
          }
          lastErr = `HTTP ${resp.status}`;
          // A dead quota poisons EVERY subsequent line: unless the caller is
          // told, the whole film silently ships on fallback voices (E03's
          // "altered" voice of God was exactly this). The render loop reads
          // the report after its call and halts cleanly instead.
          if (resp.status === 401) {
            let quota: boolean;
            try {
              quota = /quota_exceeded/.test(await resp.text());
            } catch {
              // The reason could not be read (the connection dropped
              // mid-body). A 401 never succeeds on retry, and a halted film
              // can be re-queued while a film in the wrong voices cannot be
              // unshipped: assume the quota.
              quota = true;
            }
            if (quota && report) report.elQuotaRefused = true;
          }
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
    }
  }

  // xAI TTS: Grok voices at $15/1M chars on the key already connected.
  const xaiKey = resolveField("llm", "xaiApiKey");
  if (xaiKey) {
    try {
      // The creator's cloned voice wins; then the operator's pick; then eve.
      // A misconfigured voice name (a model name pasted into the voice field
      // once took every render down) falls back to eve instead of failing.
      const picked = customVoiceId || resolveField("voiceover", "xaiVoiceId") || "eve";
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
          return {
            bytes: Buffer.from(await resp.arrayBuffer()),
            provider: `xai:tts:${voice}`,
          };
        }
      }
    } catch {
      /* fall through to OpenAI */
    }
  }

  const openaiKey = resolveField("llm", "openaiApiKey");
  if (openaiKey) {
    try {
      const resp = await fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${openaiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "tts-1", voice: "onyx", input: stripEmotionTags(input) }),
      });
      if (resp.ok) {
        return { bytes: Buffer.from(await resp.arrayBuffer()), provider: "openai:tts-1" };
      }
    } catch {
      /* no TTS available */
    }
  }

  return null;
}
