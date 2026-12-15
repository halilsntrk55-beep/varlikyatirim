import dotenv from "dotenv";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import type { AssetItem, MonthlyRecord, PortfolioSettings, PortfolioTier } from "./db.js";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

export type AnalysisMode = "general" | "banks" | "crypto" | "tiers" | "staking" | "records";

export interface ComputedPortfolio {
  initialTotalUsd: number;
  initialTotalTry: number;
  earnedSol: number;
  totalSolAfterStake: number;
  currentNetUsd: number;
  currentNetTry: number;
  currentProfitUsd: number;
  currentProfitTry: number;
  currentProfitPct: number;
  targetNetUsd: number;
  targetNetTry: number;
  targetProfitUsd: number;
  targetProfitPct: number;
}

export interface PortfolioTotals {
  totalTry: number;
  totalUsd: number;
  bankTry: number;
  cryptoTry: number;
  goldOtherTry: number;
}

export interface AnalyzeRequest {
  mode: AnalysisMode;
  customQuestion?: string;
  settings: PortfolioSettings;
  computed?: Partial<ComputedPortfolio>;
  tiers: PortfolioTier[];
  records: MonthlyRecord[];
  assets?: AssetItem[];
  totals?: PortfolioTotals;
}

export interface PortfolioAiAnalysis {
  summary: string;
  riskLevel: "DÜŞÜK" | "ORTA" | "YÜKSEK";
  riskReason: string;
  metrics: Array<{ label: string; value: string }>;
  strengths: string[];
  warnings: string[];
  recommendations: string[];
  customAnswer: string;
}

interface ModelCandidate {
  model: string;
  useJsonMime: boolean;
  thinkingLevel?: ThinkingLevel;
}

const MODE_LABELS: Record<AnalysisMode, string> = {
  general: "Genel Varlık Dağılımı & Risk",
  banks: "Bankalar & Nakit Akışı",
  crypto: "Kripto Portföyü & SOL Staking",
  tiers: "Kademeli Al-Sat Stratejisi",
  staking: "Staking & Hedef Çarpanı",
  records: "Aylık Performans Trendi",
};

interface DeterministicMetrics {
  breakevenUsd: number;
  earnedSol: number;
  totalSol: number;
  currentProfitUsd: number;
  currentProfitPct: number;
  targetProfitUsd: number;
  targetProfitPct: number;
  cards: Array<{ label: string; value: string }>;
}

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

function fmtTryShort(val: number): string {
  return `${Math.round(val).toLocaleString("tr-TR")} TL`;
}

