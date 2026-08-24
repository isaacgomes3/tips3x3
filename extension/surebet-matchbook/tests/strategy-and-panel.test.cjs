const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
global.self = global;
require(path.join(root, "worker.js"));
const worker = global.__SUREBET_MATCHBOOK_TEST__;

function futureEvent(leadMs, now = 2_000_000_000_000) {
  return {
    status: "open",
    start: new Date(now + leadMs).toISOString(),
    markets: []
  };
}

function queueQuote(liquidities, odds = [3.3, 3.4, 3.5], marketId = "market-1") {
  const names = ["home", "draw", "away"];
  return {
    marketId,
    ...Object.fromEntries(names.map((name, index) => [name, {
      result: name,
      name,
      runnerId: name,
      odds: odds[index],
      liquidity: liquidities[index],
      availableLiquidity: liquidities[index] + 100_000,
      levels: [{ odds: odds[index], liquidity: liquidities[index] }]
    }]))
  };
}

function queueItem(id, leadMinutes = 30, now = 2_000_000_000_000) {
  return {
    event: { id, ...futureEvent(leadMinutes * 60_000, now) },
    phase: { kind: "prelive", leadMs: leadMinutes * 60_000 },
    marketIdHint: `market-${id}`
  };
}

test("novas entradas param exatamente nos dez minutos finais", () => {
  const now = 2_000_000_000_000;
  assert.equal(worker.evaluatePreliveEligibility(futureEvent(10 * 60_000 + 1, now), null, now).ok, true);
  assert.equal(worker.evaluatePreliveEligibility(futureEvent(10 * 60_000, now), null, now).ok, false);
  assert.equal(worker.evaluatePreliveEligibility(futureEvent(10 * 60_000 - 1, now), null, now).ok, false);
});

test("proteção forçada começa exatamente nos cinco minutos finais", () => {
  const exposed = { matchedCount: 1, legs: [{ matched: true, matchedStake: 1 }] };
  const empty = { matchedCount: 0, legs: [{ matched: false, matchedStake: 0 }] };
  assert.equal(worker.pendingRepriceMode(exposed, { ok: true, leadMs: 5 * 60_000 + 1 }), "safe");
  assert.equal(worker.pendingRepriceMode(exposed, { ok: true, leadMs: 5 * 60_000 }), "force");
  assert.equal(worker.pendingRepriceMode(exposed, { ok: true, leadMs: 1 }), "force");
  assert.equal(worker.pendingRepriceMode(empty, { ok: true, leadMs: 5 * 60_000 }), "blocked");
  assert.equal(worker.pendingRepriceMode(exposed, { ok: false, leadMs: 5 * 60_000 }), "blocked");
});

