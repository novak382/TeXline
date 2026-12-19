export type OnionOptions = {
  lumaThreshold?: number;
  nightMode?: boolean;
};

export interface OpticalOnionWorkerRequest {
  type: 'onion';
  reqId: number;
  pageNum: number;
  gen: number;
  width: number;
  height: number;
  nightMode: boolean;
  lumaThreshold?: number;
  beforeBuffer: ArrayBuffer;
  afterBuffer: ArrayBuffer;
}

export interface OpticalOnionWorkerResponse {
  type: 'onionResult';
  reqId: number;
  pageNum: number;
  gen: number;
  width: number;
  height: number;
  nightMode: boolean;
  outBuffer: ArrayBuffer;
}

export interface OpticalOnionWorkerErrorResponse {
  type: 'onionError';
  reqId: number;
  pageNum: number;
  gen: number;
  message: string;
}

export type OpticalOnionWorkerOutMessage =
  | OpticalOnionWorkerResponse
  | OpticalOnionWorkerErrorResponse;

type Pixels = Uint8ClampedArray;

export function validRgbaPair(a: Pixels, b: Pixels, w: number, h: number): boolean {
  return Number.isSafeInteger(w) && w > 0 &&
    Number.isSafeInteger(h) && h > 0 &&
    a.length === b.length && a.length === w * h * 4;
}

// Integer thousandths preserve the strict luminance threshold.
export function lumaThousandths(p: Pixels, i: number): number {
  return 299 * p[i]! + 587 * p[i + 1]! + 114 * p[i + 2]!;
}

// Pack through byte views so the palette works on either byte order.
// Entries 0..255 are neutral, 256..511 removed, 512..767 added.
function buildPalette(night: boolean): Int32Array {
  const paper = night ? [17, 20, 27] : [255, 255, 255];

  // Recede unchanged prose into serene archival tracing-paper graphite so
  // deleted (rose) and added (sapphire) ink lift cleanly off the page.
  const inks = night
    ? [[126, 126, 126], [248, 113, 113], [96, 165, 250]]
    : [[146, 146, 146], [220, 38, 38], [37, 99, 235]];

  const rgba = new Uint8ClampedArray(3 * 256 * 4);
  let i = 0;

  for (const ink of inks) {
    for (let k = 0; k <= 255; k++) {
      for (let c = 0; c < 3; c++) {
        rgba[i++] = paper[c]! + (ink[c]! - paper[c]!) * k / 255;
      }
      rgba[i++] = 255;
    }
  }

  return new Int32Array(rgba.buffer);
}

const lightPalette = buildPalette(false);
const darkPalette = buildPalette(true);

function words(data: Pixels): Int32Array {
  const bytes = data.byteOffset % 4 ? data.slice() : data;
  return new Int32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4);
}

// The canvas and worker paths reuse the current ImageData buffer in-place.
// Each pixel is read before overwriting it. Pure helpers allocate their own output.
export function paintOnion(
  a: Pixels,
  b: Pixels,
  out: Pixels,
  opts: OnionOptions = {}
): void {
  const lut = opts.nightMode ? darkPalette : lightPalette;
  const rawLuma = opts.lumaThreshold !== undefined && Number.isFinite(opts.lumaThreshold) ? opts.lumaThreshold : 24;
  const cutoff = 1000 * Math.max(0, rawLuma);

  const dst = words(out);
  const old = words(a);
  const cur = words(b);
  const white = lut[0]!;

  let lastOld = -1;
  let lastCur = -1;
  let lastTint = white;

  for (let p = 0, count = dst.length; p < count; p++) {
    // Opaque white dominates typical typeset pages.
    while (p < count && (old[p]! & cur[p]!) === -1) {
      dst[p++] = white;
    }

    if (p === count) break;

    // Reuse repeated solid ink pairs without recomputing luminance.
    if (old[p] === lastOld && cur[p] === lastCur) {
      dst[p] = lastTint;
      continue;
    }

    lastOld = old[p]!;
    lastCur = cur[p]!;

    const after = lastCur === -1 ? 255000 : lumaThousandths(b, 4 * p);
    const delta = after - (lastOld === -1 ? 255000 : lumaThousandths(a, 4 * p));
    const diff = Math.abs(delta);

    const index = diff <= cutoff
      ? Math.round((255000 - after) / 1000)
      : (delta > 0 ? 256 : 512) + Math.round(diff / 1000);

    dst[p] = lastTint = lut[index]!;
  }

  if (dst.buffer !== out.buffer) {
    out.set(new Uint8ClampedArray(dst.buffer, dst.byteOffset, out.length));
  }
}

export function computeOnionDiff(
  oldData: Uint8ClampedArray,
  newData: Uint8ClampedArray,
  width: number,
  height: number,
  opts: OnionOptions = {}
): Uint8ClampedArray {
  if (!validRgbaPair(oldData, newData, width, height)) {
    return new Uint8ClampedArray(0);
  }

  const out = new Uint8ClampedArray(newData.length);
  paintOnion(oldData, newData, out, opts);
  return out;
}

export function processOpticalOnionRequest(
  req: OpticalOnionWorkerRequest
): { response: OpticalOnionWorkerOutMessage; transfer: Transferable[] } {
  const before = new Uint8ClampedArray(req.beforeBuffer);
  const after = new Uint8ClampedArray(req.afterBuffer);

  if (!validRgbaPair(before, after, req.width, req.height)) {
    return {
      response: {
        type: 'onionError',
        reqId: req.reqId,
        pageNum: req.pageNum,
        gen: req.gen,
        message: 'Invalid RGBA buffer dimensions',
      },
      transfer: [],
    };
  }

  const onionOpts: OnionOptions = { nightMode: req.nightMode };
  if (req.lumaThreshold !== undefined) onionOpts.lumaThreshold = req.lumaThreshold;
  paintOnion(before, after, after, onionOpts);

  return {
    response: {
      type: 'onionResult',
      reqId: req.reqId,
      pageNum: req.pageNum,
      gen: req.gen,
      width: req.width,
      height: req.height,
      nightMode: req.nightMode,
      outBuffer: req.afterBuffer,
    },
    transfer: [req.afterBuffer],
  };
}

interface DedicatedOpticalWorkerScope {
  addEventListener(
    type: 'message',
    listener: (ev: MessageEvent<OpticalOnionWorkerRequest>) => void
  ): void;
  postMessage(message: OpticalOnionWorkerOutMessage, transfer?: Transferable[]): void;
}

const isWorkerGlobal =
  typeof self !== 'undefined' &&
  typeof window === 'undefined' &&
  typeof document === 'undefined' &&
  typeof (self as unknown as Partial<DedicatedOpticalWorkerScope>).addEventListener === 'function' &&
  typeof (self as unknown as Partial<DedicatedOpticalWorkerScope>).postMessage === 'function';

if (isWorkerGlobal) {
  const scope = self as unknown as DedicatedOpticalWorkerScope;
  scope.addEventListener('message', (ev: MessageEvent<OpticalOnionWorkerRequest>) => {
    const data = ev.data;
    if (!data || data.type !== 'onion') return;
    try {
      const { response, transfer } = processOpticalOnionRequest(data);
      scope.postMessage(response, transfer);
    } catch (err) {
      scope.postMessage({
        type: 'onionError',
        reqId: data.reqId,
        pageNum: data.pageNum,
        gen: data.gen,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
