import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    assetsInlineLimit: 0,
    rollupOptions: {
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
