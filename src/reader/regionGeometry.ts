/** Fractional coordinates in the rotated, visible crop box, as displayed. */
export type RegionBox = [number, number, number, number];
export interface Plane {
  left: number; top: number; width: number; height: number;
}

const unit = (n: number) => Math.max(0, Math.min(1, n));

export function boxForDrag(bounds: Plane, x0: number, y0: number, x1: number, y1: number): RegionBox | undefined {
  if (!(bounds.width > 0 && bounds.height > 0) ||
      ![bounds.width,bounds.height,bounds.left,bounds.top,x0,y0,x1,y1].every(Number.isFinite)) return;
  const x = unit((Math.min(x0,x1) - bounds.left)/bounds.width);
  const y = unit((Math.min(y0,y1) - bounds.top)/bounds.height);
  const w = unit((Math.max(x0,x1) - bounds.left)/bounds.width) - x;
  const h = unit((Math.max(y0,y1) - bounds.top)/bounds.height) - y;
  if (w*bounds.width < 3 || h*bounds.height < 3) return;
  return [x,y,w,h];
}

// Render at the requested physical DPI, independent of monitor scaling or zoom.
// Ceil the crop size so no content at the lower/right edge is lost.
export const MAX_REGION_PIXELS = 8_800_000;
const MAX_SIDE = 8192;
export function regionRaster(widthPt: number, heightPt: number, box: RegionBox, dpi: number) {
  const [x,y,w,h] = box;
  if (![widthPt,heightPt,x,y,w,h,dpi].every(Number.isFinite) || widthPt <= 0 || heightPt <= 0 ||
      dpi <= 0 || x < 0 || y < 0 || w <= 0 || h <= 0 || x+w > 1.000001 || y+h > 1.000001)
    throw Error('readerRegion.failed');
  const cw = widthPt*w, ch = heightPt*h;
  // A one-pixel guard in each axis accounts for rounding near the cap.
  let scale = Math.min(dpi/72, MAX_SIDE/cw, MAX_SIDE/ch);
  if (Math.ceil(cw*scale)*Math.ceil(ch*scale) > MAX_REGION_PIXELS)
    scale = Math.min(scale, Math.sqrt((MAX_REGION_PIXELS-2*MAX_SIDE-1)/(cw*ch)));
  const width = Math.min(MAX_SIDE, Math.ceil(cw*scale));
  const height = Math.min(MAX_SIDE, Math.ceil(ch*scale));
  if (!width || !height || !Number.isFinite(scale) || scale <= 0) throw Error('readerRegion.failed');
  return { width, height, scale, left: x*widthPt*scale, top: y*heightPt*scale };
}

export function printPages(range: string, count: number): number[] {
  if (!Number.isSafeInteger(count) || count < 1 || range.length > 4096) throw Error('readerRegion.rangeInvalid');
  const input = range.trim().replace(/[０-９]/g,d=>String(d.charCodeAt(0)-0xff10))
    .replace(/[–—−－]/g,'-').replace(/[、，]/g,',');
  const out: number[] = [];
  for (const item of (input || `1-${count}`).split(',')) {
    const match = /^\s*([0-9]+)\s*(?:-\s*([0-9]+)\s*)?$/.exec(item);
    const a = Number(match?.[1]), b = Number(match?.[2] ?? a);
    if (!match || a < 1 || a > b || b > count) throw Error('readerRegion.rangeInvalid');
    if (out.length + b - a + 1 > 1000) throw Error('readerRegion.printLimit');
    for (let n=a;n<=b;n++) out.push(n);
  }
  return out;
}

// Insert a UTF-8 Source iTXt chunk after the fixed PNG signature + IHDR.
// The IDAT bytes remain untouched. Keep the rest of the encoded Blob by reference.
export function withSource(png: Blob, reference: string): Blob {
  const payload = new TextEncoder().encode('iTXtSource\0\0\0\0\0' + reference.replaceAll('\0',''));
  let crc = 0xffffffff;
  for (const byte of payload) {
    crc ^= byte;
    for (let i=0; i<8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  const word = (n:number) => {
    const bytes = new DataView(new ArrayBuffer(4));
    bytes.setUint32(0,n,false);
    return bytes.buffer;
  };
  return new Blob([png.slice(0,33),word(payload.length-4),payload,word(crc ^ 0xffffffff),png.slice(33)],
    {type:'image/png'});
}
