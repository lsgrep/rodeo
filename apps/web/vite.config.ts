import { webBuild } from './buildInfo';
import { defineConfig, type Plugin } from 'vite';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';

// Compress the final bytes once, before the CLI bundles the web directory.
function compressedAssets(): Plugin {
  return {
    name: 'rodeo-compressed-assets',
    async writeBundle({ dir }, bundle) {
      if (!dir) return;
      await Promise.all(Object.values(bundle).map(async file => {
        if (!/\.(js|css)$/.test(file.fileName)) return;
        const bytes = file.type === 'chunk' ? file.code : file.source;
        if (bytes.length < 1024) return;
        const path = join(dir, file.fileName);
        const [br, gz] = await Promise.all([
          promisify(brotliCompress)(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } }),
          promisify(gzip)(bytes),
        ]);
        await Promise.all([writeFile(path + '.br', br), writeFile(path + '.gz', gz)]);
      }));
    },
  };
}

export default defineConfig({
  define: { __WEB_BUILD__: JSON.stringify(webBuild) },
  plugins: [react(), tailwindcss(), compressedAssets()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    rollupOptions: {
      input: {
        remote: fileURLToPath(new URL('./remote.html', import.meta.url)),
        index: fileURLToPath(new URL('./index.html', import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          // Let Rollup isolate the lazy Mermaid graph. Grouping its shared dependencies here pulls diagrams into startup.
          if (id.includes('/@xyflow/') || id.includes('/@dagrejs/') || id.includes('/d3-')) return 'vendor-flow';
          if (id.includes('/@xterm/')) return 'vendor-xterm';
          if (id.includes('/pdfjs-dist/')) return 'vendor-pdf';
          if (id.includes('/react-markdown/') || id.includes('/remark-') || id.includes('/micromark') || id.includes('/mdast-') || id.includes('/hast-') || id.includes('/lowlight/') || id.includes('/highlight.js/')) return 'vendor-markdown';
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4310',
        changeOrigin: false,
      },
      '/ws': {
        target: 'ws://127.0.0.1:4310',
        ws: true,
      },
    },
  },
});