test("painel compacto tem seletor de execução, alerta sonoro e prioriza saldo e operações", () => {
  const panel = fs.readFileSync(path.join(root, "content", "panel.js"), "utf8");
  const checkboxes = panel.match(/type="checkbox"/g) || [];
  assert.equal(checkboxes.length, 2);
  assert.match(panel, /data-enabled/);
  assert.match(panel, /data-sound/);
  assert.match(panel, /Alerta sonoro/);
  assert.match(panel, /SMB_PLAY_SOUND/);
  assert.match(panel, /Saldo executável/);
  assert.match(panel, />Operações</);
  assert.match(panel, /function eventTitleHtml\(/);
  assert.doesNotMatch(panel, /return `\$\{title\} · \$\{market\}`/);
  assert.match(panel, /function marketPageUrl\(/);
  assert.match(panel, /\/exchange\/soccer\/\$\{encodeURIComponent\(eventId\)\}/);
  assert.doesNotMatch(panel, /\/b\/exchange\/sport\/soccer/);
  assert.match(panel, /smb-item-link/);
  assert.doesNotMatch(panel, /data-prelive/);
  assert.doesNotMatch(panel, /data-balance-via/);
  assert.doesNotMatch(panel, /Fonte:/);
  assert.doesNotMatch(panel, /smb-hint/);
  assert.match(panel, /opsChanged && !status\.scanning/);
});

test("manifesto e documentação identificam a v1.7.67", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const readme = fs.readFileSync(path.join(root, "README.txt"), "utf8");
  assert.equal(manifest.version, "1.7.67");
  assert.match(readme, /EXTENSÃO v1\.7\.67/);
  assert.match(readme, /0,01%/);
  const worker = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(worker, /minRoi: 0\.01/);
  assert.match(readme, /10 minutos finais/);
  assert.match(readme, /cinco minutos finais/);
  assert.match(readme, /perna limitante/);
  assert.match(readme, /fila média de 2 segundos/);
  assert.match(readme, /12 segundos/);
});

test("scanner separa catálogo lento, descoberta em uma camada e defesa em duas", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const config = fs.readFileSync(path.join(root, "config.js"), "utf8");
  assert.match(source, /INPLAY_REFRESH_INTERVAL_MS = 12_000/);
  assert.match(source, /HEADER_BALANCE_MIN_INTERVAL_MS = 6_000/);
  assert.match(source, /CATALOG_HORIZON_MS = 72/);
  assert.match(source, /INITIAL_AUXILIARY_SLOTS = 3/);
  assert.match(source, /HOT_SCAN_MIN_INTERVAL_MS = 100/);
  assert.match(source, /HOT_SCAN_MAX_INTERVAL_MS = 250/);
  assert.match(source, /ENTRY_DISCOVERY_PRICE_DEPTH = 1/);
  assert.match(source, /ENTRY_EXECUTION_PRICE_DEPTH = 1/);
  assert.match(source, /ENTRY_CONFIRMATION_PRICE_DEPTH = 2/);
  assert.match(source, /PROTECTION_PRICE_DEPTH = 2/);
  assert.match(source, /MAX_BOOK_PRICE_DEPTH = 2/);
  assert.match(source, /MEDIUM_LIQUIDITY_SCAN_INTERVAL_MS = 2_000/);
  assert.match(source, /SLOW_LIQUIDITY_SCAN_INTERVAL_MS = 12_000/);
  assert.match(source, /NEAR_SUREBET_GAP_PCT = 1/);
  assert.doesNotMatch(source, /FRESH_PRICE_DEPTH/);
  assert.doesNotMatch(source, /PRICE_DEPTH\s*=\s*10/);
  assert.doesNotMatch(source.match(/async function listAllEvents[\s\S]*?return \{ events, pages \};/)[0], /price-depth/);
  assert.match(config, /inplayRefreshIntervalMs:\s*12_000/);
  assert.match(config, /mediumLiquidityScanIntervalMs:\s*2_000/);
  assert.match(config, /slowLiquidityScanIntervalMs:\s*12_000/);
  assert.match(config, /nearSurebetGapPct:\s*1/);
});

test("nova entrada usa exclusivamente odd e liquidez da primeira camada", () => {
  const quote = {
    marketId: "market-1",
    home: {
      result: "home", name: "Casa", runnerId: "home", odds: 3.3, liquidity: 5,
      levels: [
        { odds: 3.3, liquidity: 5 },
        { odds: 3.2, liquidity: 500 },
        { odds: 3.1, liquidity: 5_000 }
      ]
    },
    draw: {
      result: "draw", name: "Empate", runnerId: "draw", odds: 3.4, liquidity: 5,
      levels: [
        { odds: 3.4, liquidity: 5 },
        { odds: 3.3, liquidity: 500 },
        { odds: 3.2, liquidity: 5_000 }
      ]
    },
    away: {
      result: "away", name: "Fora", runnerId: "away", odds: 3.5, liquidity: 5,
      levels: [
        { odds: 3.5, liquidity: 5 },
        { odds: 3.4, liquidity: 500 },
        { odds: 3.3, liquidity: 5_000 }
      ]
    }
  };
  const result = worker.calculateOrder(quote, 1_000, "prelive", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.01
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.legs.map((leg) => leg.depthLevels), [1, 1, 1]);
  assert.deepEqual(result.legs.map((leg) => leg.odds), [3.3, 3.4, 3.5]);
  assert.deepEqual(result.legs.map((leg) => leg.entryLayer), [1, 1, 1]);
  assert.deepEqual(result.legs.map((leg) => leg.defenseLayer), [2, 2, 2]);
  assert.deepEqual(result.legs.map((leg) => leg.defenseOdd), [3.2, 3.3, 3.4]);
  assert.ok(result.legs.every((leg) => leg.stake <= 4.25));
  assert.ok(result.legs.every((leg) => leg.stake < leg.liquidity));
  assert.ok(result.totalStake < 20);
});

