// Resolve literal graphicx paths under the document root, never as a URL.
// The native reader separately checks each component for junctions/symlinks.
export function imageChoices(name: string, directories: string[], sourceDir = ''): string[] {
  function literal(value: string) {
    const s = value.trim().replace(/^\.\//, '').replace(/\/+$/, '');
    if (!s || s.length > 255 || /[\\:\x00-\x1f?*%"<>|{}~#$]/.test(s)) return '';
    const segments = s.split('/');
    if (segments.some(part => !part || part[0] === '.' || /[. ]$/.test(part) ||
        /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(part))) return '';
    return s;
  }
  const n = literal(name);
  if (!n) return [];
  const ext = /\.[^/.]+$/.test(n);
  if (ext && !/\.(?:pdf|png|jpe?g|webp|svg|gif)$/i.test(n)) return [];
  const choices: string[] = [];
  for (const dir of new Set(['', ...directories.slice(0, 6).map(literal), literal(sourceDir)])) {
    const path = (dir ? dir + '/' : '') + n;
    for (const suffix of ext ? [''] : ['.pdf', '.png', '.jpg', '.jpeg']) {
      choices.push(path + suffix);
    }
  }
  return choices;
}

export interface BitmapInfo { mime: string; width: number; height: number }

// Inspect dimensions before decoding, including JPEGs with ancillary markers.
export function bitmapInfo(data: Uint8Array): BitmapInfo | null {
  if (data.length < 24) return null;
  const view = new DataView(data.buffer, data.byteOffset, data.length);
  const bounded = (mime: string, width: number, height: number) => width && height &&
    width * height <= 16 * 1024 * 1024 && Math.max(width, height) <= 16384 ? { mime, width, height } : null;
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a && view.getUint32(12) === 0x49484452)
    return bounded('image/png', view.getUint32(16), view.getUint32(20));
  if (view.getUint16(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < data.length && data[i] === 0xff) {
      if (data[i + 1] === 0xff) { ++i; continue; }
      const marker = data[i + 1], len = view.getUint16(i + 2);
      if (marker === 0xda || len < 2 || i + 2 + len > data.length) return null;
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return bounded('image/jpeg', view.getUint16(i + 7), view.getUint16(i + 5));
      i += 2 + len;
    }
  }
  if (view.getUint32(0) === 0x47494638) return bounded('image/gif', view.getUint16(6, true), view.getUint16(8, true));
  if (data.length >= 30 && view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) {
    const type = view.getUint32(12);
    if (type === 0x56503820)
      return bounded('image/webp', view.getUint16(26, true) & 16383, view.getUint16(28, true) & 16383);
    if (type === 0x5650384c) {
      const bits = view.getUint32(21, true);
      return bounded('image/webp', (bits & 16383) + 1, ((bits >> 14) & 16383) + 1);
    }
    if (type === 0x56503858)
      return bounded('image/webp', (view.getUint32(24, true) & 0xffffff) + 1, (view.getUint32(26, true) >>> 8) + 1);
  }
  return null;
}
