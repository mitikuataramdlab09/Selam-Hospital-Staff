import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import http from 'http';
import https from 'https';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  const apiTargetBase =
    process.env.VITE_API_BASE_URL ||
    (process.env.CONTROL_PLANE_PORT === '8000'
      ? 'http://127.0.0.1:8001'
      : 'http://127.0.0.1:8000');

  return {
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'clean-api-proxy',
        apply: 'serve',
        configureServer(server) {
          server.middlewares.use((req, res, next) => {
            const reqUrl = req.url || '';
            if (
              reqUrl !== '/api' &&
              !reqUrl.startsWith('/api/') &&
              !reqUrl.startsWith('/api?')
            ) {
              next();
              return;
            }

            let targetUrl: URL;
            try {
              targetUrl = new URL(reqUrl, apiTargetBase);
            } catch {
              if (!res.headersSent) {
                res.writeHead(502, {'Content-Type': 'application/json'});
                res.end(JSON.stringify({detail: 'Unable to connect. Please try again.'}));
              }
              return;
            }

            const client = targetUrl.protocol === 'https:' ? https : http;
            const headers: http.OutgoingHttpHeaders = {
              ...req.headers,
              host: targetUrl.host,
            };

            const proxyReq = client.request(
              targetUrl,
              {
                method: req.method,
                headers,
              },
              (proxyRes) => {
                if (!res.headersSent) {
                  res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
                }
                proxyRes.pipe(res);
              },
            );

            proxyReq.setTimeout(30000, () => {
              proxyReq.destroy(new Error('Upstream request timeout'));
            });

            proxyReq.on('error', () => {
              if (!res.headersSent) {
                res.writeHead(503, {'Content-Type': 'application/json'});
                res.end(JSON.stringify({detail: 'Unable to connect. Please try again.'}));
              } else if (!res.writableEnded) {
                res.end();
              }
            });

            req.on('aborted', () => {
              proxyReq.destroy();
            });

            req.pipe(proxyReq);
          });
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