test("L1 rasa demais é recusada para não deixar perna pendente", () => {
  const quote = {
    marketId: "market-1",
    home: { runnerId: "home", odds: 3.3, liquidity: 1, levels: [{ odds: 3.3, liquidity: 1 }] },
    draw: { runnerId: "draw", odds: 3.4, liquidity: 1, levels: [{ odds: 3.4, liquidity: 1 }] },
    away: { runnerId: "away", odds: 3.5, liquidity: 1, levels: [{ odds: 3.5, liquidity: 1 }] }
  };
  const result = worker.calculateOrder(quote, 1_000, "prelive", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.01
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /folga de liquidez/);
  assert.equal(worker.usableL1(5), 4.25);
  assert.equal(worker.usableL1(1), 0.85);
});

test("segunda camada fica disponível somente para defesa de perna pendente", () => {
  const leg = { runnerId: "home", odds: 3.5, stake: 5 };
  const states = [{
    state: "open",
    exactValid: true,
    remaining: 5,
    currentOdds: 3.5,
    leg,
    exact: { id: "offer-1" }
  }];
  const quote = {
    marketId: "market-1",
    home: {
      runnerId: "home",
      odds: 3.3,
      liquidity: 1,
      levels: [{ odds: 3.3, liquidity: 1 }, { odds: 3.2, liquidity: 10 }]
    }
  };

  const plan = worker.buildRepricePlans(states, quote);
  assert.equal(plan.ok, true);
  assert.equal(plan.projections[0].newOdds, 3.2);
  assert.equal(plan.projections[0].fullLiquidity, true);
});

test("defesa nunca percorre além da segunda camada", () => {
  const leg = { runnerId: "home", odds: 3.5, stake: 20 };
  const states = [{
    state: "open",
    exactValid: true,
    remaining: 20,
    currentOdds: 3.5,
    leg,
    exact: { id: "offer-1" }
  }];
  const quote = {
    marketId: "market-1",
    home: {
      runnerId: "home",
      odds: 3.3,
      liquidity: 1,
      levels: [
        { odds: 3.3, liquidity: 1 },
        { odds: 3.2, liquidity: 2 },
        { odds: 3.1, liquidity: 1_000 }
      ]
    }
  };

  const plan = worker.buildRepricePlans(states, quote);
  assert.equal(plan.ok, true);
  assert.equal(plan.projections[0].newOdds, 3.2);
  assert.equal(plan.projections[0].fullLiquidity, false);
});

test("confirmação e proteção consultam somente o mercado exato em duas camadas", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const confirmation = source.match(/await getFreshMarketQuote\([\s\S]*?ENTRY_CONFIRMATION_PRICE_DEPTH\s*\)/);
  const protection = source.match(/const fresh = await getFreshMarketQuote\([\s\S]*?PROTECTION_PRICE_DEPTH\s*\)/);

  assert.ok(confirmation);
  assert.match(confirmation[0], /candidate\.quote\.marketId/);
  assert.doesNotMatch(source, /quoteFreshEnough\(candidate\)/);
  assert.ok(protection);
  assert.match(protection[0], /batch\.marketId/);
});

test("write-ahead, gate final, trava compartilhada e ROI permanecem ativos", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const lockAt = source.indexOf("const sharedOrderLock = await acquireSharedMatchbookOrderLock(config)");
  const writeAheadAt = source.indexOf("await chrome.storage.local.set({ surebetBatches: batches });", lockAt);
  const settingsGateAt = source.indexOf("const submitSettings = await readSettings", writeAheadAt);
  const postAt = source.indexOf("placed = await postOffersOnce", settingsGateAt);

  assert.ok(lockAt >= 0 && lockAt < writeAheadAt);
  assert.ok(writeAheadAt < settingsGateAt && settingsGateAt < postAt);

  const quote = {
    marketId: "market-1",
    home: { runnerId: "home", odds: 3.3, liquidity: 20, levels: [{ odds: 3.3, liquidity: 20 }] },
    draw: { runnerId: "draw", odds: 3.4, liquidity: 20, levels: [{ odds: 3.4, liquidity: 20 }] },
    away: { runnerId: "away", odds: 3.5, liquidity: 20, levels: [{ odds: 3.5, liquidity: 20 }] }
  };
  const blockedByRoi = worker.calculateOrder(quote, 100, "prelive", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 20
  });
  assert.equal(blockedByRoi.ok, false);
  assert.match(blockedByRoi.reason, /ROI líquido mínimo/);
});

test("todos os eventos pré-live elegíveis recebem primeira amostra sem corte em 45 minutos", () => {
  const now = 2_000_000_000_000;
  const at = (id, minutes) => ({ ...futureEvent(minutes * 60_000, now), id });
  const groups = worker.classifyKnownEvents([
    at("near", 30),
    at("far", 180),
    at("blocked", 10)
  ], new Map(), now);
  assert.deepEqual(groups.eligible.map((item) => item.event.id), ["near", "far"]);
});

