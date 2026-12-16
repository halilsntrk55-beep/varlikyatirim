import dotenv from "dotenv";
import { neon } from "@neondatabase/serverless";

dotenv.config({ path: ".env.local" });
dotenv.config({ path: ".env" });

export type AssetCategory = "bank" | "crypto" | "gold" | "other" | "goods";
export type AssetCurrency = "TRY" | "USD" | "EUR" | "GAU";

export interface PortfolioSettings {
  initialSol: number;
  entryPriceUsd: number;
  currentPriceUsd: number;
  targetPriceUsd: number;
  usdTryRate: number;
  eurTryRate: number;
  gramAltinTry: number;
  commissionRate: number;
  stakeRate: number;
  stakingDays: number;
  includeSolCalcInTotal: boolean;
}

export interface PortfolioTier {
  id: number;
  type: "SATIŞ" | "ALIM";
  solAmount: number;
  priceUsd: number;
}

export interface AssetSnapshotItem {
  owner: string;
  category: string;
  name: string;
  institution: string;
  symbol: string;
  quantity: number;
  currency: string;
  unitPrice: number;
  valueTry: number;
  valueUsd: number;
  costTry: number | null;
  costUsd?: number | null;
  pnlTry: number | null;
  pnlUsd?: number | null;
  notes: string;
  included: boolean;
  pending?: boolean;
  expenses?: { date: string; cents: number; note: string }[];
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
  assetSnapshot?: AssetSnapshotItem[];
}

export interface AssetItem {
  id: number;
  category: AssetCategory;
  institution: string;
  name: string;
  symbol: string;
  quantity: number;
  unitPrice: number;
  manualPrice?: boolean;
  costPrice: number;
  costCurrency?: AssetCurrency;
  costMode?: "unit" | "total";
  owner?: string;
  expenses?: { date: string; cents: number; note: string }[];
  sale?: { cents: number; date: string; cost: number; remaining: number; transfers: unknown[];
    corrections?: { previous: number; cents: number; at: string }[] };
  currency: AssetCurrency;
  notes: string;
}

