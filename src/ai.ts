import dotenv from "dotenv";
import { GoogleGenAI, Type } from "@google/genai";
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
  general: "Genel Portföy, Başabaş Noktası ve Risk Değerlendirmesi",
  tiers: "Kademeli Alım-Satım (DCA / Take-Profit) Strateji Analizi",
  staking: "Staking Getirisi, Süre ve Hedef Fiyat Çarpanı Analizi",
  records: "Aylık Performans Kayıtları ve Trend Değerlendirmesi",
};

const ANALYSIS_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    riskLevel: { type: Type.STRING, enum: ["DÜŞÜK", "ORTA", "YÜKSEK"] },
    riskReason: { type: Type.STRING },
    metrics: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          label: { type: Type.STRING },
          value: { type: Type.STRING },
        },
        required: ["label", "value"],
      },
    },
    strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
    warnings: { type: Type.ARRAY, items: { type: Type.STRING } },
    recommendations: { type: Type.ARRAY, items: { type: Type.STRING } },
    customAnswer: { type: Type.STRING },
  },
  required: [
    "summary",
    "riskLevel",
    "riskReason",
    "metrics",
    "strengths",
    "warnings",
    "recommendations",
    "customAnswer",
  ],
};

export function isAiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0);
}

function buildPrompt(payload: AnalyzeRequest): string {
  const mode: AnalysisMode =
    payload.mode in MODE_LABELS ? payload.mode : "general";
  const s = payload.settings;
  const c = payload.computed ?? {};
  const tiers = Array.isArray(payload.tiers) ? payload.tiers : [];
  const records = Array.isArray(payload.records) ? payload.records : [];
  const customQuestion = (payload.customQuestion || "").trim();

  return [
    "Sen Türkiye'de Midas Kripto üzerinde Solana (SOL) portföyü ve staking takip eden bir yatırımcıya yardımcı olan deneyimli bir kripto portföy analistisin.",
    "Tüm yanıtı doğal, net ve anlaşılır Türkçe ile üret. Kesinlikle yatırım tavsiyesiymiş gibi kesin al/sat emri verme; senaryo bazlı ve matematiksel yorumlar sun.",
    "",
    `ANALİZ ODAĞI: ${MODE_LABELS[mode]}`,
    "",
    "MEVCUT PORTFÖY PARAMETRELERİ:",
    JSON.stringify(
      {
        baslangicSolAdedi: s.initialSol,
        girisMaliyetiUsd: s.entryPriceUsd,
        guncelSolFiyatiUsd: s.currentPriceUsd,
        beklenenHedefFiyatUsd: s.targetPriceUsd,
        usdTryKuru: s.usdTryRate,
        midasKomisyonYuzde: s.commissionRate,
        yillikStakeOraniYuzde: s.stakeRate,
        stakeSuresiGun: s.stakingDays,
        hesaplananDegerler: c,
      },
      null,
      2
    ),
    "",
    "KADEMELİ AL-SAT PLANI:",
    JSON.stringify(tiers, null, 2),
    "",
    "AY SONU PERFORMANS KAYITLARI:",
    JSON.stringify(records, null, 2),
    "",
    customQuestion
      ? `KULLANICININ ÖZEL SORUSU: "${customQuestion}"`
      : "KULLANICININ ÖZEL SORUSU: Yok (customAnswer alanını boş string \"\" bırak).",
    "",
    "TALİMATLAR:",
    "- Komisyon ve staking ödülü dahil gerçek başabaş (breakeven) fiyatını ve hedeflenen senaryodaki net kârı doğru hesapla.",
    "- Kademeli SATIŞ/ALIM planında toplam satılacak SOL adedinin mevcut/stake sonrası bakiyeye oranını, ağırlıklı ortalama satış fiyatını ve nakit/SOL dengesini yorumla.",
    "- metrics alanında 3 veya 4 kısa, sayısal özet metrik döndür (ör. Başabaş Fiyatı, Hedef Net Kâr, Kademe Satış Oranı, Stake Katkısı).",
    "- strengths, warnings ve recommendations alanlarının her birinde 2-4 net ve uygulanabilir madde ver.",
    "- Sadece şemaya uygun JSON döndür.",
  ].join("\n");
}

