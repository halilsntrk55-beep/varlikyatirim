import dotenv from "dotenv";
import { neon } from "@neondatabase/serverless";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

export interface PortfolioSettings {
  initialSol: number;
  entryPriceUsd: number;
  currentPriceUsd: number;
  targetPriceUsd: number;
  usdTryRate: number;
  commissionRate: number;
  stakeRate: number;
  stakingDays: number;
}

export interface PortfolioTier {
  id: number;
  type: "SATIŞ" | "ALIM";
  solAmount: number;
  priceUsd: number;
}

export interface MonthlyRecord {
  id: number;
  month: string;
  dateSaved: string;
  currentPriceUsd: number;
  totalSol: number;
  initialUsd: number;
  portfolioUsd: number;
  portfolioTry: number;
  diffUsd: number;
  diffTry: number;
  diffPct: number;
}

export interface PortfolioState {
  settings: PortfolioSettings;
  tiers: PortfolioTier[];
  records: MonthlyRecord[];
}

export interface HealthResult {
  ok: true;
  database: string;
  now: string;
}

type Row = Record<string, unknown>;

let cachedSql: ReturnType<typeof neon> | null = null;
let schemaPromise: Promise<void> | null = null;

export function isDatabaseConfigured(): boolean {
  return Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim().length > 0);
}

