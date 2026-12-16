import http, { IncomingMessage, ServerResponse } from "node:http";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { analyzePortfolioWithGemini, AnalyzeRequest, isAiConfigured } from "./ai.js";
import {
  AssetItem,
  addGoodsExpense,
  recordSale,
  SaleAction,
  bulkUpdateAssetPrices,
  checkHealth,
  createAsset,
  createTier,
  deleteAssetById,
  deleteSaleById,
  deleteMonthlyRecord,
  deleteTierById,
  ensureSchema,
  getFullState,
  isDatabaseConfigured,
  MonthlyRecord,
  PortfolioSettings,
  updateAssetById,
  updateSettings,
  updateTierById,
  upsertMonthlyRecord,
} from "./db.js";
import { INDEX_HTML } from "./index-html.js";
import { fetchLiveRates } from "./rates.js";

const PORT = Number(process.env.PORT) || 3000;
const MAX_BODY_BYTES = 256 * 1024;
const LOCAL_HTML_PATH = path.resolve(process.cwd(), "index.html");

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
      const html =
        !process.env.VERCEL && existsSync(LOCAL_HTML_PATH)
          ? await readFile(LOCAL_HTML_PATH, "utf8")
          : INDEX_HTML;
      console.log(`[API] ${label} -> 200`);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(html);
      return;
    }

    if (method === "GET" && pathname === "/api/rates") {
      const rates = await fetchLiveRates();
      sendJson(res, 200, rates, label);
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

    const saleId = parseId(pathname, "/api/sales/");
    if (method === "DELETE" && saleId !== null) {
      if (!requireDatabase(res, label)) return;
      const deleted = await deleteSaleById(saleId);
      if (!deleted) {
        sendJson(res, 404, { error: "Satış kaydı bulunamadı." }, label);
        return;
      }
      sendJson(res, 200, { ok: true }, label);
      return;
    }
    if (method === "POST" && saleId !== null) {
      if (!requireDatabase(res, label)) return;
      const result = await recordSale(saleId, await readJsonBody<SaleAction>(req));
      if (!result) return sendJson(res, 409, { error: "Tutarı ve tarihi kontrol edin. Kayıt değiştiyse sayfayı yenileyin." }, label);
      return sendJson(res, 200, result, label);
    }

    if (method === "POST" && pathname === "/api/assets") {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<Omit<AssetItem, "id">>(req);
      if (!body.name || !String(body.name).trim()) {
        sendJson(res, 400, { error: "Varlık adı zorunludur." }, label);
        return;
      }
      const asset = await createAsset(body);
      sendJson(res, 201, { asset }, label);
      return;
    }

    if (method === "POST" && pathname === "/api/assets/bulk-prices") {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<{ updates?: Array<{ id: number; unitPrice: number }> }>(req);
      await bulkUpdateAssetPrices(Array.isArray(body.updates) ? body.updates : []);
      sendJson(res, 200, { ok: true }, label);
      return;
    }

    const expenseAssetMatch = pathname.match(/^\/api\/assets\/(\d+)\/expenses$/);
    if (method === "POST" && expenseAssetMatch) {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<{ date: string; cents: number; note?: string }>(req);
      const asset = await addGoodsExpense(Number(expenseAssetMatch[1]), {
        date: String(body.date || ""), cents: Number(body.cents), note: String(body.note || "").trim(),
      });
      if (!asset) {
        sendJson(res, 400, { error: "Masraf tutarını ve tarihini kontrol edin; yalnızca satılmamış araçlara masraf eklenebilir." }, label);
        return;
      }
      sendJson(res, 201, { asset }, label);
      return;
    }

    const assetId = parseId(pathname, "/api/assets/");
    if (assetId !== null && method === "PUT") {
      if (!requireDatabase(res, label)) return;
      const body = await readJsonBody<Omit<AssetItem, "id">>(req);
      if (!body.name || !String(body.name).trim()) {
        sendJson(res, 400, { error: "Varlık adı zorunludur." }, label);
        return;
      }
      const asset = await updateAssetById(assetId, body);
      if (!asset) {
        sendJson(res, 404, { error: "Varlık bulunamadı." }, label);
        return;
      }
      sendJson(res, 200, { asset }, label);
      return;
    }

    if (assetId !== null && method === "DELETE") {
      if (!requireDatabase(res, label)) return;
      const deleted = await deleteAssetById(assetId);
      if (!deleted) {
        sendJson(res, 404, { error: "Varlık bulunamadı." }, label);
        return;
      }
      sendJson(res, 200, { ok: true }, label);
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

if (!process.env.VERCEL) {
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
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  await handleRequest(req, res);
}
