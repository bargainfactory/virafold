# Read a rendered tune back by detection, before anyone mixes it.
#   node tunes.mjs <tune> x-dry.wav --notes          (the note list the tool played)
#   node tunes.mjs <tune> x-melody.wav --melody-only (sopranos and harp only)
#   python verify.py x-melody.wav x-dry.notes.json
# Pitch: one pitch per interval between detected onsets, chosen by a harmonic score with a
#        half-harmonic penalty (the "ah" vowel's strong second harmonic fools YIN-type trackers);
#        the sequence of pitch changes must equal the note list's.
# Rhythm: every note must start with a detected pluck within 40 ms of its place.
# Needs numpy only.
import sys, json, wave, difflib, numpy as np

NN = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
def nm(m): return f"{NN[m % 12]}{m // 12 - 1}"

def load(p):
    w = wave.open(p, "rb"); sr = w.getframerate(); ch = w.getnchannels()
    x = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float64) / 32768
    return x.reshape(-1, ch).mean(axis=1), sr

def flux_curve(x, sr):
    N = 1024; hop = 128; win = np.hanning(N); prev = None; fl = []
    band = np.fft.rfftfreq(N, 1 / sr) > 1500
    for i in range(0, len(x) - N, hop):
        s = np.abs(np.fft.rfft(x[i:i + N] * win))[band]
        fl.append(0 if prev is None else np.sum(np.maximum(0, s - prev))); prev = s
    return np.array(fl), (np.arange(len(fl)) * hop + N / 2) / sr

def onsets(fl, ft, sr, mingap, exp):
    hop = 128; w = int(1.0 * sr / hop); g = int(mingap * sr / hop); pk = []
    for i in range(2, len(fl) - 2):
        loc = fl[max(0, i - w):i + w]
        if fl[i] == max(fl[max(0, i - g):i + g + 1]) and fl[i] > np.median(loc) + 1.5 * np.std(loc) and fl[i] > 0.05 * fl.max():
            if not pk or ft[i] - pk[-1] > mingap: pk.append(ft[i])
    # a note the peak-picker missed (repeated notes) still counts if a pluck stands 2x above the 0.5 s before it
    for e in exp:
        if not pk or min(abs(o - e["t"]) for o in pk) > 0.04:
            near = (ft > e["t"] - 0.04) & (ft < e["t"] + 0.04); before = (ft > e["t"] - 0.5) & (ft < e["t"] - 0.06)
            if fl[near].max() >= 2 * np.median(fl[before]): pk.append(float(ft[near][np.argmax(fl[near])]))
    return np.array(sorted(pk))

def main(stem, notes):
    j = json.load(open(notes)); exp = j["notes"]; U = j["unit"]
    x, sr = load(stem); fl, ft = flux_curve(x, sr); on = onsets(fl, ft, sr, 0.4 * U, exp)
    lo = min(e["midi"] for e in exp) - 5; hi = max(e["midi"] for e in exp) + 5
    NF = 1 << 16; fq = np.fft.rfftfreq(NF, 1 / sr); segs = []
    for a, b in zip(on, list(on[1:]) + [on[-1] + 2 * U]):
        fr = x[int((a + 0.2 * (b - a)) * sr):int((a + 0.8 * (b - a)) * sr)]
        if len(fr) < 2048 or np.sqrt(np.mean(fr ** 2)) < 2e-3: continue
        sp = np.abs(np.fft.rfft(fr * np.hanning(len(fr)), NF))
        def A(f):
            if f > sr / 2 - 200: return 0.0
            i = np.searchsorted(fq, f); w = max(2, int(0.012 * f / (sr / NF))); return sp[max(0, i - w):i + w + 1].max()
        c = max(range(lo, hi + 1), key=lambda c: sum(A(h * 440 * 2 ** ((c - 69) / 12)) / h ** 0.3 for h in range(1, 9))
                - sum(A((h - 0.5) * 440 * 2 ** ((c - 69) / 12)) / h ** 0.3 for h in range(1, 9)))
        f = 440 * 2 ** ((c - 69) / 12); i = np.searchsorted(fq, f); w = int(0.03 * f / (sr / NF))
        segs.append((a, c, 1200 * np.log2(fq[i - w + int(np.argmax(sp[i - w:i + w + 1]))] / f)))
    det = [s[1] for s in segs]; det_c = [m for n, m in enumerate(det) if n == 0 or m != det[n - 1]]
    want = [e["midi"] for e in exp]; want_c = [m for n, m in enumerate(want) if n == 0 or m != want[n - 1]]
    ops = [o for o in difflib.SequenceMatcher(a=want_c, b=det_c, autojunk=False).get_opcodes() if o[0] != "equal"]
    offs = [np.min(np.abs(on - e["t"])) for e in exp]; hit = sum(1 for d in offs if d <= 0.04)
    print(f"{stem}: pitch sequence {'IDENTICAL' if not ops else 'DIFFERS'} ({len(want_c)} pitch changes); "
          f"median tuning {np.median([abs(s[2]) for s in segs]):.0f} cents; note starts found {hit}/{len(exp)} "
          f"(max {1000 * max(d for d in offs if d <= 0.04):.0f} ms off)")
    for op, a1, a2, b1, b2 in ops:
        print(f"   {op}: expected {[nm(m) for m in want_c[a1:a2]]} heard {[nm(m) for m in det_c[b1:b2]]}")
    print("   first phrase heard:", " ".join(nm(m) for m in det_c[:10]))
    return not ops and hit == len(exp)

if __name__ == "__main__":
    sys.exit(0 if main(sys.argv[1], sys.argv[2]) else 1)