test("ranking usa a perna limitante L1 e não a soma bruta ou availableLiquidity", () => {
  const settings = { preliveBankPct: 100, commission: 4.5, minRoi: 0.01 };
  const dry = queueQuote([1_000, 1_000, 0.5]);
  const balanced = queueQuote([20, 20, 20]);
  const dryMetrics = worker.calculateLiquidityQueueMetrics(dry, settings, 100);
  const balancedMetrics = worker.calculateLiquidityQueueMetrics(balanced, settings, 100);
  const divisor = [3.3, 3.4, 3.5].reduce((sum, odd) => sum + 1 / odd, 0);
  const expectedDryCapacity = Math.floor(
    Math.min(worker.usableL1(1_000) * 3.3, worker.usableL1(1_000) * 3.4, worker.usableL1(0.5) * 3.5) * divisor * 100
  ) / 100;

  assert.equal(dryMetrics.executableCapacity, expectedDryCapacity);
  assert.equal(dryMetrics.limitingRunnerId, "away");
  assert.equal(dryMetrics.tier, "slow");
  assert.equal(balancedMetrics.tier, "fast");
  assert.ok(balancedMetrics.executableCapacity > dryMetrics.executableCapacity);

  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const metricSource = source.match(/function calculateLiquidityQueueMetrics[\s\S]*?\n}\n\nfunction syncLiquidityQueueState/)[0];
  assert.doesNotMatch(metricSource, /availableLiquidity/);
  assert.match(metricSource, /topLiquidity\.map\(\(amount, index\) => amount \* odds\[index\] \* divisor\)/);
});

test("fila usa margem fast de 1 pp e medium para L1 executável distante", () => {
  const settings = { preliveBankPct: 100, commission: 4.5, minRoi: 0.01 };
  const near = worker.calculateLiquidityQueueMetrics(
    queueQuote([100, 100, 100], [3, 3, 2.99]),
    settings,
    100
  );
  const far = worker.calculateLiquidityQueueMetrics(
    queueQuote([100, 100, 100], [2, 3, 4]),
    settings,
    100
  );

  assert.equal(near.nearSurebet, true);
  assert.equal(near.tier, "fast");
  assert.equal(far.nearSurebet, false);
  assert.equal(far.viable, true);
  assert.equal(far.tier, "medium");
  assert.ok(near.priority > far.priority);

  const state = new Map();
  const item = queueItem("medium", 30);
  const medium = worker.recordLiquidityQueueSample(
    item,
    queueQuote([100, 100, 100], [2, 3, 4], "market-medium"),
    settings,
    100,
    { mediumLiquidityScanIntervalMs: 2_000 },
    state,
    2_000_000_000_000
  );
  assert.equal(medium.tier, "medium");
  assert.equal(medium.intervalMs, 2_000);
});

test("baixa liquidez permanece na fila lenta e é promovida no ciclo da melhora", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const item = queueItem("promotion", 30, now);
  const settings = { preliveBankPct: 100, commission: 4.5, minRoi: 0.01 };
  const config = {
    hotScanMinIntervalMs: 100,
    hotScanMaxIntervalMs: 250,
    slowLiquidityScanIntervalMs: 12_000,
    initialBookBatchSize: 6,
    slowBookBatchSize: 6
  };

  const initial = worker.planLiquidityQueueReads([item], config, state, now);
  assert.deepEqual(initial.initialItems.map((entry) => entry.event.id), ["promotion"]);

  const low = worker.recordLiquidityQueueSample(
    item,
    queueQuote([100, 100, 0.5], undefined, "market-promotion"),
    settings,
    100,
    config,
    state,
    now
  );
  assert.equal(low.tier, "slow");
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 11_999).slowItems.length, 0);
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 12_000).slowItems.length, 1);

  const promoted = worker.recordLiquidityQueueSample(
    item,
    queueQuote([20, 20, 20], undefined, "market-promotion"),
    settings,
    100,
    config,
    state,
    now + 12_000
  );
  assert.equal(promoted.tier, "fast");
  assert.equal(promoted.isOpportunity, true);
  assert.equal(
    worker.planLiquidityQueueReads([item], config, state, promoted.nextReadAt).fastItems.length,
    1
  );
});