export interface PortfolioState {
  settings: PortfolioSettings;
  tiers: PortfolioTier[];
  records: MonthlyRecord[];
  assets: AssetItem[];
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

function normalizeCategory(val: unknown): AssetCategory {
  if (val === "bank" || val === "crypto" || val === "gold" || val === "other") {
    return val;
  }
  return "other";
}

function normalizeCurrency(val: unknown): AssetCurrency {
  if (val === "TRY" || val === "USD" || val === "EUR" || val === "GAU") {
    return val;
  }
  return "TRY";
}

function mapSettings(row: Row): PortfolioSettings {
  return {
    initialSol: Number(row.initial_sol),
    entryPriceUsd: Number(row.entry_price_usd),
    currentPriceUsd: Number(row.current_price_usd),
    targetPriceUsd: Number(row.target_price_usd),
    usdTryRate: Number(row.usd_try_rate),
    eurTryRate: Number(row.eur_try_rate ?? 55.4),
    gramAltinTry: Number(row.gram_altin_try ?? 3650),
    commissionRate: Number(row.commission_rate),
    stakeRate: Number(row.stake_rate),
    stakingDays: Number(row.staking_days),
    includeSolCalcInTotal: row.include_sol_calc_in_total === undefined ? true : Boolean(row.include_sol_calc_in_total),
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
    assetSnapshot: Array.isArray(row.asset_snapshot) ? row.asset_snapshot as AssetSnapshotItem[] : [],
  };
}

function mapAsset(row: Row): AssetItem {
  const quantity = Number(row.quantity ?? 0);
  const storedCost = Number(row.cost_price ?? 0);
  const oldCostWasPerUnit = row.cost_mode !== "total";
  const category = row.is_goods ? "goods" : normalizeCategory(row.category);
  return {
    id: Number(row.id),
    category,
    sale: row.sale as AssetItem["sale"],
    expenses: (row.expenses || []) as AssetItem["expenses"],
    institution: String(row.institution ?? ""),
    name: String(row.name ?? ""),
    symbol: String(row.symbol ?? "TRY"),
    quantity,
    unitPrice: Number(row.unit_price ?? 1),
    manualPrice: Boolean(row.manual_price),
    costPrice: oldCostWasPerUnit ? storedCost * quantity : storedCost,
    costCurrency: normalizeCurrency(row.cost_currency ?? row.currency),
    costMode: "total",
    owner: String(row.owner_name ?? ""),
    currency: normalizeCurrency(row.currency),
    notes: String(row.notes ?? ""),
  };
}

/**
 * Creates Neon Postgres tables and migrates new columns safely if missing.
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
      eur_try_rate DOUBLE PRECISION NOT NULL DEFAULT 55.4,
      gram_altin_try DOUBLE PRECISION NOT NULL DEFAULT 3650,
      commission_rate DOUBLE PRECISION NOT NULL,
      stake_rate DOUBLE PRECISION NOT NULL,
      staking_days INTEGER NOT NULL,
      include_sol_calc_in_total BOOLEAN NOT NULL DEFAULT TRUE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    ALTER TABLE portfolio_settings
    ADD COLUMN IF NOT EXISTS eur_try_rate DOUBLE PRECISION NOT NULL DEFAULT 55.4
  `;

  await sql`
    ALTER TABLE portfolio_settings
    ADD COLUMN IF NOT EXISTS gram_altin_try DOUBLE PRECISION NOT NULL DEFAULT 3650
  `;

  await sql`
    ALTER TABLE portfolio_settings
    ADD COLUMN IF NOT EXISTS include_sol_calc_in_total BOOLEAN NOT NULL DEFAULT TRUE
  `;

  await sql`
    INSERT INTO portfolio_settings (
      id, initial_sol, entry_price_usd, current_price_usd,
      target_price_usd, usd_try_rate, eur_try_rate, gram_altin_try,
      commission_rate, stake_rate, staking_days, include_sol_calc_in_total
    )
    VALUES (1, 20, 55.07, 55.07, 100, 51.27, 55.4, 3650, 0.15, 5, 30, TRUE)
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
  await sql`
    ALTER TABLE monthly_records
      ADD COLUMN IF NOT EXISTS asset_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS asset_items (
      id SERIAL PRIMARY KEY,
      category TEXT NOT NULL CHECK (category IN ('bank', 'crypto', 'gold', 'other')),
      institution TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      symbol TEXT NOT NULL DEFAULT 'TRY',
      quantity DOUBLE PRECISION NOT NULL DEFAULT 0,
      unit_price DOUBLE PRECISION NOT NULL DEFAULT 1,
      cost_price DOUBLE PRECISION NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'TRY' CHECK (currency IN ('TRY', 'USD', 'EUR', 'GAU')),
      notes TEXT NOT NULL DEFAULT '',
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    ALTER TABLE asset_items
      ADD COLUMN IF NOT EXISTS cost_currency TEXT,
      ADD COLUMN IF NOT EXISTS cost_mode TEXT NOT NULL DEFAULT 'unit',
      ADD COLUMN IF NOT EXISTS owner_name TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS is_goods BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS sale JSONB,
      ADD COLUMN IF NOT EXISTS source_sale_id INTEGER,
      ADD COLUMN IF NOT EXISTS expenses JSONB NOT NULL DEFAULT '[]'::jsonb,
      ADD COLUMN IF NOT EXISTS manual_price BOOLEAN NOT NULL DEFAULT FALSE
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
  const [settingsRows, tierRows, recordRows, assetRows] = (await Promise.all([
    sql`SELECT * FROM portfolio_settings WHERE id = 1`,
    sql`SELECT * FROM portfolio_tiers ORDER BY id ASC`,
    sql`SELECT * FROM monthly_records ORDER BY id DESC`,
    sql`SELECT * FROM asset_items ORDER BY category ASC, institution ASC, id ASC`,
  ])) as [Row[], Row[], Row[], Row[]];

  const settings = settingsRows[0]
    ? mapSettings(settingsRows[0])
    : {
        initialSol: 20,
        entryPriceUsd: 55.07,
        currentPriceUsd: 55.07,
        targetPriceUsd: 100,
        usdTryRate: 51.27,
        eurTryRate: 55.4,
        gramAltinTry: 3650,
        commissionRate: 0.15,
        stakeRate: 5,
        stakingDays: 30,
        includeSolCalcInTotal: true,
      };

  return {
    settings,
    tiers: tierRows.map(mapTier),
    records: recordRows.map(mapRecord),
    assets: assetRows.map(mapAsset),
  };
}

export async function updateSettings(input: PortfolioSettings): Promise<PortfolioSettings> {
  await ensureSchema();
  const sql = getSql();
  const includeSol =
    input.includeSolCalcInTotal === undefined ? true : Boolean(input.includeSolCalcInTotal);
  const rows = (await sql`
    INSERT INTO portfolio_settings (
      id, initial_sol, entry_price_usd, current_price_usd,
      target_price_usd, usd_try_rate, eur_try_rate, gram_altin_try,
      commission_rate, stake_rate, staking_days, include_sol_calc_in_total, updated_at
    )
    VALUES (
      1,
      ${Number(input.initialSol) || 0},
      ${Number(input.entryPriceUsd) || 0},
      ${Number(input.currentPriceUsd) || 0},
      ${Number(input.targetPriceUsd) || 0},
      ${Number(input.usdTryRate) || 0},
      ${Number(input.eurTryRate) || 55.4},
      ${Number(input.gramAltinTry) || 3650},
      ${Number(input.commissionRate) || 0},
      ${Number(input.stakeRate) || 5},
      ${Math.round(Number(input.stakingDays) || 30)},
      ${includeSol},
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      initial_sol = EXCLUDED.initial_sol,
      entry_price_usd = EXCLUDED.entry_price_usd,
      current_price_usd = EXCLUDED.current_price_usd,
      target_price_usd = EXCLUDED.target_price_usd,
      usd_try_rate = EXCLUDED.usd_try_rate,
      eur_try_rate = EXCLUDED.eur_try_rate,
      gram_altin_try = EXCLUDED.gram_altin_try,
      commission_rate = EXCLUDED.commission_rate,
      stake_rate = EXCLUDED.stake_rate,
      staking_days = EXCLUDED.staking_days,
      include_sol_calc_in_total = EXCLUDED.include_sol_calc_in_total,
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
      diff_usd, diff_try, diff_pct, asset_snapshot, updated_at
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
      ${JSON.stringify(Array.isArray(input.assetSnapshot) ? input.assetSnapshot : [])}::jsonb,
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
      asset_snapshot = EXCLUDED.asset_snapshot,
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

export async function createAsset(input: Omit<AssetItem, "id">): Promise<AssetItem> {
  await ensureSchema();
  const sql = getSql();
  const category = normalizeCategory(input.category);
  const currency = normalizeCurrency(input.currency);
  const rows = (await sql`
    INSERT INTO asset_items (
      category, is_goods, institution, name, symbol, quantity, unit_price, manual_price, cost_price, cost_currency, cost_mode, owner_name, currency, notes, updated_at
    )
    VALUES (
      ${category},
      ${input.category === "goods"},
      ${String(input.institution ?? "").trim()},
      ${String(input.name ?? "").trim()},
      ${String(input.symbol ?? "TRY").trim().toUpperCase()},
      ${Number(input.quantity) || 0},
      ${Number(input.unitPrice) || 0},
      ${Boolean(input.manualPrice)},
      ${Number(input.costPrice) || 0},
      ${normalizeCurrency(input.costCurrency ?? currency)},
      ${input.costMode === "total" ? "total" : "unit"},
      ${String(input.owner ?? "").trim()},
      ${currency},
      ${String(input.notes ?? "").trim()},
      NOW()
    )
    RETURNING *
  `) as Row[];
  return mapAsset(rows[0]);
}

export async function updateAssetById(
  id: number,
  input: Omit<AssetItem, "id">
): Promise<AssetItem | null> {
  await ensureSchema();
  const sql = getSql();
  const category = normalizeCategory(input.category);
  const currency = normalizeCurrency(input.currency);
  const rows = (await sql`
    UPDATE asset_items
    SET category = ${category},
        is_goods = ${input.category === "goods"},
        institution = ${String(input.institution ?? "").trim()},
        name = ${String(input.name ?? "").trim()},
        symbol = ${String(input.symbol ?? "TRY").trim().toUpperCase()},
        quantity = ${Number(input.quantity) || 0},
        unit_price = ${Number(input.unitPrice) || 0},
        manual_price = ${Boolean(input.manualPrice)},
        cost_price = ${Number(input.costPrice) || 0},
        cost_currency = ${normalizeCurrency(input.costCurrency ?? currency)},
        cost_mode = ${input.costMode === "total" ? "total" : "unit"},
        owner_name = COALESCE(${input.owner?.trim() ?? null}, owner_name),
        currency = ${currency},
        notes = ${String(input.notes ?? "").trim()},
        updated_at = NOW()
    WHERE id = ${id} AND sale IS NULL
    RETURNING *
  `) as Row[];
  return rows[0] ? mapAsset(rows[0]) : null;
}

export interface SaleAction {
  cents: number;
  action: "sell" | "allocate" | "correct";
  previous?: number;
  version: number;
  destination: string;
  category: string;
  date: string;
}

export async function recordSale(id: number, input: SaleAction) {
  await ensureSchema();
  const sql = getSql();
  const { cents, action, version, category, date } = input;
  if (!Number.isSafeInteger(cents) || cents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)
    || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) return null;
  if (action === "sell") {
    const rows = await sql`
      UPDATE asset_items SET sale = jsonb_build_object(
        'cents', ${cents}::bigint, 'remaining', ${cents}::bigint, 'date', ${date}::text,
        'cost', cost_price * (CASE WHEN cost_mode = 'total' THEN 1 ELSE quantity END) +
          COALESCE((SELECT SUM((expense->>'cents')::numeric) / 100.0
            FROM jsonb_array_elements(COALESCE(expenses, '[]'::jsonb)) expense), 0),
        'transfers', '[]'::jsonb), updated_at = NOW()
      WHERE id = ${id} AND is_goods AND sale IS NULL AND currency = 'TRY'
        AND COALESCE(cost_currency, currency) = 'TRY'
      RETURNING *
    ` as Row[];
    return rows.length ? { asset: mapAsset(rows[0]) } : null;
  }
  if (action === "correct") {
    const previous = input.previous;
    if (!Number.isSafeInteger(previous) || previous === cents || !Number.isInteger(version)) return null;
    const log = JSON.stringify([{ previous, cents, at: new Date().toISOString() }]);
    const rows = await sql`
      UPDATE asset_items SET sale = sale || jsonb_build_object(
        'cents', ${cents}::bigint,
        'remaining', (sale->>'remaining')::bigint + ${cents}::bigint - ${previous}::bigint,
        'corrections', COALESCE(sale->'corrections', '[]'::jsonb) || ${log}::jsonb
      ), updated_at = NOW()
      WHERE id = ${id} AND is_goods AND (sale->>'cents')::bigint = ${previous}
        AND jsonb_array_length(sale->'transfers') = ${version}
        AND (sale->>'cents')::bigint - (sale->>'remaining')::bigint <= ${cents}
      RETURNING *
    ` as Row[];
    return rows.length ? { asset: mapAsset(rows[0]) } : null;
  }
  const destination = String(input.destination || "").trim();
  if (action !== "allocate" || !["bank","crypto","gold","expense"].includes(category)
      || !destination || destination.length > 100 || !Number.isInteger(version)) return null;
  const transfer = JSON.stringify([{ cents, category, destination, date }]);
  // Append history and credit the new TL balance in one atomic statement.
  const rows = await sql`
    WITH changed AS (
      UPDATE asset_items SET sale = sale || jsonb_build_object(
        'remaining', (sale->>'remaining')::bigint - ${cents}::bigint,
        'transfers', (sale->'transfers') || ${transfer}::jsonb), updated_at = NOW()
      WHERE id = ${id} AND is_goods AND (sale->>'remaining')::bigint >= ${cents}
        AND jsonb_array_length(sale->'transfers') = ${version} AND sale->>'date' <= ${date}
      RETURNING *
    ), credit AS (
      INSERT INTO asset_items (category, name, institution, symbol, quantity, currency, owner_name, notes, source_sale_id)
      SELECT ${category}::text, 'TL bakiyesi', ${destination}::text, 'TRY', ${cents}::bigint / 100.0,
        'TRY', owner_name, name || ' satışından', id FROM changed WHERE ${category}::text <> 'expense'
      RETURNING *
    )
    SELECT changed.*, (SELECT to_jsonb(credit) FROM credit) AS credited FROM changed
  ` as Row[];
  return rows.length ? { asset: mapAsset(rows[0]), credit: rows[0].credited ? mapAsset(rows[0].credited as Row) : null } : null;
}

export async function addGoodsExpense(id: number, expense: { date: string; cents: number; note: string }): Promise<AssetItem | null> {
  await ensureSchema();
  const sql = getSql();
  if (!Number.isSafeInteger(expense.cents) || expense.cents <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(expense.date)
    || !Number.isFinite(Date.parse(expense.date)) || new Date(expense.date).toISOString().slice(0, 10) !== expense.date
    || expense.note.length > 200) return null;
  const entry = JSON.stringify(expense);
  const rows = await sql`
    UPDATE asset_items SET expenses = COALESCE(expenses, '[]'::jsonb) || ${entry}::jsonb,
      updated_at = NOW()
    WHERE id = ${id} AND is_goods AND sale IS NULL
    RETURNING *
  ` as Row[];
  return rows.length ? mapAsset(rows[0]) : null;
}

export async function deleteAssetById(id: number): Promise<boolean> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    DELETE FROM asset_items WHERE id = ${id} AND sale IS NULL RETURNING id
  `) as Row[];
  return rows.length > 0;
}

export async function deleteSaleById(id: number): Promise<boolean> {
  await ensureSchema();
  const sql = getSql();
  const rows = (await sql`
    WITH sold AS (
      SELECT id, name, owner_name, sale FROM asset_items
      WHERE id = ${id} AND is_goods AND sale IS NOT NULL
    ), legacy_credits AS (
      SELECT DISTINCT credit.id
      FROM asset_items credit
      JOIN sold ON TRUE
      CROSS JOIN LATERAL jsonb_array_elements(sold.sale->'transfers') transfer
      WHERE credit.source_sale_id IS NULL
        AND credit.category = transfer->>'category'
        AND credit.institution = transfer->>'destination'
        AND credit.owner_name = sold.owner_name
        AND credit.notes = sold.name || ' satışından'
        AND ABS(credit.quantity - (transfer->>'cents')::numeric / 100.0) < 0.000001
        AND transfer->>'category' <> 'expense'
    ), removed_credits AS (
      DELETE FROM asset_items credit
      WHERE credit.source_sale_id = ${id} OR credit.id IN (SELECT id FROM legacy_credits)
      RETURNING id
    ), restored AS (
      UPDATE asset_items SET sale = NULL, updated_at = NOW()
      WHERE id = ${id} AND is_goods AND sale IS NOT NULL
        AND (SELECT COUNT(*) FROM removed_credits) >= 0
      RETURNING id
    )
    SELECT id FROM restored
  `) as Row[];
  return rows.length > 0;
}

export async function bulkUpdateAssetPrices(
  updates: Array<{ id: number; unitPrice: number }>
): Promise<void> {
  await ensureSchema();
  const sql = getSql();
  await Promise.all(
    updates
      .filter((u) => Number.isInteger(u.id) && u.id > 0 && Number.isFinite(u.unitPrice))
      .map(
        (u) =>
          sql`UPDATE asset_items SET unit_price = ${Number(u.unitPrice)}, updated_at = NOW() WHERE id = ${u.id} AND sale IS NULL`
      )
  );
}
