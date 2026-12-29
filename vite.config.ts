import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { sourceIdentity } from './tools/build_identity.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const identity = sourceIdentity(__dirname);
const APP_VERSION: string = String(
  JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version || '0.0.0-dev',
).trim();

/** Keep only WOFF2 for KaTeX fonts (Chromium WebView2 and WKWebView natively support WOFF2). */
function katexWoff2Only(): Plugin {
  return {
    name: 'texline-katex-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      if (!id.replace(/\\/g, '/').includes('/katex/dist/katex')) return null;
      if (!code.includes('.woff2')) return null;
      // Strip legacy .woff and .ttf fallbacks from KaTeX @font-face src lists so Vite never emits them.
      const pruned = code.replace(
        /,?\s*url\([^)]*KaTeX_[^)]*\.(?:woff|ttf)\)\s*format\(["'](?:woff|truetype)["']\)/g,
        '',
      );
      return pruned === code ? null : { code: pruned, map: null };
    },
    generateBundle(_options, bundle) {
      for (const fileName of Object.keys(bundle)) {
        if (/KaTeX_[^/\\]*\.(?:woff|ttf)$/i.test(fileName)) {
          delete bundle[fileName];
        }
      }
    },
  };
}

export default defineConfig({
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(APP_VERSION),
    __BUILD_ID__: JSON.stringify(identity.sha256.slice(0,12)),
  },
  plugins: [katexWoff2Only(), {
    name: 'texline-release-identity',
    generateBundle(){
      this.emitFile({type:'asset',fileName:'texline-build.json',
        source:JSON.stringify({version:APP_VERSION,source:identity.sha256})+'\n'});
    }
  }],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: {
      input: { index: path.resolve(__dirname, 'index.html'), reader: path.resolve(__dirname, 'reader.html') },
      output: {
        manualChunks: {
          codemirror: ['@codemirror/state', '@codemirror/view', '@codemirror/commands', '@codemirror/language', '@codemirror/search'],
          katex: ['katex'],
          pdfjs: ['pdfjs-dist'],
        },
      },
    },
  },
  server: {
    port: 5179,
    strictPort: true,
  },
});