function computeDeterministicMetrics(payload: AnalyzeRequest): DeterministicMetrics {
  const s = payload.settings;
  const initialSol = Number(s.initialSol) || 0;
  const entryPriceUsd = Number(s.entryPriceUsd) || 0;
  const currentPriceUsd = Number(s.currentPriceUsd) || 0;
  const targetPriceUsd = Number(s.targetPriceUsd) || 0;
  const commissionRate = Number(s.commissionRate) || 0;
  const stakeRate = Number(s.stakeRate) || 0;
  const stakingDays = Number(s.stakingDays) || 0;

  const feeMult = 1 - commissionRate / 100;
  const initialUsd = initialSol * entryPriceUsd;
  const earnedSol = initialSol * (stakeRate / 100) * (stakingDays / 365);
  const totalSol = initialSol + earnedSol;
  const breakevenUsd =
    totalSol > 0 && feeMult > 0 ? initialUsd / (totalSol * feeMult) : entryPriceUsd;

  const currentNetUsd = totalSol * currentPriceUsd * feeMult;
  const currentProfitUsd = currentNetUsd - initialUsd;
  const currentProfitPct = initialUsd > 0 ? (currentProfitUsd / initialUsd) * 100 : 0;

  const targetNetUsd = totalSol * targetPriceUsd * feeMult;
  const targetProfitUsd = targetNetUsd - initialUsd;
  const targetProfitPct = initialUsd > 0 ? (targetProfitUsd / initialUsd) * 100 : 0;

  const signT = targetProfitUsd >= 0 ? "+" : "";
  const totals = payload.totals;

  const cards: Array<{ label: string; value: string }> = totals && totals.totalTry > 0
    ? [
        {
          label: "Toplam Net Varlık",
          value: `${fmtTryShort(totals.totalTry)} ($${Math.round(totals.totalUsd).toLocaleString("tr-TR")})`,
        },
        {
          label: "Dağılım (Banka / Kripto / Altın)",
          value: `%${Math.round((totals.bankTry / totals.totalTry) * 100)} / %${Math.round(
            (totals.cryptoTry / totals.totalTry) * 100
          )} / %${Math.round((totals.goldOtherTry / totals.totalTry) * 100)}`,
        },
        {
          label: `SOL Başabaş / Hedef ($${targetPriceUsd})`,
          value: `$${breakevenUsd.toFixed(2)} · ${signT}$${targetProfitUsd.toFixed(0)}`,
        },
      ]
    : [
        { label: "Başabaş Fiyatı", value: `$${breakevenUsd.toFixed(2)}` },
        { label: "Stake Sonrası SOL", value: `${totalSol.toFixed(4)} SOL (+${earnedSol.toFixed(4)})` },
        {
          label: `Hedef Net Kâr ($${targetPriceUsd})`,
          value: `${signT}$${targetProfitUsd.toFixed(2)} (${signT}%${targetProfitPct.toFixed(1)})`,
        },
      ];

  return {
    breakevenUsd,
    earnedSol,
    totalSol,
    currentProfitUsd,
    currentProfitPct,
    targetProfitUsd,
    targetProfitPct,
    cards,
  };
}

function buildPrompt(payload: AnalyzeRequest, metrics: DeterministicMetrics): string {
  const mode: AnalysisMode = payload.mode in MODE_LABELS ? payload.mode : "general";
  const s = payload.settings;
  const tiers = (Array.isArray(payload.tiers) ? payload.tiers : [])
    .slice(0, 8)
    .map((t) => `${t.type} ${t.solAmount}@$${t.priceUsd}`)
    .join(", ");
  const assets = (Array.isArray(payload.assets) ? payload.assets : [])
    .slice(0, 16)
    .map((a) => `${a.category}:${a.institution || "-"} ${a.name}(${a.quantity} ${a.symbol}@${a.unitPrice}${a.currency})`)
    .join("; ");
  const records = (Array.isArray(payload.records) ? payload.records : [])
    .slice(0, 6)
    .map((r) => `${r.month}:$${r.portfolioUsd}(${r.diffPct}%)`)
    .join(", ");
  const totalsText = payload.totals
    ? `ToplamVarlık=${Math.round(payload.totals.totalTry)}TL ($${Math.round(payload.totals.totalUsd)}), Banka=${Math.round(
        payload.totals.bankTry
      )}TL, Kripto=${Math.round(payload.totals.cryptoTry)}TL, AltınDiğer=${Math.round(
        payload.totals.goldOtherTry
      )}TL.`
    : "";
  const q = (payload.customQuestion || "").trim();

  return [
    "Kişisel varlık ve kripto portföy analistisin. Çok kısa, net ve doğrudan Türkçe yaz. Uzun paragraf YAZMA.",
    `Odak: ${MODE_LABELS[mode]}`,
    totalsText,
    `VarlıkKalemleri: ${assets || "Yok"}`,
    `MidasSOL: ${s.initialSol} SOL, Giriş $${s.entryPriceUsd}, Güncel $${s.currentPriceUsd}, Hedef $${s.targetPriceUsd}, Başabaş $${metrics.breakevenUsd.toFixed(2)}, Kâr $${metrics.currentProfitUsd.toFixed(2)} (%${metrics.currentProfitPct.toFixed(1)}), Stake %${s.stakeRate}/${s.stakingDays}g (+${metrics.earnedSol.toFixed(4)} SOL).`,
    `Kademeler: ${tiers || "Yok"}`,
    `Kayıtlar: ${records || "Yok"}`,
    q ? `Soru: ${q}` : "Soru: Yok",
    'Sadece geçerli JSON döndür: {"summary":"1-2 kısa cümle (maks 25 kelime)","riskLevel":"DÜŞÜK|ORTA|YÜKSEK","riskReason":"tek kısa cümle (maks 12 kelime)","strengths":["kısa madde 1","kısa madde 2"],"warnings":["kısa madde 1","kısa madde 2"],"recommendations":["kısa net aksiyon 1","kısa net aksiyon 2"],"customAnswer":"soru varsa 1-2 kısa cümle, yoksa boş string"}',
  ]
    .filter(Boolean)
    .join("\n");
}