export async function ensureSchema(): Promise<void> {
  if (!schemaPromise) {
    schemaPromise = initSchema().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  await schemaPromise;
}

function getSql() {
  if (!cachedSql) {
    const databaseUrl = process.env.DATABASE_URL?.trim();
    if (!databaseUrl) {
      throw new Error("DATABASE_URL tanımlı değil.");
    }
    cachedSql = neon(databaseUrl);
  }
  return cachedSql;
}

function mapSettings(row: Row): PortfolioSettings {
  return {
    initialSol: Number(row.initial_sol),
    entryPriceUsd: Number(row.entry_price_usd),
    currentPriceUsd: Number(row.current_price_usd),
    targetPriceUsd: Number(row.target_price_usd),
    usdTryRate: Number(row.usd_try_rate),
    commissionRate: Number(row.commission_rate),
    stakeRate: Number(row.stake_rate),
    stakingDays: Number(row.staking_days),
  };
}

function mapTier(row: Row): PortfolioTier {
  return {
    id: Number(row.id),
    type: row.type === "ALIM" ? "ALIM" : "SATIŞ",
    solAmount: Number(row.sol_amount),
    priceUsd: Number(row.price_usd),
  };
}

function mapRecord(row: Row): MonthlyRecord {
  return {
    id: Number(row.id),
    month: String(row.month),
    dateSaved: String(row.date_saved),
    currentPriceUsd: Number(row.current_price_usd),
    totalSol: Number(row.total_sol),
    initialUsd: Number(row.initial_usd),
    portfolioUsd: Number(row.portfolio_usd),
    portfolioTry: Number(row.portfolio_try),
    diffUsd: Number(row.diff_usd),
    diffTry: Number(row.diff_try),
    diffPct: Number(row.diff_pct),
  };
}

/**
 * Creates Neon Postgres tables if missing and seeds initial portfolio defaults once.
 * Each SQL statement runs separately for @neondatabase/serverless HTTP compatibility.
 */
export async function initSchema(): Promise<void> {
  const sql = getSql();

  await sql`
    CREATE TABLE IF NOT EXISTS portfolio_settings (
      id INTEGER PRIMARY KEY DEFAULT 1,
      initial_sol DOUBLE PRECISION NOT NULL,
      entry_price_usd DOUBLE PRECISION NOT NULL,
      current_price_usd DOUBLE PRECISION NOT NULL,
      target_price_usd DOUBLE PRECISION NOT NULL,
      usd_try_rate DOUBLE PRECISION NOT NULL,
      commission_rate DOUBLE PRECISION NOT NULL,
      stake_rate DOUBLE PRECISION NOT NULL,
      staking_days INTEGER NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    INSERT INTO portfolio_settings (
      id, initial_sol, entry_price_usd, current_price_usd,
      target_price_usd, usd_try_rate, commission_rate, stake_rate, staking_days
    )
    VALUES (1, 20, 55.07, 55.07, 100, 51.27, 0.15, 5, 30)
    ON CONFLICT (id) DO NOTHING
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS portfolio_tiers (
      id SERIAL PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('SATIŞ', 'ALIM')),
      sol_amount DOUBLE PRECISION NOT NULL,
      price_usd DOUBLE PRECISION NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  const tierCountRows = (await sql`
    SELECT COUNT(*)::int AS count FROM portfolio_tiers
  `) as Row[];

  if (Number(tierCountRows[0]?.count ?? 0) === 0) {
    await sql`INSERT INTO portfolio_tiers (type, sol_amount, price_usd) VALUES ('SATIŞ', 5, 75)`;
    await sql`INSERT INTO portfolio_tiers (type, sol_amount, price_usd) VALUES ('SATIŞ', 5, 100)`;
    await sql`INSERT INTO portfolio_tiers (type, sol_amount, price_usd) VALUES ('ALIM', 4, 45)`;
  }

  await sql`
    CREATE TABLE IF NOT EXISTS monthly_records (
      id SERIAL PRIMARY KEY,
      month TEXT UNIQUE NOT NULL,
      date_saved TEXT NOT NULL,
      current_price_usd DOUBLE PRECISION NOT NULL,
      total_sol DOUBLE PRECISION NOT NULL,
      initial_usd DOUBLE PRECISION NOT NULL,
      portfolio_usd DOUBLE PRECISION NOT NULL,
      portfolio_try INTEGER NOT NULL,
      diff_usd DOUBLE PRECISION NOT NULL,
      diff_try INTEGER NOT NULL,
      diff_pct DOUBLE PRECISION NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
}

export async function checkHealth(): Promise<HealthResult> {
  const sql = getSql();
  const rows = (await sql`
    SELECT NOW()::text AS now, current_database() AS database
  `) as Row[];
  const row = rows[0] ?? {};
  return {
    ok: true,
    database: String(row.database ?? "neondb"),
    now: String(row.now ?? ""),
  };
}

export async function getFullState(): Promise<PortfolioState> {
  await ensureSchema();
  const sql = getSql();
  const [settingsRows, tierRows, recordRows] = (await Promise.all([
    sql`SELECT * FROM portfolio_settings WHERE id = 1`,
    sql`SELECT * FROM portfolio_tiers ORDER BY id ASC`,
    sql`SELECT * FROM monthly_records ORDER BY id DESC`,
  ])) as [Row[], Row[], Row[]];

  const settings = settingsRows[0]
    ? mapSettings(settingsRows[0])
    : {
        initialSol: 20,
        entryPriceUsd: 55.07,
        currentPriceUsd: 55.07,
        targetPriceUsd: 100,
        usdTryRate: 51.27,
        commissionRate: 0.15,
        stakeRate: 5,
        stakingDays: 30,
      };

  return {
    settings,
    tiers: tierRows.map(mapTier),
    records: recordRows.map(mapRecord),
  };
}

export async function updateSettings(input: PortfolioSettings): Promise<PortfolioSettings> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    INSERT INTO portfolio_settings (
      id, initial_sol, entry_price_usd, current_price_usd,
      target_price_usd, usd_try_rate, commission_rate, stake_rate, staking_days, updated_at
    )
    VALUES (
      1,
      ${Number(input.initialSol) || 0},
      ${Number(input.entryPriceUsd) || 0},
      ${Number(input.currentPriceUsd) || 0},
      ${Number(input.targetPriceUsd) || 0},
      ${Number(input.usdTryRate) || 0},
      ${Number(input.commissionRate) || 0},
      ${Number(input.stakeRate) || 5},
      ${Math.round(Number(input.stakingDays) || 30)},
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      initial_sol = EXCLUDED.initial_sol,
      entry_price_usd = EXCLUDED.entry_price_usd,
      current_price_usd = EXCLUDED.current_price_usd,
      target_price_usd = EXCLUDED.target_price_usd,
      usd_try_rate = EXCLUDED.usd_try_rate,
      commission_rate = EXCLUDED.commission_rate,
      stake_rate = EXCLUDED.stake_rate,
      staking_days = EXCLUDED.staking_days,
      updated_at = NOW()
    RETURNING *
  `) as Row[];
  return mapSettings(rows[0]);
}

export async function createTier(input: {
  type: "SATIŞ" | "ALIM";
  solAmount: number;
  priceUsd: number;
}): Promise<PortfolioTier> {
  await ensureSchema();
  const sql = getSql();
  const safeType = input.type === "ALIM" ? "ALIM" : "SATIŞ";
  const rows = (await sql`
    INSERT INTO portfolio_tiers (type, sol_amount, price_usd)
    VALUES (${safeType}, ${Number(input.solAmount) || 0}, ${Number(input.priceUsd) || 0})
    RETURNING *
  `) as Row[];
  return mapTier(rows[0]);
}

export async function updateTierById(
  id: number,
  input: { type: "SATIŞ" | "ALIM"; solAmount: number; priceUsd: number }
): Promise<PortfolioTier | null> {
  await ensureSchema();
  const sql = getSql();
  const safeType = input.type === "ALIM" ? "ALIM" : "SATIŞ";
  const rows = (await sql`
    UPDATE portfolio_tiers
    SET type = ${safeType},
        sol_amount = ${Number(input.solAmount) || 0},
        price_usd = ${Number(input.priceUsd) || 0}
    WHERE id = ${id}
    RETURNING *
  `) as Row[];
  return rows[0] ? mapTier(rows[0]) : null;
}

export async function deleteTierById(id: number): Promise<boolean> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    DELETE FROM portfolio_tiers WHERE id = ${id} RETURNING id
  `) as Row[];
  return rows.length > 0;
}

export async function upsertMonthlyRecord(
  input: Omit<MonthlyRecord, "id">
): Promise<MonthlyRecord> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    INSERT INTO monthly_records (
      month, date_saved, current_price_usd, total_sol,
      initial_usd, portfolio_usd, portfolio_try,
      diff_usd, diff_try, diff_pct, updated_at
    )
    VALUES (
      ${String(input.month)},
      ${String(input.dateSaved)},
      ${Number(input.currentPriceUsd) || 0},
      ${Number(input.totalSol) || 0},
      ${Number(input.initialUsd) || 0},
      ${Number(input.portfolioUsd) || 0},
      ${Math.round(Number(input.portfolioTry) || 0)},
      ${Number(input.diffUsd) || 0},
      ${Math.round(Number(input.diffTry) || 0)},
      ${Number(input.diffPct) || 0},
      NOW()
    )
    ON CONFLICT (month) DO UPDATE SET
      date_saved = EXCLUDED.date_saved,
      current_price_usd = EXCLUDED.current_price_usd,
      total_sol = EXCLUDED.total_sol,
      initial_usd = EXCLUDED.initial_usd,
      portfolio_usd = EXCLUDED.portfolio_usd,
      portfolio_try = EXCLUDED.portfolio_try,
      diff_usd = EXCLUDED.diff_usd,
      diff_try = EXCLUDED.diff_try,
      diff_pct = EXCLUDED.diff_pct,
      updated_at = NOW()
    RETURNING *
  `) as Row[];
  return mapRecord(rows[0]);
}

export async function deleteMonthlyRecord(id: number): Promise<boolean> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    DELETE FROM monthly_records WHERE id = ${id} RETURNING id
  `) as Row[];
  return rows.length > 0;
}
