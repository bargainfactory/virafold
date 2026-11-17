/**
 * On-device face descriptors for the Event Gallery (browser only).
 *
 * face-api (SSD MobileNet v1 + 68-point landmarks + recognition net) is
 * loaded with a dynamic import from self-hosted weights in /models/face-api,
 * so it never enters a server bundle or any other page. Descriptors are
 * 128-float vectors; two faces of the same person are typically < 0.5 apart
 * (euclidean). The gallery stores them int8-quantized (see QFace) and only
 * sends them to a guest's phone after the guest chooses to search. Nothing
 * in this file sends an image anywhere.
 */

type FaceApi = typeof import("@vladmandic/face-api");

let loading: Promise<FaceApi> | null = null;

export function loadFaceApi(): Promise<FaceApi> {
  if (!loading) {
    loading = (async () => {
      const faceapi = await import("@vladmandic/face-api");
      const tf = faceapi.tf as unknown as {
        setBackend?: (b: string) => Promise<boolean>;
        ready?: () => Promise<void>;
      };
      try {
        if (tf.setBackend) await tf.setBackend("webgl");
      } catch {
        /* fall back to whatever backend is available */
      }
      if (tf.ready) await tf.ready();
      const uri = "/models/face-api";
      await Promise.all([
        faceapi.nets.ssdMobilenetv1.loadFromUri(uri),
        faceapi.nets.faceLandmark68Net.loadFromUri(uri),
        faceapi.nets.faceRecognitionNet.loadFromUri(uri),
      ]);
      return faceapi;
    })();
    loading.catch(() => {
      loading = null;
    });
  }
  return loading;
}

const round = (d: Float32Array) => Array.from(d, (v) => Math.round(v * 1000) / 1000);

/** Every face in a photo (max 30), as rounded 128-number arrays. */
export async function describeAllFaces(input: HTMLCanvasElement): Promise<number[][]> {
  const faceapi = await loadFaceApi();
  const res = await faceapi
    .detectAllFaces(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.45, maxResults: 30 }))
    .withFaceLandmarks()
    .withFaceDescriptors();
  return res.slice(0, 30).map((r) => round(r.descriptor));
}

/** The single most prominent face in a selfie (quantized like the gallery's
 *  signatures, so matching runs on the same coarse values), or null. */
export async function describeSelfie(input: HTMLCanvasElement): Promise<QFace | null> {
  const faceapi = await loadFaceApi();
  const res = await faceapi
    .detectSingleFace(input, new faceapi.SsdMobilenetv1Options({ minConfidence: 0.4 }))
    .withFaceLandmarks()
    .withFaceDescriptor();
  return res ? quantizeFace(res.descriptor) : null;
}

/**
 * A face signature as the gallery stores and serves it: int8-quantized
 * (q = round(x * 127 / maxabs), per vector, with s = maxabs kept). This is
 * a quarter of the size of the float form and deliberately coarser.
 */
export interface QFace {
  s: number;
  q: number[];
}

export function quantizeFace(d: ArrayLike<number>): QFace {
  let max = 0;
  for (let i = 0; i < d.length; i++) max = Math.max(max, Math.abs(d[i]));
  if (!(max > 0)) return { s: 0, q: Array.from({ length: d.length }, () => 0) };
  const s = Math.round(max * 10000) / 10000 || max;
  return { s, q: Array.from(d, (v) => Math.max(-127, Math.min(127, Math.round((v * 127) / s)))) };
}

/** Euclidean distance between two quantized signatures. */
export function faceDistance(a: QFace, b: QFace): number {
  const ka = a.s / 127;
  const kb = b.s / 127;
  let sum = 0;
  for (let i = 0; i < 128; i++) {
    const d = (a.q[i] ?? 0) * ka - (b.q[i] ?? 0) * kb;
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** Draws an image file onto a canvas no larger than maxEdge on its long side,
 *  honouring EXIF orientation. */
export async function fileToCanvas(file: Blob, maxEdge: number): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    return bitmapToCanvas(bmp, maxEdge);
  } finally {
    bmp.close();
  }
}

export function bitmapToCanvas(src: CanvasImageSource & { width: number; height: number }, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("canvas unavailable");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

export function canvasToJpeg(c: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", quality)
  );
}