function extractJsonObject(text: string): Partial<PortfolioAiAnalysis> {
  const cleaned = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned) as Partial<PortfolioAiAnalysis>;
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1)) as Partial<PortfolioAiAnalysis>;
    }
    throw new Error("Model geçerli JSON üretemedi.");
  }
}

function normalizeAnalysis(
  raw: Partial<PortfolioAiAnalysis>,
  deterministicCards: Array<{ label: string; value: string }>
): PortfolioAiAnalysis {
  const risk =
    raw.riskLevel === "DÜŞÜK" || raw.riskLevel === "ORTA" || raw.riskLevel === "YÜKSEK"
      ? raw.riskLevel
      : "ORTA";
  return {
    summary: typeof raw.summary === "string" ? raw.summary : "Kısa portföy analizi hazır.",
    riskLevel: risk,
    riskReason: typeof raw.riskReason === "string" ? raw.riskReason : "",
    metrics: deterministicCards,
    strengths: Array.isArray(raw.strengths) ? raw.strengths.map(String).slice(0, 2) : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String).slice(0, 2) : [],
    recommendations: Array.isArray(raw.recommendations)
      ? raw.recommendations.map(String).slice(0, 2)
      : [],
    customAnswer: typeof raw.customAnswer === "string" ? raw.customAnswer : "",
  };
}

async function callSingleModel(
  ai: GoogleGenAI,
  candidate: ModelCandidate,
  prompt: string,
  timeoutMs: number,
  externalSignal: AbortSignal,
  deterministicCards: Array<{ label: string; value: string }>
): Promise<{ analysis: PortfolioAiAnalysis; modelUsed: string }> {
  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  if (externalSignal.aborted) {
    controller.abort();
  } else {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const config: Record<string, unknown> = {
      maxOutputTokens: 1500,
      temperature: 0.3,
      abortSignal: controller.signal,
    };
    if (candidate.useJsonMime) {
      config.responseMimeType = "application/json";
    }
    if (candidate.thinkingLevel) {
      config.thinkingConfig = { thinkingLevel: candidate.thinkingLevel };
    }

    const response = await ai.models.generateContent({
      model: candidate.model,
      contents: prompt,
      config,
    });
    const text = response.text?.trim();
    if (!text) {
      throw new Error("Gemini API boş yanıt döndürdü.");
    }
    const parsed = extractJsonObject(text);
    return {
      analysis: normalizeAnalysis(parsed, deterministicCards),
      modelUsed: candidate.model,
    };
  } finally {
    clearTimeout(timer);
    externalSignal.removeEventListener("abort", onExternalAbort);
  }
}

function buildCandidates(): ModelCandidate[] {
  const base: ModelCandidate[] = [
    { model: "gemini-3.6-flash", useJsonMime: true, thinkingLevel: ThinkingLevel.MINIMAL },
    { model: "gemini-3.8-flash", useJsonMime: true, thinkingLevel: ThinkingLevel.LOW },
    { model: "gemini-flash-latest", useJsonMime: true, thinkingLevel: ThinkingLevel.LOW },
    { model: "gemini-3.5-flash-lite", useJsonMime: true },
    { model: "gemma-3-27b-it", useJsonMime: false },
  ];

  const envModel = process.env.GEMINI_MODEL?.trim();
  if (envModel) {
    base.unshift({ model: envModel, useJsonMime: true });
  }

  const seen = new Set<string>();
  return base.filter((c) => {
    if (seen.has(c.model)) return false;
    seen.add(c.model);
    return true;
  });
}

