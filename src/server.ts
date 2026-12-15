import http, { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { analyzePortfolioWithGemini, AnalyzeRequest, isAiConfigured } from "./ai.js";
import {
  checkHealth,
  createTier,
  deleteMonthlyRecord,
  deleteTierById,
  ensureSchema,
  getFullState,
  isDatabaseConfigured,
  MonthlyRecord,
  PortfolioSettings,
  updateSettings,
  updateTierById,
  upsertMonthlyRecord,
} from "./db.js";

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 256 * 1024;

function resolveHtmlPath(): string {
  const candidates = [
    fileURLToPath(new URL("../index.html", import.meta.url)),
    fileURLToPath(new URL("../../index.html", import.meta.url)),
    path.resolve(process.cwd(), "index.html"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return candidates[0];
}

const HTML_PATH = resolveHtmlPath();

function sendJson(res: ServerResponse, status: number, payload: unknown, logLabel: string) {
  console.log(`[API] ${logLabel} -> ${status}`);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

async function readJsonBody<T>(req: IncomingMessage): Promise<T> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_BODY_BYTES) {
      throw new Error("İstek boyutu sınırı aşıldı.");
    }
    chunks.push(buf);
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

function requireDatabase(res: ServerResponse, label: string): boolean {
  if (!isDatabaseConfigured()) {
    sendJson(
      res,
      503,
      { configured: false, error: "DATABASE_URL tanımlı değil." },
      label
    );
    return false;
  }
  return true;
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

    if (method === "GET" && pathname === "/api/ai-status") {
      sendJson(res, 200, { configured: isAiConfigured() }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/ai-analyze") {
      if (!isAiConfigured()) {
        sendJson(
          res,
          503,
          {
            error:
              "GEMINI_API_KEY tanımlı değil. Vercel Environment Variables veya .env.local dosyasına ekleyin.",
          },
          label
        );
        return;
      }
      const body = await readJsonBody<AnalyzeRequest>(req);
      if (!body || !body.settings) {
        sendJson(res, 400, { error: "Portföy verisi (settings) zorunludur." }, label);
        return;
      }
      const result = await analyzePortfolioWithGemini(body);
      sendJson(res, 200, { ok: true, ...result }, label);
      return;
    }

    if (method === "GET" && pathname === "/api/health") {
      if (!requireDatabase(res, label)) return;
      const health = await checkHealth();
      sendJson(res, 200, health, label);
      return;
    }

    if (method === "GET" && pathname === "/api/state") {
      if (!requireDatabase(res, label)) return;
      const state = await getFullState();
      sendJson(res, 200, state, label);
      return;
    }

    if (method === "PUT" && pathname === "/api/settings") {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<PortfolioSettings>(req);
      const settings = await updateSettings(body);
      sendJson(res, 200, { settings }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/tiers") {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<{ type: "SATIŞ" | "ALIM"; solAmount: number; priceUsd: number }>(req);
      const tier = await createTier(body);
      sendJson(res, 201, { tier }, label);
      return;
    }

    const tierId = parseId(pathname, "/api/tiers/");
    if (tierId !== null && method === "PUT") {
      if (!requireDatabase(res, label)) return;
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
      if (!requireDatabase(res, label)) return;
      const deleted = await deleteTierById(tierId);
      if (!deleted) {
        sendJson(res, 404, { error: "Kademe bulunamadı" }, label);
        return;
      }
      sendJson(res, 200, { ok: true }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/records") {
      if (!requireDatabase(res, label)) return;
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
      if (!requireDatabase(res, label)) return;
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

const server = http.createServer((req, res) => {
  void handleRequest(req, res);
});

server.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});

if (isDatabaseConfigured()) {
  ensureSchema().catch((err) => {
    console.error("Neon schema init warning:", err instanceof Error ? err.message : String(err));
  });
}

export default server;