test("amostra sem quote vira lenta e não consome para sempre a fila de eventos novos", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const item = queueItem("without-quote", 30, now);
  const config = { initialScanIntervalMs: 1_000, slowLiquidityScanIntervalMs: 12_000 };
  const settings = { preliveBankPct: 100, commission: 4.5, minRoi: 0.01 };

  assert.equal(worker.planLiquidityQueueReads([item], config, state, now).initialItems.length, 1);
  const failed = worker.recordLiquidityQueueSample(
    item,
    null,
    settings,
    100,
    config,
    state,
    now
  );
  assert.equal(failed.sampled, true);
  assert.equal(failed.tier, "slow");
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 1_000).initialItems.length, 0);
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 11_999).slowItems.length, 0);
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 12_000).slowItems.length, 1);

  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const loop = source.match(/for \(const item of bookReads\) \{[\s\S]*?markets\+\+;/)[0];
  assert.ok(loop.indexOf("recordLiquidityQueueSample") < loop.indexOf("if (!quote) continue"));
});

test("erro transitório permanece sampled slow, mas recebe retry em 2 segundos", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const item = queueItem("transient-error", 30, now);
  const config = {
    mediumLiquidityScanIntervalMs: 2_000,
    slowLiquidityScanIntervalMs: 12_000
  };
  const settings = { preliveBankPct: 100, commission: 4.5, minRoi: 0.01 };
  worker.syncLiquidityQueueState([item], state, now);

  const failed = worker.recordLiquidityQueueSample(
    item,
    null,
    settings,
    100,
    config,
    state,
    now,
    "Matchbook HTTP 503",
    true
  );
  assert.equal(failed.sampled, true);
  assert.equal(failed.tier, "slow");
  assert.equal(failed.readErrorTransient, true);
  assert.equal(failed.intervalMs, 2_000);
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 1_999).slowItems.length, 0);
  assert.equal(worker.planLiquidityQueueReads([item], config, state, now + 2_000).slowItems.length, 1);
  assert.equal(worker.transientBookReadError({ status: 503 }), true);
  assert.equal(worker.transientBookReadError({ status: 429 }), true);
  assert.equal(worker.transientBookReadError({ status: 0 }), true);
  assert.equal(worker.transientBookReadError({ status: 401 }), false);
});

test("primeiras amostras são limitadas a um lote por segundo mesmo com fila rápida", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const items = Array.from({ length: 12 }, (_, index) => queueItem(`initial-${index}`, 30 + index, now));
  const config = { initialBookBatchSize: 6, initialScanIntervalMs: 1_000 };

  const first = worker.planLiquidityQueueReads(items, config, state, now);
  const premature = worker.planLiquidityQueueReads(items, config, state, now + 250);
  const next = worker.planLiquidityQueueReads(items, config, state, now + 1_000);

  assert.equal(first.initialItems.length, 6);
  assert.equal(premature.initialItems.length, 0);
  assert.equal(next.initialItems.length, 6);
});

test("fila reserva amostra inicial e vagas de justiça sem atrasar oportunidades", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const sampled = Array.from({ length: 20 }, (_, index) => queueItem(`fast-${index}`, 30 + index, now));
  worker.syncLiquidityQueueState(sampled, state, now);
  for (let index = 0; index < sampled.length; index++) {
    state.set(worker.liquidityQueueKey(sampled[index]), {
      ...state.get(worker.liquidityQueueKey(sampled[index])),
      sampled: true,
      tier: "fast",
      isOpportunity: index < 19,
      priority: index < 19 ? 1_000_000 - index : 1,
      nextReadAt: index === 19 ? now - 20_000 : now - 100,
      lastReadAt: now - 1_000
    });
  }
  const newcomer = queueItem("new", 200, now);
  const plan = worker.planLiquidityQueueReads(
    [...sampled, newcomer],
    { hotQueueMaxEvents: 18, fastQueueFairnessSlots: 2, initialBookBatchSize: 6 },
    state,
    now
  );

  assert.equal(plan.fastItems.length, 18);
  assert.ok(plan.fastItems.some((item) => item.event.id === "fast-19"));
  assert.ok(plan.initialItems.some((item) => item.event.id === "new"));
  assert.ok(plan.selected.some((item) => item.event.id === "new"));
});

test("produto Matchbook está isolado da BetEspecial", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const config = fs.readFileSync(path.join(root, "config.js"), "utf8");
  const panel = fs.readFileSync(path.join(root, "content", "panel.js"), "utf8");
  const workerSource = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const combined = `${JSON.stringify(manifest)}\n${config}\n${panel}\n${workerSource}`;

  assert.equal(manifest.name, "Surebet Matchbook");
  assert.match(config, /product:\s*"surebet-matchbook"/);
  assert.match(config, /https:\/\/mexchange-api\.matchbook\.bet\.br\/api/);
  assert.match(panel, /SMB_GET_STATE/);
  assert.doesNotMatch(combined, /betespecial/i);
});

