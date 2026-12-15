import assert from "node:assert/strict";
import {
  bulkUpdateAssetPrices,
  checkHealth,
  createAsset,
  createTier,
  deleteAssetById,
  deleteMonthlyRecord,
  deleteTierById,
  getFullState,
  initSchema,
  updateAssetById,
  upsertMonthlyRecord,
} from "./db.js";

async function runDbTest() {
  await initSchema();
  const health = await checkHealth();
  assert.equal(health.ok, true);
  console.log(`PASS: Health check -> database=${health.database}, now=${health.now}`);

  const testTier = await createTier({ type: "SATIŞ", solAmount: 1.5, priceUsd: 123.45 });
  assert.ok(testTier.id > 0, "Expected created tier ID > 0");

  const testAsset = await createAsset({
    category: "bank",
    institution: "Test Bankası",
    name: "Vadesiz TL",
    symbol: "TRY",
    quantity: 10000,
    unitPrice: 1,
    costPrice: 1,
    currency: "TRY",
    notes: "Test kaydı",
  });
  assert.ok(testAsset.id > 0, "Expected created asset ID > 0");

  const updatedAsset = await updateAssetById(testAsset.id, {
    ...testAsset,
    quantity: 12500,
  });
  assert.equal(updatedAsset?.quantity, 12500);

  await bulkUpdateAssetPrices([{ id: testAsset.id, unitPrice: 1 }]);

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
  assert.ok(stateAfterInsert.tiers.some((t) => t.id === testTier.id));
  assert.ok(stateAfterInsert.assets.some((a) => a.id === testAsset.id && a.quantity === 12500));
  assert.ok(stateAfterInsert.records.some((r) => r.id === testRecord.id && r.month === "__TEST_AY__"));
  console.log(
    `PASS: Persisted & read asset #${testAsset.id}, tier #${testTier.id}, and monthly record #${testRecord.id}`
  );

  assert.equal(await deleteAssetById(testAsset.id), true);
  assert.equal(await deleteTierById(testTier.id), true);
  assert.equal(await deleteMonthlyRecord(testRecord.id), true);

  const stateAfterCleanup = await getFullState();
  assert.equal(stateAfterCleanup.assets.some((a) => a.id === testAsset.id), false);
  assert.equal(stateAfterCleanup.tiers.some((t) => t.id === testTier.id), false);
  assert.equal(stateAfterCleanup.records.some((r) => r.id === testRecord.id), false);
  console.log("PASS: Cleaned up temporary test rows and verified Neon Postgres state");
}

runDbTest().catch((err) => {
  console.error("FAIL: DB integration test failed:", err);
  process.exit(1);
});
