import { defineConfig, transformWithEsbuild } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [
    {
      name: 'treat-js-files-as-jsx',
      async transform(code, id) {
        if (!id.match(/src\/.*\.js$/)) return null;
        return transformWithEsbuild(code, id, {
          loader: 'jsx',
          jsx: 'automatic',
        });
      },
    },
    react(),
  ],
  define: {
    global: 'window',
    'process.env': {},
  },
  build: {
    outDir: 'build',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('pdf.worker')) return 'pdfjs-worker';
            if (id.includes('pdfjs-dist')) return 'pdfjs';
            // v5.14.0: Excel reader for the AREX knowledge base, loaded only when a file is uploaded.
            if (/node_modules\/(read-excel-file|fflate)\//.test(id)) return 'xlsx-reader';
            // v5.13.0: Word reader, loaded only when a document file is uploaded (not at start).
            if (/node_modules\/(mammoth|jszip|bluebird|lop|dingbat-to-unicode|underscore|@xmldom|xmlbuilder|base64-js|pako|lie|immediate|setimmediate|readable-stream|process-nextick-args|util-deprecate|inherits|isarray|safe-buffer|string_decoder|core-util-is|option|argparse|sprintf-js)\//.test(id)) return 'docx-reader';
            if (id.includes('@atlaskit/')) return 'atlaskit';
            if (id.includes('@forge/')) return 'forge';
            if (id.includes('@tanstack/')) return 'query';
            return 'vendor';
          }
        },
      },
    },
  },
  optimizeDeps: {
    force: true,
    esbuildOptions: {
      loader: {
        '.js': 'jsx',
      },
    },
  },
});
