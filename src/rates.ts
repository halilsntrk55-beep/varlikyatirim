export interface LiveRatesResult {
  ok: true;
  updatedAt: string;
  usdTry: number;
  eurTry: number;
  gramAltinTry: number;
  ceyrekAltinTry: number;
  yarimAltinTry: number;
  tamAltinTry: number;
  cryptoUsd: Record<string, number>;
}

const GRAM_PER_TROY_OUNCE = 31.1034768;

async function fetchJsonWithTimeout<T>(url: string, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface CoinbaseRatesResponse {
  data?: {
    currency?: string;
    rates?: Record<string, string>;
  };
}

interface OpenErResponse {
  rates?: Record<string, number>;
}

type CoinGeckoSimpleResponse = Record<string, { usd?: number }>;

/**
 * Fetches live USD/TRY, EUR/TRY, Gold (TRY/gram), and Crypto (USD) rates without API keys.
 */
export async function fetchLiveRates(): Promise<LiveRatesResult> {
  const [coinbaseData, openErData, cgData] = await Promise.all([
    fetchJsonWithTimeout<CoinbaseRatesResponse>(
      "https://api.coinbase.com/v2/exchange-rates?currency=USD",
      4500
    ).catch(() => null),
    fetchJsonWithTimeout<OpenErResponse>(
      "https://open.er-api.com/v6/latest/USD",
      4500
    ).catch(() => null),
    fetchJsonWithTimeout<CoinGeckoSimpleResponse>(
      "https://api.coingecko.com/api/v3/simple/price?ids=pax-gold,binancecoin,solana,bitcoin,ethereum,avalanche-2,ripple,tether&vs_currencies=usd",
      4500
    ).catch(() => null),
  ]);

  const cbRates = coinbaseData?.data?.rates ?? {};
  const erRates = openErData?.rates ?? {};

  const usdTryRaw = Number(cbRates.TRY) || Number(erRates.TRY) || 0;
  const eurPerUsd = Number(cbRates.EUR) || Number(erRates.EUR) || 0;

  if (!usdTryRaw || !eurPerUsd) {
    throw new Error("Canlı döviz kurları alınamadı. Lütfen birkaç saniye sonra tekrar deneyin.");
  }

  const usdTry = Number(usdTryRaw.toFixed(4));
  const eurTry = Number((usdTryRaw / eurPerUsd).toFixed(4));

  const cryptoUsd: Record<string, number> = {
    USDT: 1,
    USDC: 1,
  };

  for (const [sym, rawVal] of Object.entries(cbRates)) {
    const val = Number(rawVal);
    if (val > 0 && Number.isFinite(val)) {
      const upper = sym.toUpperCase();
      if (upper !== "TRY" && upper !== "EUR" && upper !== "USD") {
        cryptoUsd[upper] = Number((1 / val).toFixed(6));
      }
    }
  }

  if (cgData) {
    const cgMap: Array<[string, string]> = [
      ["bitcoin", "BTC"],
      ["ethereum", "ETH"],
      ["solana", "SOL"],
      ["binancecoin", "BNB"],
      ["avalanche-2", "AVAX"],
      ["ripple", "XRP"],
      ["pax-gold", "PAXG"],
      ["tether", "USDT"],
    ];
    for (const [id, sym] of cgMap) {
      const price = Number(cgData[id]?.usd);
      if (price > 0 && Number.isFinite(price)) {
        cryptoUsd[sym] = price;
      }
    }
  }

  const goldOunceUsd =
    Number(cgData?.["pax-gold"]?.usd) ||
    (Number(cbRates.PAXG) > 0 ? 1 / Number(cbRates.PAXG) : 0);

  const gramAltinTry =
    goldOunceUsd > 0 ? Number(((goldOunceUsd / GRAM_PER_TROY_OUNCE) * usdTry).toFixed(2)) : 0;

  return {
    ok: true,
    updatedAt: new Date().toISOString(),
    usdTry,
    eurTry,
    gramAltinTry,
    ceyrekAltinTry: gramAltinTry > 0 ? Math.round(gramAltinTry * 1.63) : 0,
    yarimAltinTry: gramAltinTry > 0 ? Math.round(gramAltinTry * 3.26) : 0,
    tamAltinTry: gramAltinTry > 0 ? Math.round(gramAltinTry * 6.52) : 0,
    cryptoUsd,
  };
}
