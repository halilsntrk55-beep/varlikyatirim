import assert from "node:assert/strict";
import {
  checkHealth,
  createTier,
  deleteMonthlyRecord,
  deleteTierById,
  getFullState,
  initSchema,
  upsertMonthlyRecord,
} from "./db.js";

async function runDbTest() {
  await initSchema();
  const health = await checkHealth();
  assert.equal(health.ok, true);
  console.log(`PASS: Health check -> database=${health.database}, now=${health.now}`);

  const testTier = await createTier({ type: "SATIŞ", solAmount: 1.5, priceUsd: 123.45 });
  assert.ok(testTier.id > 0, "Expected created tier ID > 0");

  const testRecord = await upsertMonthlyRecord({
    month: "__TEST_AY__",
    dateSaved: "15.12.2026",
    currentPriceUsd: 55.07,
    totalSol: 20.0822,
    initialUsd: 1101.4,
    portfolioUsd: 1104.27,
    portfolioTry: 56616,
    diffUsd: 2.87,
    diffTry: 147,
    diffPct: 0.26,
  });
  assert.equal(testRecord.month, "__TEST_AY__");

  const stateAfterInsert = await getFullState();
  assert.ok(
    stateAfterInsert.tiers.some((t) => t.id === testTier.id),
    "Expected inserted tier in getFullState()"
  );
  assert.ok(
    stateAfterInsert.records.some((r) => r.id === testRecord.id && r.month === "__TEST_AY__"),
    "Expected inserted monthly record in getFullState()"
  );
  console.log(
    `PASS: Persisted & read tier #${testTier.id} and monthly record #${testRecord.id} from Neon Postgres`
  );

  const tierDeleted = await deleteTierById(testTier.id);
  const recordDeleted = await deleteMonthlyRecord(testRecord.id);
  assert.equal(tierDeleted, true);
  assert.equal(recordDeleted, true);

  const stateAfterCleanup = await getFullState();
  assert.equal(
    stateAfterCleanup.tiers.some((t) => t.id === testTier.id),
    false,
    "Expected test tier deleted"
  );
  assert.equal(
    stateAfterCleanup.records.some((r) => r.id === testRecord.id),
    false,
    "Expected test monthly record deleted"
  );
  console.log("PASS: Cleaned up temporary test rows and verified Neon Postgres state");
}

runDbTest().catch((err) => {
  console.error("FAIL: DB integration test failed:", err);
  process.exit(1);
});