function isTransientOrNotFound(msg: string): boolean {
  return /404|not found|unsupported|503|UNAVAILABLE|high demand|overloaded|429|RESOURCE_EXHAUSTED|AbortError|aborted/i.test(
    msg
  );
}

/**
 * Generates a fast (<8.2s hard cap), concise Turkish portfolio analysis across hedged Gemini/Gemma pools.
 */
export async function analyzePortfolioWithGemini(
  payload: AnalyzeRequest
): Promise<{ analysis: PortfolioAiAnalysis; modelUsed: string }> {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY tanımlı değil. Vercel Environment Variables veya .env.local dosyasına ekleyin."
    );
  }

  const ai = new GoogleGenAI({ apiKey });
  const precomputed = computeDeterministicMetrics(payload);
  const prompt = buildPrompt(payload, precomputed);
  const candidates = buildCandidates();

  const winnerController = new AbortController();
  const hardTimeout = setTimeout(() => winnerController.abort(), 8200);

  let nextIdx = 0;
  let staggerTimer: ReturnType<typeof setTimeout> | null = null;
  let launchedCount = 0;

  return await new Promise((resolve, reject) => {
    let settled = false;
    const completedErrors: unknown[] = [];

    const clearStagger = () => {
      if (staggerTimer) {
        clearTimeout(staggerTimer);
        staggerTimer = null;
      }
    };

    const finishWithSuccess = (res: { analysis: PortfolioAiAnalysis; modelUsed: string }) => {
      if (settled) return;
      settled = true;
      clearStagger();
      clearTimeout(hardTimeout);
      winnerController.abort();
      resolve(res);
    };

    const finishWithFailure = () => {
      if (settled) return;
      settled = true;
      clearStagger();
      clearTimeout(hardTimeout);
      winnerController.abort();

      const messages = completedErrors.map((e) => (e instanceof Error ? e.message : String(e)));
      const nonTransient = messages.find((m) => m && !isTransientOrNotFound(m));
      if (nonTransient) {
        reject(new Error(nonTransient));
        return;
      }
      if (messages.some((m) => /503|UNAVAILABLE|high demand|overloaded|429|AbortError|aborted/i.test(m))) {
        reject(new Error("Gemini sunucusu şu an yoğun, lütfen birkaç saniye sonra tekrar deneyin."));
        return;
      }
      reject(new Error(messages[0] || "Gemini analizi başarısız oldu."));
    };

    const launchCandidate = (candidate: ModelCandidate) => {
      if (settled || winnerController.signal.aborted) return;
      launchedCount++;
      void callSingleModel(
        ai,
        candidate,
        prompt,
        5500,
        winnerController.signal,
        precomputed.cards
      )
        .then(finishWithSuccess)
        .catch((err) => {
          completedErrors.push(err);
          if (settled) return;
          if (nextIdx < candidates.length) {
            launchNextBatch();
          } else if (completedErrors.length >= launchedCount) {
            finishWithFailure();
          }
        });
    };

    const launchNextBatch = () => {
      clearStagger();
      if (settled || winnerController.signal.aborted || nextIdx >= candidates.length) return;

      if (nextIdx > 2) {
        while (nextIdx < candidates.length) {
          launchCandidate(candidates[nextIdx++]);
        }
        return;
      }

      launchCandidate(candidates[nextIdx++]);
      if (nextIdx < candidates.length) {
        staggerTimer = setTimeout(() => {
          launchNextBatch();
        }, 1400);
      }
    };

    winnerController.signal.addEventListener(
      "abort",
      () => {
        if (!settled) {
          completedErrors.push(new Error("Aborted at hard cap"));
          finishWithFailure();
        }
      },
      { once: true }
    );

    launchNextBatch();
  });
}
