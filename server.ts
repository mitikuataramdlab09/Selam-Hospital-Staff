import "dotenv/config";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { getDb } from "./server/db.ts";
import { createApiRouter } from "./server/routes.ts";

export interface AppOptions {
  getDatabase?: () => DatabaseSync;
  fastapiUpstreamUrl?: string;
}

function resolveUpstreamUrl(explicit?: string): URL | null {
  const raw = (explicit ?? process.env.FASTAPI_UPSTREAM_URL ?? "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed;
  } catch {
    return null;
  }
}

function createUpstreamProxyMiddleware(upstream: URL) {
  return (req: Request, res: Response) => {
    const targetUrl = new URL(req.originalUrl, upstream);
    const client = targetUrl.protocol === "https:" ? https : http;
    const headers: http.OutgoingHttpHeaders = {
      ...req.headers,
      host: targetUrl.host,
    };
    const proxyReq = client.request(
      targetUrl,
      { method: req.method, headers },
      (proxyRes) => {
        if (!res.headersSent) {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        }
        proxyRes.pipe(res);
      }
    );
    proxyReq.setTimeout(30000, () => {
      proxyReq.destroy(new Error("Upstream request timeout"));
    });
    proxyReq.on("error", () => {
      if (!res.headersSent) {
        res.status(503).json({ detail: "Unable to connect. Please try again." });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
    req.on("aborted", () => proxyReq.destroy());
    req.pipe(proxyReq);
  };
}

export function createApiApp(options: AppOptions = {}): Express {
  const app = express();
  app.set("trust proxy", true);

  const upstream = resolveUpstreamUrl(options.fastapiUpstreamUrl);
  if (upstream) {
    app.use("/api", createUpstreamProxyMiddleware(upstream));
  } else {
    const databaseProvider = options.getDatabase ?? getDb;
    // Ensure database schema and RBAC seed exist immediately at startup
    databaseProvider();
    app.use("/api/v1", createApiRouter(databaseProvider));
    app.use("/api", (_req: Request, res: Response) => {
      res.status(404).json({ detail: "API endpoint not found." });
    });
  }

  return app;
}

async function attachFrontend(app: Express): Promise<void> {
  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    return;
  }

  const distDir = path.resolve(process.cwd(), "dist");
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.use((_req: Request, res: Response, next: NextFunction) => {
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
        return;
      }
      next();
    });
  }
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || "0.0.0.0";
  const app = createApiApp();
  await attachFrontend(app);

  app.listen(port, host, () => {
    console.log(
      `SELAM CAFETERIA MANAGEMENT SYSTEM server listening on http://${host}:${port}`
    );
  });
}

const isDirectRun =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("Failed to start SELAM server:", err);
    process.exit(1);
  });
}
