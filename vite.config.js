import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 开发态同时挂载轻量红果官网代理，方便未安装 Rust 工具链时也能直接用 npm run dev 调试 UI 和真实接口
const hongguoProxyPlugin = () => ({
  name: 'hongguo-dev-proxy',
  configureServer(server) {
    server.middlewares.use('/__hg_api', async (req, res) => {
      try {
        const { handleDevApi } = await import('./scripts/dev-api.mjs');
        await handleDevApi(req, res);
      } catch (err) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.end(JSON.stringify({ success: false, error: String(err?.message || err) }));
      }
    });
  },
});

export default defineConfig({
  plugins: [react(), hongguoProxyPlugin()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**'],
    },
  },
  esbuild: {
    legalComments: 'none',
    drop: ['debugger'],
  },
  build: {
    target: 'es2021',
    minify: 'esbuild',
    cssMinify: 'esbuild',
    sourcemap: false,
    reportCompressedSize: false,
    assetsInlineLimit: 4096,
    modulePreload: {
      polyfill: false,
    },
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/react/') || id.includes('node_modules/react-dom/')) {
            return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
});
