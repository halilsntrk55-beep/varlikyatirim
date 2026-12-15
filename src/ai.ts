import dotenv from "dotenv";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import type { MonthlyRecord, PortfolioSettings, PortfolioTier } from "./db.js";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

export type AnalysisMode = "general" | "tiers" | "staking" | "records";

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

export interface AnalyzeRequest {
  mode: AnalysisMode;
  customQuestion?: string;
  settings: PortfolioSettings;
  computed?: Partial<ComputedPortfolio>;
  tiers: PortfolioTier[];
  records: MonthlyRecord[];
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

const MODE_LABELS: Record<AnalysisMode, string> = {
  general: "Genel Portföy & Risk",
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
  return {
    breakevenUsd,
    earnedSol,
    totalSol,
    currentProfitUsd,
    currentProfitPct,
    targetProfitUsd,
    targetProfitPct,
    cards: [
      { label: "Başabaş Fiyatı", value: `$${breakevenUsd.toFixed(2)}` },
      { label: "Stake Sonrası SOL", value: `${totalSol.toFixed(4)} SOL (+${earnedSol.toFixed(4)})` },
      {
        label: `Hedef Net Kâr ($${targetPriceUsd})`,
        value: `${signT}$${targetProfitUsd.toFixed(2)} (${signT}%${targetProfitPct.toFixed(1)})`,
      },
    ],
  };
}

function buildPrompt(payload: AnalyzeRequest, metrics: DeterministicMetrics): string {
  const mode: AnalysisMode = payload.mode in MODE_LABELS ? payload.mode : "general";
  const s = payload.settings;
  const tiers = (Array.isArray(payload.tiers) ? payload.tiers : [])
    .slice(0, 8)
    .map((t) => `${t.type} ${t.solAmount}@$${t.priceUsd}`)
    .join(", ");
  const records = (Array.isArray(payload.records) ? payload.records : [])
    .slice(0, 6)
    .map((r) => `${r.month}:$${r.portfolioUsd}(${r.diffPct}%)`)
    .join(", ");
  const q = (payload.customQuestion || "").trim();

  return [
    "Midas Kripto SOL portföy analistisin. Çok kısa, net ve doğrudan Türkçe yaz. Uzun paragraf YAZMA.",
    `Odak: ${MODE_LABELS[mode]}`,
    `Pozisyon: ${s.initialSol} SOL, Giriş $${s.entryPriceUsd}, Güncel $${s.currentPriceUsd}, Hedef $${s.targetPriceUsd}, Başabaş $${metrics.breakevenUsd.toFixed(2)}, Güncel Kâr $${metrics.currentProfitUsd.toFixed(2)} (%${metrics.currentProfitPct.toFixed(1)}), Komisyon %${s.commissionRate}, Stake %${s.stakeRate}/${s.stakingDays}g (+${metrics.earnedSol.toFixed(4)} SOL).`,
    `Kademeler: ${tiers || "Yok"}`,
    `Kayıtlar: ${records || "Yok"}`,
    q ? `Soru: ${q}` : "Soru: Yok",
    'Sadece geçerli JSON döndür: {"summary":"1-2 kısa cümle (maks 25 kelime)","riskLevel":"DÜŞÜK|ORTA|YÜKSEK","riskReason":"tek kısa cümle (maks 12 kelime)","strengths":["kısa madde 1","kısa madde 2"],"warnings":["kısa madde 1","kısa madde 2"],"recommendations":["kısa net aksiyon 1","kısa net aksiyon 2"],"customAnswer":"soru varsa 1-2 kısa cümle, yoksa boş string"}',
  ].join("\n");
}

function stripJsonFences(text: string): string {
  return text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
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
  model: string,
  prompt: string,
  thinkingLevel: ThinkingLevel,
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
    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        responseMimeType: "application/json",
        maxOutputTokens: 400,
        temperature: 0.3,
        thinkingConfig: { thinkingLevel },
        abortSignal: controller.signal,
      },
    });
    const text = response.text?.trim();
    if (!text) {
      throw new Error("Gemini API boş yanıt döndürdü.");
    }
    const parsed = JSON.parse(stripJsonFences(text)) as Partial<PortfolioAiAnalysis>;
    return {
      analysis: normalizeAnalysis(parsed, deterministicCards),
      modelUsed: model,
    };
  } finally {
    clearTimeout(timer);
    externalSignal.removeEventListener("abort", onExternalAbort);
  }
}

/**
 * Generates a fast (<8s hard cap), concise Turkish portfolio analysis using hedged Gemini calls.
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

  const primaryModel = process.env.GEMINI_MODEL?.trim() || "gemini-3.5-flash-lite";
  const backupModel =
    primaryModel === "gemini-flash-latest" ? "gemini-3.5-flash" : "gemini-flash-latest";

  const winnerController = new AbortController();
  const hardTimeout = setTimeout(() => winnerController.abort(), 7800);

  let backupStarted = false;
  let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveBackupTrigger!: () => void;
  const backupTrigger = new Promise<void>((resolve) => {
    resolveBackupTrigger = resolve;
  });

  const triggerBackup = () => {
    if (!backupStarted && !winnerController.signal.aborted) {
      backupStarted = true;
      if (hedgeTimer) clearTimeout(hedgeTimer);
      resolveBackupTrigger();
    }
  };

  hedgeTimer = setTimeout(triggerBackup, 2400);

  const primaryPromise = callSingleModel(
    ai,
    primaryModel,
    prompt,
    ThinkingLevel.MINIMAL,
    5500,
    winnerController.signal,
    precomputed.cards
  ).catch((err) => {
    triggerBackup();
    throw err;
  });

  const backupPromise = backupTrigger.then(() => {
    if (winnerController.signal.aborted) {
      throw new Error("Aborted");
    }
    return callSingleModel(
      ai,
      backupModel,
      prompt,
      ThinkingLevel.LOW,
      5000,
      winnerController.signal,
      precomputed.cards
    );
  });

  try {
    const result = await Promise.any([primaryPromise, backupPromise]);
    winnerController.abort();
    return result;
  } catch (aggErr) {
    winnerController.abort();
    const msg =
      aggErr instanceof AggregateError
        ? aggErr.errors.map((e) => (e instanceof Error ? e.message : String(e))).join(" | ")
        : String(aggErr);
    if (/503|UNAVAILABLE|high demand|overloaded|429|AbortError|aborted/i.test(msg)) {
      throw new Error("Gemini sunucusu şu an yoğun, lütfen birkaç saniye sonra tekrar deneyin.");
    }
    throw new Error(msg || "Gemini analizi başarısız oldu.");
  } finally {
    if (hedgeTimer) clearTimeout(hedgeTimer);
    clearTimeout(hardTimeout);
  }
}