test("autenticação usa account info do frame e comissão da conta", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const workerSource = fs.readFileSync(path.join(root, "worker.js"), "utf8");

  assert.equal(worker.authenticatedAccountInfo({ accountId: "12345" }), true);
  assert.equal(worker.authenticatedAccountInfo({ accountId: "" }), false);
  assert.equal(worker.normalizeAccountCommission(4.5), 4.5);
  assert.equal(worker.normalizeAccountCommission(0.028), 2.8);
  assert.equal(worker.normalizeAccountCommission("inválida"), 4.5);
  assert.match(workerSource, /pageRequest\(`\$\{config\.api\}\/account\/info`\)/);
  assert.doesNotMatch(workerSource, /chrome\.cookies/);
  assert.equal(manifest.permissions.includes("cookies"), false);
});

test("nova entrada usa trava compartilhada entre extensões Matchbook", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const acquireAt = source.indexOf("const sharedOrderLock = await acquireSharedMatchbookOrderLock(config)");
  const balanceAt = source.indexOf("const latestExternalBalance = await cachedBalance(config, session.token, true)", acquireAt);
  const postAt = source.indexOf("placed = await postOffersOnce", acquireAt);
  const releaseAt = source.indexOf("await releaseSharedMatchbookOrderLock(sharedOrderLock)", acquireAt);

  assert.match(source, /tips3x3-matchbook-new-entry/);
  assert.match(source, /navigator\.locks\.request/);
  assert.ok(acquireAt >= 0 && acquireAt < balanceAt);
  assert.ok(balanceAt < postAt && postAt < releaseAt);
});

test("catálogo aceita só a janela de 10 minutos a 72 horas", () => {
  const now = 2_000_000_000_000;
  assert.equal(worker.eventInCatalogWindow(futureEvent(10 * 60_000, now), now), false);
  assert.equal(worker.eventInCatalogWindow(futureEvent(10 * 60_000 + 1, now), now), true);
  assert.equal(worker.eventInCatalogWindow(futureEvent(72 * 60 * 60_000, now), now), true);
  assert.equal(worker.eventInCatalogWindow(futureEvent(72 * 60 * 60_000 + 1, now), now), false);
  assert.equal(worker.catalogPageEntirelyAfterHorizon([futureEvent(80 * 60 * 60_000, now)], now), true);
  assert.equal(worker.catalogPageEntirelyAfterHorizon([
    futureEvent(30 * 60_000, now),
    futureEvent(80 * 60 * 60_000, now)
  ], now), false);
});

test("book de duas camadas fresco dispensa o segundo GET de confirmação", () => {
  assert.equal(worker.quoteFreshEnough({
    event: {},
    quote: { marketId: "m1" },
    quoteDepth: 2,
    scannedAt: 1_000
  }, 2_000), true);
  assert.equal(worker.quoteFreshEnough({
    event: {},
    quote: { marketId: "m1" },
    quoteDepth: 1,
    scannedAt: 1_000
  }, 2_000), false);
  assert.equal(worker.quoteFreshEnough({
    event: {},
    quote: { marketId: "m1" },
    quoteDepth: 2,
    scannedAt: 1_000
  }, 3_000), false);
});

test("backlog inicial reserva vagas para medium/slow", () => {
  const now = 2_000_000_000_000;
  const state = new Map();
  const fresh = Array.from({ length: 8 }, (_, index) => queueItem(`new-${index}`, 40 + index, now));
  const medium = queueItem("medium-due", 50, now);
  worker.syncLiquidityQueueState([...fresh, medium], state, now);
  state.set(worker.liquidityQueueKey(medium), {
    ...state.get(worker.liquidityQueueKey(medium)),
    sampled: true,
    tier: "medium",
    nextReadAt: now - 1,
    lastReadAt: now - 5_000
  });
  const plan = worker.planLiquidityQueueReads(
    [...fresh, medium],
    { initialBookBatchSize: 6, slowBookBatchSize: 6, initialScanIntervalMs: 1_000 },
    state,
    now
  );
  assert.equal(plan.initialItems.length, 6);
  assert.equal(plan.mediumItems.length, 1);
  assert.ok(plan.selected.some((item) => item.event.id === "medium-due"));
});