function normalizeAnalysis(raw: Partial<PortfolioAiAnalysis>): PortfolioAiAnalysis {
  const risk =
    raw.riskLevel === "DÜŞÜK" || raw.riskLevel === "ORTA" || raw.riskLevel === "YÜKSEK"
      ? raw.riskLevel
      : "ORTA";
  return {
    summary: typeof raw.summary === "string" ? raw.summary : "Analiz özeti oluşturuldu.",
    riskLevel: risk,
    riskReason: typeof raw.riskReason === "string" ? raw.riskReason : "",
    metrics: Array.isArray(raw.metrics)
      ? raw.metrics
          .filter((m) => m && typeof m.label === "string" && typeof m.value === "string")
          .slice(0, 6)
      : [],
    strengths: Array.isArray(raw.strengths) ? raw.strengths.map(String) : [],
    warnings: Array.isArray(raw.warnings) ? raw.warnings.map(String) : [],
    recommendations: Array.isArray(raw.recommendations) ? raw.recommendations.map(String) : [],
    customAnswer: typeof raw.customAnswer === "string" ? raw.customAnswer : "",
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableOrFallbackError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|not found|unsupported|503|UNAVAILABLE|high demand|overloaded|429|RESOURCE_EXHAUSTED/i.test(
    msg
  );
}

function isTransientHighDemandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /503|UNAVAILABLE|high demand|overloaded|429|RESOURCE_EXHAUSTED/i.test(msg);
}

/**
 * Generates a structured Turkish portfolio analysis using Google Gemini via GEMINI_API_KEY.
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
  const prompt = buildPrompt(payload);
  const models = Array.from(
    new Set(
      [
        process.env.GEMINI_MODEL?.trim(),
        "gemini-3.5-flash-lite",
        "gemini-flash-latest",
        "gemini-3.5-flash",
        "gemini-flash-lite-latest",
      ].filter((m): m is string => Boolean(m))
    )
  );

  const attempts = [...models, models[0]];
  let lastError: unknown;

  for (let i = 0; i < attempts.length; i++) {
    const model = attempts[i];
    const isFinalExtraRetry = i === attempts.length - 1;
    if (isFinalExtraRetry && (!lastError || !isTransientHighDemandError(lastError))) {
      break;
    }

    try {
      if (isFinalExtraRetry) {
        await sleep(1500);
      }
      const response = await ai.models.generateContent({
        model,
        contents: prompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: ANALYSIS_SCHEMA,
        },
      });
      const text = response.text?.trim();
      if (!text) {
        throw new Error("Gemini API boş yanıt döndürdü.");
      }
      const parsed = JSON.parse(text) as Partial<PortfolioAiAnalysis>;
      return {
        analysis: normalizeAnalysis(parsed),
        modelUsed: model,
      };
    } catch (err) {
      lastError = err;
      if (i < attempts.length - 1 && isRetryableOrFallbackError(err)) {
        if (isTransientHighDemandError(err)) {
          await sleep(1000);
        }
        continue;
      }
      if (isTransientHighDemandError(err)) {
        throw new Error(
          "Gemini AI sunucularında anlık yoğunluk var (503). Lütfen birkaç saniye sonra tekrar deneyin."
        );
      }
      throw err;
    }
  }

  if (lastError && isTransientHighDemandError(lastError)) {
    throw new Error(
      "Gemini AI sunucularında anlık yoğunluk var (503). Lütfen birkaç saniye sonra tekrar deneyin."
    );
  }
  throw lastError instanceof Error ? lastError : new Error("Gemini API çağrısı başarısız oldu.");
}
