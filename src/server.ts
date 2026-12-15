import http, { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  checkHealth,
  createTier,
  deleteMonthlyRecord,
  deleteTierById,
  getFullState,
  initSchema,
  MonthlyRecord,
  PortfolioSettings,
  updateSettings,
  updateTierById,
  upsertMonthlyRecord,
} from "./db.js";

const PORT = Number(process.env.PORT) || 3000;
const HTML_PATH = path.resolve(process.cwd(), "index.html");

function sendJson(res: ServerResponse, status: number, payload: unknown, logLabel: string) {
  console.log(`[API] ${logLabel} -> ${status}`);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return {} as T;
  }
  return JSON.parse(raw) as T;
}

function parseId(pathname: string, prefix: string): number | null {
  if (!pathname.startsWith(prefix)) return null;
  const rawId = pathname.slice(prefix.length);
  const id = Number(rawId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function handleRequest(req: IncomingMessage, res: ServerResponse) {
  const method = req.method || "GET";
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;
  const label = `${method} ${pathname}`;

  try {
    if (
      method === "GET" &&
      (pathname === "/" || pathname === "/index.html" || pathname === "/midas-sol-hesaplayici.html")
    ) {
      const html = await readFile(HTML_PATH, "utf8");
      console.log(`[API] ${label} -> 200`);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      const health = await checkHealth();
      sendJson(res, 200, health, label);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      const state = await getFullState();
      sendJson(res, 200, state, label);
      return;
    }

    if (method === "PUT" && pathname === "/api/settings") {
      const body = await readJsonBody<PortfolioSettings>(req);
      const settings = await updateSettings(body);
      sendJson(res, 200, { settings }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/tiers") {
      const body = await readJsonBody<{ type: "SATIŞ" | "ALIM"; solAmount: number; priceUsd: number }>(req);
      const tier = await createTier(body);
      sendJson(res, 201, { tier }, label);
      return;
    }

    const tierId = parseId(pathname, "/api/tiers/");
    if (tierId !== null && method === "PUT") {
      const body = await readJsonBody<{ type: "SATIŞ" | "ALIM"; solAmount: number; priceUsd: number }>(req);
      const tier = await updateTierById(tierId, body);
      if (!tier) {
        sendJson(res, 404, { error: "Kademe bulunamadı" }, label);
        return;
      }
      sendJson(res, 200, { tier }, label);
      return;
    }

    if (tierId !== null && method === "DELETE") {
      const deleted = await deleteTierById(tierId);
      if (!deleted) {
        sendJson(res, 404, { error: "Kademe bulunamadı" }, label);
        return;
      }
      sendJson(res, 200, { ok: true }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/records") {
      const body = await readJsonBody<Omit<MonthlyRecord, "id">>(req);
      if (!body.month) {
        sendJson(res, 400, { error: "Ay bilgisi zorunludur" }, label);
        return;
      }
      const record = await upsertMonthlyRecord(body);
      sendJson(res, 200, { record }, label);
      return;
    }

    const recordId = parseId(pathname, "/api/records/");
    if (recordId !== null && method === "DELETE") {
      const deleted = await deleteMonthlyRecord(recordId);
      if (!deleted) {
        sendJson(res, 404, { error: "Kayıt bulunamadı" }, label);
        return;
      }
      sendJson(res, 200, { ok: true }, label);
      return;
    }

    sendJson(res, 404, { error: "Not Found" }, label);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[API ERROR] ${label}:`, message);
    sendJson(res, 500, { error: message }, label);
  }
}

async function start() {
  await initSchema();
  const health = await checkHealth();
  const server = http.createServer((req, res) => {
    void handleRequest(req, res);
  });
  server.listen(PORT, () => {
    console.log(
      `Server running at http://localhost:${PORT} (Neon Postgres connected: ${health.database})`
    );
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
