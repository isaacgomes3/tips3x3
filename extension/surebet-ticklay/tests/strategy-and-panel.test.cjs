const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const originalRoot = path.resolve(root, "..", "surebet-matchbook");

global.self = global;
require(path.join(root, "worker.js"));
require(path.join(root, "content", "mexchange.js"));
require(path.join(root, "content", "session-ack.js"));

const worker = global.__SUREBET_TICKLAY_TEST__;
const mexchange = global.__BA_MEXCHANGE__;
const sessionAck = global.__SUREBET_TICKLAY_SESSION_ACK__;

function source(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function queueQuote(liquidities, odds = [3.3, 3.4, 3.5]) {
  const names = ["home", "draw", "away"];
  return {
    marketId: "market-1",
    ...Object.fromEntries(names.map((name, index) => [name, {
      result: name,
      name,
      runnerId: name,
      odds: odds[index],
      liquidity: liquidities[index],
      availableLiquidity: liquidities[index],
      levels: [{ odds: odds[index], liquidity: liquidities[index] }]
    }]))
  };
}

function quoteWithLowerLevels(
  l1Liquidities = [100, 100, 100],
  l1Odds = [3.3, 3.4, 3.5],
  lowerLiquidities = l1Liquidities.map((liquidity) => Number(liquidity) * 2),
  lowerOdds = [3.25, 3.35, 3.45]
) {
  const quote = queueQuote(l1Liquidities, l1Odds);
  for (const [index, name] of ["home", "draw", "away"].entries()) {
    quote[name].levels.push({ odds: lowerOdds[index], liquidity: lowerLiquidities[index] });
  }
  return quote;
}

function entryGateBatch(id, odds = [3.3, 3.4, 3.5], overrides = {}) {
  const runners = ["home", "draw", "away"];
  const value = {
    id,
    key: `event-1:match-odds:${odds.map((odd) => Number(odd).toFixed(2)).join("-")}`,
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    eventName: "Casa vs Fora",
    marketId: "market-1",
    kind: "match-odds",
    state: "accepted",
    revision: 1,
    bookFingerprint: `book-${id}`,
    submittedAt: Date.now(),
    requiresExactConfirmation: true,
    mutation: { kind: "entry-post", phase: "accepted" },
    legs: runners.map((runnerId, index) => ({
      runnerId,
      side: "back",
      ownerCustomerRef: id,
      offerId: `${id}-offer-${index}`,
      betId: `${id}-bet-${index}`,
      odds: odds[index],
      stake: 10,
      matched: false,
      matchedStake: 0,
      remainingStake: 10,
      offerState: "open"
    }))
  };
  value.mutation.payloadProof = {
    customerRef: id,
    offers: value.legs.map((leg) => ({ runnerId: leg.runnerId, odds: leg.odds, stake: leg.stake }))
  };
  return { ...value, ...overrides };
}

function entryGateOffer(batch, index, state = "matched", matchedStake = 10, remaining = null) {
  const leg = batch.legs[index];
  return {
    id: leg.offerId,
    "bet-id": leg.betId,
    "customer-ref": leg.ownerCustomerRef,
    "event-id": batch.eventId,
    "market-id": batch.marketId,
    "runner-id": leg.runnerId,
    side: "back",
    status: state,
    odds: leg.odds,
    stake: leg.stake,
    remaining: remaining ?? (state === "matched" ? 0 : Math.max(0, leg.stake - matchedStake)),
    "stake-matched": matchedStake,
    "avg-decimal-odds-matched": leg.odds
  };
}

test("manifesto identifica a extensão separada Surebet Ticklay", () => {
  const manifest = JSON.parse(source("manifest.json"));
  const config = source("config.js");
  const background = source("background.js");

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, "Surebet Ticklay");
  assert.equal(manifest.version, "2.0.17");
  assert.equal(manifest.action.default_title, "Surebet Ticklay");
  assert.equal(manifest.description, "Surebet Ticklay para Match Odds pré-live.");
  assert.doesNotMatch(manifest.description, /ROI|\d+% da L1/);
  assert.match(config, /SUREBET_TICKLAY_CONFIG/);
  assert.match(config, /venue:\s*"ticklay"/);
  assert.match(config, /product:\s*"surebet-ticklay"/);
  assert.match(config, /appName:\s*"Surebet Ticklay"/);
  assert.match(config, /api:\s*"https:\/\/ticklay\.com\/api\/ticklay"/);
  assert.match(background, /SUREBET_TICKLAY_CONFIG/);

  const referencedFiles = [
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((entry) => [...(entry.js || []), ...(entry.css || [])]),
    ...manifest.web_accessible_resources.flatMap((entry) => entry.resources || []),
    ...Object.values(manifest.action.default_icon || {}),
    ...Object.values(manifest.icons || {})
  ];
  for (const relativePath of referencedFiles) {
    assert.equal(fs.existsSync(path.join(root, relativePath)), true, `${relativePath} precisa existir`);
  }
});

test("pacote usa somente identidade, hosts e rota de mercado do Ticklay", () => {
  const manifest = JSON.parse(source("manifest.json"));
  const workerSource = source("worker.js");
  const client = source(path.join("content", "mexchange.js"));
  const panel = source(path.join("content", "panel.js"));
  const textFiles = [
    "background.js",
    "config.js",
    "manifest.json",
    "README.txt",
    "worker.js",
    path.join("content", "inject.css"),
    path.join("content", "mexchange.js"),
    path.join("content", "panel.js"),
    path.join("content", "session-ack.js")
  ];

  assert.deepEqual(manifest.host_permissions.filter((host) => /ticklay\.com/.test(host)), [
    "https://ticklay.com/*",
    "https://www.ticklay.com/*",
    "https://exchange-api.ticklay.com/*"
  ]);
  assert.equal(manifest.content_scripts.length, 2);
  const sessionScript = manifest.content_scripts.find((entry) => entry.js?.includes("content/session-ack.js"));
  const panelScript = manifest.content_scripts.find((entry) => entry.js?.includes("content/panel.js"));
  assert.equal(sessionScript?.all_frames, true);
  assert.equal(panelScript?.all_frames, false);
  assert.match(workerSource, /Origin:\s*"https:\/\/ticklay\.com"/);
  assert.match(workerSource, /Referer:\s*"https:\/\/ticklay\.com\//);
  assert.match(workerSource, /ticklay\\\.com/);
  assert.doesNotMatch(workerSource, /matchbook\\\.bet\\\.br/);
  assert.match(workerSource, /chrome\.tabs\.query\(\{\}\)/);
  assert.match(client, /return "https:\/\/ticklay\.com\/api\/ticklay"/);
  assert.equal(mexchange.siteKind("https://www.ticklay.com/exchange/soccer/1"), "ticklay");
  assert.equal(mexchange.apiBase("https://www.ticklay.com"), "https://ticklay.com/api/ticklay");
  assert.equal(mexchange.exchangeApiBase(), "https://exchange-api.ticklay.com/api");
  assert.match(client, /const base = exchangeApiBase\(\)/);
  assert.doesNotMatch(client, /apiBase\(pageUrl, forceKind\);\s*const first = await getJson\(\s*`\$\{base\}\/events\//);
  assert.match(panel, /https:\/\/ticklay\.com\/exchange\?evento=\$\{encodeURIComponent\(eventId\)\}/);
  for (const file of textFiles) assert.doesNotMatch(source(file), /betespecial/i, file);
});

test("estratégia fixa aceita lucro líquido acima de zero e usa a capacidade integral das L1", () => {
  const workerSource = source("worker.js");
  const panel = source(path.join("content", "panel.js"));
  const readme = source("README.txt");

  assert.match(workerSource, /const ENTRY_DISCOVERY_PRICE_DEPTH = 1;/);
  assert.match(workerSource, /const ENTRY_EXECUTION_PRICE_DEPTH = 1;/);
  assert.match(workerSource, /const ENTRY_CONFIRMATION_PRICE_DEPTH = 1;/);
  assert.match(workerSource, /const PROTECTION_PRICE_DEPTH = 1;/);
  assert.match(workerSource, /const MAX_BOOK_PRICE_DEPTH = 1;/);
  assert.doesNotMatch(workerSource, /LOWEST_L1_USABLE_RATIO|L2_USABLE_RATIO|ENTRY_L2_MAX_GAP_TICKS/);
  assert.match(workerSource, /minRoi:\s*0\b/);
  assert.match(panel, /minRoi:\s*0\b/);
  assert.doesNotMatch(panel, /smb-variant|ROI líquido ≥ 0,0001% · uso máximo de \d+% da L1/);
  assert.match(panel, /icons\/icon48\.png/);
  assert.equal(fs.existsSync(path.join(root, "icons", "icon16.png")), true);
  assert.equal(fs.existsSync(path.join(root, "icons", "icon48.png")), true);
  assert.equal(fs.existsSync(path.join(root, "icons", "icon128.png")), true);
  assert.match(readme, /ROI líquido estritamente acima de 0%/);
  assert.match(readme, /maior lote de retorno equalizado/);
  assert.match(readme, /nenhuma seleção recebe redutor de 70%, 35%/);
  assert.match(readme, /todas as leituras de entrada usam exclusivamente a melhor odd \(L1\)/);
  assert.doesNotMatch(workerSource, /const L1_USABLE_RATIO/);
});

test("comissão da conta Matchbook aceita percentual e fração", () => {
  assert.equal(worker.normalizeAccountCommission(4.5), 4.5);
  assert.equal(worker.normalizeAccountCommission(0.045), 4.5);
  assert.equal(worker.normalizeAccountCommission(0), 0);
  assert.equal(worker.normalizeAccountCommission(40), 2);
});

test("liquidez visível trunca em centavos e toda entrada relê o book antes do POST", () => {
  assert.equal(worker.visibleL1Liquidity(1.999), 1.99);
  assert.equal(worker.ENTRY_DISPATCH_MAX_AGE_MS, 1_250);
  assert.ok(worker.ENTRY_DISPATCH_MAX_AGE_MS >= 1_000 && worker.ENTRY_DISPATCH_MAX_AGE_MS <= 1_500);
  assert.equal(worker.entryRequiresFinalBookReread, undefined);
  assert.equal(worker.usableL1, undefined);
  assert.equal(worker.usableL2, undefined);
  const workerSource = source("worker.js");
  assert.match(workerSource, /readFinalEntryBookOnce\(config, sharedOrderLock, candidate\.eventId, candidate\.kind, marketId\)/);
  assert.match(workerSource, /dispatchAgeMs > ENTRY_DISPATCH_MAX_AGE_MS/);
});

test("saldo Ticklay aceita somente USD", async () => {
  const cases = [
    ["USD 1.848,80", 1848.8],
    ["1.848,80 USD", 1848.8],
    ["USD1.848,80", 1848.8],
    ["1.848,80USD", 1848.8],
    ["USD\u00a01,848.80", 1848.8],
    ["1,848.80\u00a0USD", 1848.8],
    ["Saldo disponível USD 506,63", 506.63],
    ["Saldo disponível 506,63 USD", 506.63]
  ];
  for (const [text, expected] of cases) {
    assert.equal(worker.parseMatchbookBalanceText(text), expected, text);
    assert.equal(mexchange.parseUsdCurrencyText(text), expected, text);
  }
  assert.equal(worker.parseMatchbookBalanceText("AVAILABLE $1,848.80"), 1848.8);
  assert.equal(worker.parseMatchbookBalanceText("98,25 USD"), 98.25);
  assert.equal(worker.parseMatchbookBalanceText("USD 98,25"), 98.25);
  assert.equal(mexchange.parseUsdCurrencyText("98,25 USD"), 98.25);
  assert.equal(worker.parseMatchbookBalanceText("1.848,80"), null);
  assert.equal(mexchange.parseUsdCurrencyText("1.848,80"), null);

  const node = {
    textContent: "1.848,80 USD",
    getAttribute: () => null
  };
  const scraped = mexchange.scrapeBalanceFromDom({
    body: {
      querySelectorAll: () => [node],
      innerText: "Saldo disponível 1.848,80 USD"
    }
  });
  assert.equal(scraped?.balance, 1848.8);

  const previousGlobals = {
    chrome: global.chrome,
    document: global.document,
    getComputedStyle: global.getComputedStyle,
    innerWidth: global.innerWidth
  };
  const balanceElement = {
    textContent: "1.848,80 USD",
    className: "account-balance",
    id: "",
    parentElement: { className: "header" },
    closest: () => null,
    getBoundingClientRect: () => ({ width: 120, height: 20, top: 10, right: 1180 })
  };
  const headerRoot = { querySelectorAll: () => [balanceElement] };
  try {
    global.innerWidth = 1200;
    global.document = {
      querySelectorAll: () => [headerRoot],
      elementsFromPoint: () => []
    };
    global.getComputedStyle = () => ({ display: "block", visibility: "visible", opacity: "1" });
    global.chrome = {
      scripting: {
        executeScript: async ({ func }) => [{ result: func() }]
      }
    };
    const header = await worker.readMatchbookHeaderBalance(7);
    assert.equal(header?.balance, 1848.8);
  } finally {
    for (const [name, value] of Object.entries(previousGlobals)) {
      if (value === undefined) delete global[name];
      else global[name] = value;
    }
  }
});

test("qualquer ROI teórico líquido estritamente acima de zero entra na fila", () => {
  const settings = { commission: 4.5, minRoi: 0, preliveBankPct: 100 };
  const zero = worker.calculateLiquidityQueueMetrics(
    queueQuote([100, 100, 100], [3, 3, 3]),
    settings,
    100_000
  );
  const positive = worker.calculateLiquidityQueueMetrics(
    queueQuote([100, 100, 100], [3, 3, 3.000000001]),
    settings,
    100_000
  );

  assert.equal(zero.netRoi, 0);
  assert.equal(zero.isOpportunity, false);
  assert.ok(positive.netRoi > 0);
  assert.equal(positive.isOpportunity, true);
});

test("ROI negativo continua fora mesmo com testMode antigo no settings", () => {
  const quote = queueQuote([100, 100, 100], [1.94, 3.75, 4.5]);
  const normal = worker.calculateLiquidityQueueMetrics(
    quote,
    { commission: 4.5, minRoi: 0, preliveBankPct: 100 },
    100_000
  );
  const leftoverTestMode = worker.calculateLiquidityQueueMetrics(
    quote,
    { commission: 4.5, minRoi: -0.5, testMode: true, preliveBankPct: 100 },
    100_000
  );

  assert.ok(normal.netRoi < 0);
  assert.equal(normal.isOpportunity, false);
  assert.ok(leftoverTestMode.netRoi < 0);
  assert.equal(leftoverTestMode.isOpportunity, false);
  assert.equal(worker.calculateOrder(quote, 100_000, {}, {
    commission: 4.5,
    minRoi: -0.5,
    testMode: true,
    preliveBankPct: 100
  }).ok, false);
  assert.equal(worker.calculateOrder(quote, 100_000, {}, {
    commission: 4.5,
    minRoi: 0,
    preliveBankPct: 100
  }).ok, false);
});

test("gate final exige ao menos um centavo líquido depois da comissão", () => {
  const legsAt = (odds) => ["home", "draw", "away"].map((runnerId) => ({
    runnerId,
    odds,
    stake: 10_000
  }));
  const settings = { commission: 4.5, minRoi: 0 };
  const zeroAfterCommission = worker.fixedOrderEconomics(legsAt(3.000002), settings.commission);
  const positiveAfterCommission = worker.fixedOrderEconomics(legsAt(3.000003), settings.commission);

  assert.equal(zeroAfterCommission.netProfit, 0);
  assert.equal(worker.applyBatchCentSignature({ legs: legsAt(3.000002) }, 1, settings).ok, false);
  assert.equal(positiveAfterCommission.netProfit, 0.01);
  assert.ok(positiveAfterCommission.roiRaw > 0);
  assert.equal(worker.applyBatchCentSignature({ legs: legsAt(3.000003) }, 1, settings).ok, true);
});

test("economia monetária preserva centavos exatos apesar do ponto flutuante", () => {
  const legsAt = (odds) => ["home", "draw", "away"].map((runnerId) => ({
    runnerId,
    odds,
    stake: 1
  }));

  const oneCent = worker.fixedOrderEconomics(legsAt(3.01), 0);
  assert.equal(oneCent.totalStake, 3);
  assert.equal(oneCent.grossProfit, 0.01);
  assert.equal(oneCent.netProfit, 0.01);
  assert.ok(Math.abs(oneCent.roiRaw - 1 / 3) < 1e-12);
  assert.equal(oneCent.roi, 0.33);
  assert.deepEqual(
    worker.fixedOrderEconomics(legsAt(3.3), 0),
    { totalStake: 3, grossProfit: 0.3, netProfit: 0.3, roiRaw: 10, roi: 10 }
  );
});

test("proteção reconhece ROI teórico positivo sem depender de lote fictício", () => {
  const settings = { commission: 4.5 };

  assert.equal(worker.triangleStillSurebet(queueQuote([100, 100, 100], [3, 3, 3]), settings), false);
  assert.equal(
    worker.triangleStillSurebet(queueQuote([100, 100, 100], [3, 3, 3.0001]), settings),
    true
  );
});

test("surebet L1 entra diretamente na fila rápida e continua sendo relida em depth 1", () => {
  const workerSource = source("worker.js");
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const config = {
    hotScanMinIntervalMs: 100,
    hotScanMaxIntervalMs: 250,
    mediumLiquidityScanIntervalMs: 2_000,
    slowLiquidityScanIntervalMs: 12_000
  };
  const item = {
    event: { id: "event-l1", name: "Casa x Fora" },
    phase: { kind: "prelive", leadMs: 60_000 },
    marketIdHint: ""
  };
  const state = new Map();
  worker.syncLiquidityQueueState([item], state, 1_000);

  const discovery = worker.recordLiquidityQueueSample(
    item,
    queueQuote([100, 100, 100]),
    settings,
    100_000,
    config,
    state,
    1_000,
    "",
    false,
    1
  );
  assert.equal(discovery.tier, "fast");
  assert.equal(discovery.isOpportunity, true);
  assert.equal(discovery.intervalMs, 100);
  assert.equal(discovery.confirmedPriceDepth, 1);
  assert.equal(Object.hasOwn(discovery, "requiresL2Confirmation"), false);
  assert.equal(Object.hasOwn(discovery, "l2Eligible"), false);

  assert.equal(worker.planLiquidityQueueReads, undefined);
  assert.equal(worker.summarizeLiquidityQueue, undefined);
  assert.equal(worker.nextLiquidityQueueDelay, undefined);
  assert.equal(worker.liquidityQueueConfirmationKeys, undefined);
  assert.equal(state.size, 1);
  assert.match(workerSource, /triageCatalogBooks\(/);
  assert.match(workerSource, /triage\.candidates/);
  assert.match(workerSource, /opportunity\.liquidityQueueItem = item\.sourceItem/);
  assert.match(workerSource, /candidate\.liquidityQueueItem \|\|/);
});

test("ordem usa o maior lote equalizado coberto pelo saldo e pelas três L1", () => {
  const order = worker.calculateOrder(
    queueQuote([100, 100, 100]),
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  );

  assert.equal(order.ok, true);
  assert.equal(order.entrySequence, 1);
  assert.equal(order.limitingRunnerId, "home");
  assert.deepEqual(order.legs.map((leg) => leg.usableLiquidity), [100, 100, 100]);
  assert.deepEqual(order.legs.map((leg) => leg.l1LimitRatio), [1, 1, 1]);
  assert.deepEqual(order.legs.map((leg) => leg.l1Anchor), [false, false, false]);
  assert.deepEqual(order.legs.map((leg) => leg.stake), [99.99, 97.05, 94.28]);
  assert.equal(order.totalStake, 291.32);
  for (const leg of order.legs) {
    assert.ok(leg.stake <= leg.usableLiquidity + 1e-9);
    assert.equal(Object.hasOwn(leg, "l2Odds"), false);
    assert.equal(Object.hasOwn(leg, "l2Liquidity"), false);
    assert.equal(Object.hasOwn(leg, "l2UsableLiquidity"), false);
    assert.equal(Object.hasOwn(leg, "l2GapTicks"), false);
  }

  const bankLimited = worker.calculateOrder(
    queueQuote([100, 100, 100]),
    100,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  );
  assert.deepEqual(bankLimited.legs.map((leg) => leg.stake), [34.32, 33.31, 32.36]);
  assert.equal(bankLimited.totalStake, 99.99);

  const followup = worker.calculateOrder(
    queueQuote([100, 100, 100]),
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 },
    2
  );
  assert.equal(followup.entrySequence, 2);
  assert.deepEqual(followup.legs.map((leg) => leg.usableLiquidity), [100, 100, 100]);
  assert.deepEqual(followup.legs.map((leg) => leg.stake), order.legs.map((leg) => leg.stake));
  assert.equal(followup.totalStake, order.totalStake);
});

test("capacidade proporcional, e não a menor L1 bruta, define o lote máximo", () => {
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const order = worker.calculateOrder(
    queueQuote([400, 300, 100], [2, 3, 10]),
    100_000,
    { kind: "prelive" },
    settings
  );
  assert.equal(order.ok, true);
  assert.equal(order.limitingRunnerId, "home");
  assert.equal(order.legs[2].runnerId, "away");
  assert.equal(order.legs[2].liquidity, 100, "away possui a menor L1 bruta");
  assert.deepEqual(order.legs.map((leg) => leg.stake), [399.99, 266.66, 79.99]);
  assert.deepEqual(order.legs.map((leg) => leg.usableLiquidity), [400, 300, 100]);
  assert.ok(order.legs.every((leg) => leg.stake <= worker.visibleL1Liquidity(leg.liquidity) + 1e-9));

  const followup = worker.calculateOrder(
    queueQuote([400, 300, 100], [2, 3, 10]),
    100_000,
    { kind: "prelive" },
    settings,
    2
  );
  assert.deepEqual(followup.legs.map((leg) => leg.stake), order.legs.map((leg) => leg.stake));
  assert.ok(followup.legs.every((leg) => leg.stake <= worker.visibleL1Liquidity(leg.liquidity) + 1e-9));
});

test("triagem usa a capacidade integral e não reduz lotes seguintes", () => {
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const viable = worker.calculateLiquidityQueueMetrics(
    queueQuote([400, 300, 100], [2, 3, 10]),
    settings,
    100_000
  );
  assert.equal(viable.isOpportunity, true);
  assert.equal(viable.limitingRunnerId, "home");
  assert.equal(viable.entrySequence, 1);
  assert.equal(viable.limitingLiquidity, 400);
  assert.equal(viable.executableCapacity, 746.66);

  const followup = worker.calculateLiquidityQueueMetrics(
    queueQuote([400, 300, 100], [2, 3, 10]),
    settings,
    100_000,
    1,
    2
  );
  assert.equal(followup.isOpportunity, true);
  assert.equal(followup.entrySequence, 2);
  assert.equal(followup.limitingLiquidity, 400);
  assert.equal(followup.executableCapacity, viable.executableCapacity);

  const bankLimited = worker.calculateLiquidityQueueMetrics(
    queueQuote([400, 300, 100], [2, 3, 10]),
    settings,
    100
  );
  assert.equal(bankLimited.isOpportunity, true);
  assert.equal(bankLimited.requestedBudget, 100);
  assert.ok(bankLimited.executableCapacity > bankLimited.requestedBudget);
});

test("lotes com a mesma base redistribuem centavos sem reduzir o total", () => {
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const order = worker.calculateOrder(queueQuote([100, 100, 100]), 100_000, { kind: "prelive" }, settings);
  const base = {
    id: "batch-signature",
    key: "event-1:market-1:match-odds::3.30-3.40-3.50",
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    marketId: "market-1",
    kind: "match-odds",
    legs: order.legs,
    totalStake: order.totalStake,
    netProfit: order.netProfit,
    roi: order.roi
  };

  const first = worker.applyBatchCentSignature(base, 1, settings);
  const second = worker.applyBatchCentSignature(base, 2, settings);
  const usedByRunner = new Map(first.batch.legs.map((leg, index) => [
    leg.runnerId,
    new Set([
      Math.round(Number(leg.stake) * 100),
      Math.round(Number(second.batch.legs[index].stake) * 100)
    ])
  ]));
  const third = worker.findBatchCentSignature(base, 3, settings, usedByRunner);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(third.ok, true);
  assert.deepEqual(first.batch.legs.map((leg) => leg.stake), order.legs.map((leg) => leg.stake));
  assert.equal(second.batch.totalStake, order.totalStake);
  assert.equal(third.batch.totalStake, order.totalStake);
  assert.equal(second.batch.legs.reduce((sum, leg) => sum + leg.centSignatureDeltaCents, 0), 0);
  assert.equal(third.batch.legs.reduce((sum, leg) => sum + leg.centSignatureDeltaCents, 0), 0);
  assert.ok(second.batch.legs.every((leg) => leg.centSignatureDeltaCents !== 0));
  assert.ok(third.batch.legs.every((leg) => leg.centSignatureDeltaCents !== 0));
  for (let index = 0; index < 3; index++) {
    assert.equal(new Set([
      first.batch.legs[index].stake,
      second.batch.legs[index].stake,
      third.batch.legs[index].stake
    ]).size, 3);
  }
  for (const signed of [first.batch, second.batch, third.batch]) {
    const economics = worker.fixedOrderEconomics(signed.legs, settings.commission);
    assert.equal(signed.totalStake, economics.totalStake);
    assert.equal(signed.netProfit, economics.netProfit);
    assert.equal(signed.roi, economics.roi);
    assert.ok(signed.netProfit > 0);
    assert.ok(signed.roi >= settings.minRoi);
    assert.ok(signed.legs.every((leg) => leg.stake >= 1));
    assert.ok(signed.legs.every((leg) => leg.stake <= leg.usableLiquidity + 1e-9));
  }

  const collisionStake = Math.round(second.batch.legs[0].stake * 100);
  const collisionSafe = worker.findBatchCentSignature(
    base,
    2,
    settings,
    new Map([["home", new Set([collisionStake])]])
  );
  assert.equal(collisionSafe.ok, true);
  assert.equal(collisionSafe.batch.totalStake, order.totalStake);
  assert.notEqual(Math.round(collisionSafe.batch.legs[0].stake * 100), collisionStake);

  const unsafe = worker.applyBatchCentSignature({ ...base, legs: base.legs.map((leg) => ({ ...leg, stake: 1 })) }, 2, settings);
  assert.equal(unsafe.ok, false);
  assert.match(unsafe.reason, /abaixo do mínimo/);

  const fullyCapped = worker.calculateOrder(
    queueQuote([100, 100, 100], [3.3, 3.3, 3.3]),
    100_000,
    { kind: "prelive" },
    settings,
    2
  );
  assert.equal(fullyCapped.ok, true);
  assert.deepEqual(fullyCapped.legs.map((leg) => leg.stake), [100, 100, 100]);
  const cannotKeepMaximum = worker.applyBatchCentSignature({
    ...base,
    legs: fullyCapped.legs,
    totalStake: fullyCapped.totalStake
  }, 2, settings);
  assert.equal(cannotKeepMaximum.ok, false);
  assert.match(cannotKeepMaximum.reason, /preserve lote máximo/);

  const minimumLegCanGrow = worker.findBatchCentSignature({
    ...base,
    legs: [
      { runnerId: "home", odds: 30, stake: 1, usableLiquidity: 5 },
      { runnerId: "draw", odds: 3, stake: 10, usableLiquidity: 20 },
      { runnerId: "away", odds: 3, stake: 10, usableLiquidity: 20 }
    ],
    totalStake: 21
  }, 2, settings, new Map());
  assert.equal(minimumLegCanGrow.ok, true);
  assert.equal(minimumLegCanGrow.batch.totalStake, 21);
  assert.ok(minimumLegCanGrow.batch.legs[0].stake > 1);
});

test("payload e prova usam exatamente as stakes assinadas", () => {
  const settings = { commission: 4.5, minRoi: 0.0001 };
  const signed = worker.applyBatchCentSignature({
    id: "batch-payload",
    eventId: "event-1",
    marketId: "market-1",
    legs: [
      { runnerId: "home", odds: 3.3, stake: 10 },
      { runnerId: "draw", odds: 3.4, stake: 10 },
      { runnerId: "away", odds: 3.5, stake: 10 }
    ]
  }, 2, settings);
  const payload = worker.buildEntryPayload(signed.batch);
  const proof = worker.entryPayloadProof(payload);
  assert.deepEqual(payload.offers.map((offer) => offer.stake), signed.batch.legs.map((leg) => leg.stake));
  assert.deepEqual(proof.offers.map((offer) => offer.stake), signed.batch.legs.map((leg) => leg.stake));
  assert.equal(signed.batch.totalStake, 30);
  assert.equal(signed.batch.legs.reduce((sum, leg) => sum + leg.centSignatureDeltaCents, 0), 0);
  assert.equal(proof.customerRef, signed.batch.id);
});

test("POST Ticklay só conta a ordem quando a exchange confirma o envio", () => {
  const offer = {
    eventId: "event-1",
    marketId: "market-1",
    runnerId: "home",
    side: "back",
    odds: 3.3,
    stake: 1,
    keepInPlay: false
  };
  const submitted = worker.ticklayPlacementFromResponse(offer, {
    intent: { state: "submitted", offerIds: ["off-1"] }
  });
  const matched = worker.ticklayPlacementFromResponse(offer, {
    intent: { state: "matched", offerIds: ["off-2"] }
  });
  const rejected = worker.ticklayPlacementFromResponse(offer, {
    intent: { state: "rejected", offerIds: ["off-3"] },
    message: "Aposta recusada pela exchange."
  });
  const unconfirmed = worker.ticklayPlacementFromResponse(offer, {
    intent: { state: "open", offerIds: [] }
  });

  assert.equal(submitted.ok, true);
  assert.equal(submitted.offers[0].id, "off-1");
  assert.equal(matched.ok, true);
  assert.equal(matched.offers[0].id, "off-2");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.definite, true);
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.definite, false);

  const workerSource = source("worker.js");
  const post = workerSource.slice(
    workerSource.indexOf("async function postOffersOnce"),
    workerSource.indexOf("async function updateOfferOnce")
  );
  assert.match(post, /method:\s*"POST"/);
  assert.match(post, /request\(url/);
  assert.match(post, /Promise\.allSettled/);
  assert.match(post, /ticklayPlacementFromResponse\(offer, result\.body\)/);
  assert.match(post, /endpointUrl\(config, "\/offers"\)/);
  assert.match(post, /x-ticklay-intent/);
  assert.match(source("config.js"), /https:\/\/ticklay\.com\/api\/ticklay/);
  assert.doesNotMatch(post, /betslip|boletim|input\.value/);
});

test("níveis inferiores ausentes ou rasos não alteram a ordem calculada pela L1", () => {
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const baseline = worker.calculateOrder(queueQuote([100, 100, 100]), 100_000, { kind: "prelive" }, settings);
  const deep = worker.calculateOrder(
    quoteWithLowerLevels([100, 100, 100], [3.3, 3.4, 3.5], [10_000, 20_000, 30_000]),
    100_000,
    { kind: "prelive" },
    settings
  );
  const shallow = worker.calculateOrder(
    quoteWithLowerLevels([100, 100, 100], [3.3, 3.4, 3.5], [200, 1, 200]),
    100_000,
    { kind: "prelive" },
    settings
  );

  assert.equal(baseline.ok, true);
  assert.equal(deep.ok, true);
  assert.equal(shallow.ok, true);
  assert.deepEqual(deep.legs.map((leg) => leg.stake), baseline.legs.map((leg) => leg.stake));
  assert.deepEqual(shallow.legs.map((leg) => leg.stake), baseline.legs.map((leg) => leg.stake));
  assert.deepEqual(deep.legs.map((leg) => leg.odds), baseline.legs.map((leg) => leg.odds));
});

test("distância e volume dos níveis inferiores são ignorados", () => {
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const baseline = worker.calculateOrder(queueQuote([100, 100, 100]), 100_000, { kind: "prelive" }, settings);
  const distant = worker.calculateOrder(
    quoteWithLowerLevels([100, 100, 100], [3.3, 3.4, 3.5], [1, 1, 1], [2.0, 2.1, 2.2]),
    100_000,
    { kind: "prelive" },
    settings
  );
  const extra = quoteWithLowerLevels([100, 100, 100], [3.3, 3.4, 3.5], [1, 1, 1]);
  extra.home.levels.push({ odds: 1.5, liquidity: 100_000 });
  const withExtra = worker.calculateOrder(extra, 100_000, { kind: "prelive" }, settings);

  assert.equal(distant.ok, true);
  assert.equal(withExtra.ok, true);
  assert.deepEqual(distant.legs.map((leg) => leg.stake), baseline.legs.map((leg) => leg.stake));
  assert.deepEqual(withExtra.legs.map((leg) => leg.stake), baseline.legs.map((leg) => leg.stake));
});

test("níveis duplicados na melhor odd são agrupados antes do cálculo da capacidade integral", () => {
  const quote = queueQuote([100, 100, 100]);
  quote.home.levels = [
    { odds: 3.3, liquidity: 40 },
    { odds: 3.3, liquidity: 60 },
    { odds: 3.25, liquidity: 200 }
  ];
  const order = worker.calculateOrder(
    quote,
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  );

  assert.equal(order.ok, true);
  assert.equal(order.legs[0].topLiquidity, 100);
  assert.equal(order.legs[0].usableLiquidity, 100);
  assert.equal(order.legs[0].odds, 3.3);
});

test("odd L1 válida de 1,01 permanece elegível quando o triângulo e a liquidez permitem", () => {
  const levels = worker.normalizedBackLevels({
    levels: [{ odds: 1.01, liquidity: 2_000 }]
  });
  assert.deepEqual(levels.map((level) => level.odds), [1.01]);

  const quote = worker.extractMarketQuote({
    markets: [{
      id: "market-low",
      "name-original": "Match Odds",
      runners: ["Casa", "Draw", "Fora"].map((name, index) => ({
        id: `runner-${index}`,
        name,
        prices: [{ side: "back", odds: index === 0 ? 1.01 : 500, "available-amount": index === 0 ? 2_000 : 500 }]
      }))
    }]
  }, "match-odds");
  assert.deepEqual(quote.home.levels.map((level) => level.odds), [1.01]);
  assert.equal(worker.offerOdds({ odds: 1.01 }), 1.01);

  const l1Only = queueQuote([2_000, 3_000, 3_000], [1.01, 500, 500]);
  const floorL1 = worker.calculateLiquidityQueueMetrics(
    l1Only,
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 },
    100_000
  );
  assert.equal(floorL1.isOpportunity, true);
  assert.equal(worker.calculateOrder(
    l1Only,
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  ).ok, true);
});

test("validação final exige mesmas odds e cobertura integral das três stakes na L1", () => {
  const quote = queueQuote([100, 100, 100]);
  const order = worker.calculateOrder(
    quote,
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  );
  assert.equal(order.ok, true);
  assert.equal(worker.validateFinalEntryBook(
    quote,
    "market-1",
    order.legs
  ).ok, true);

  const liquidityDropped = structuredClone(quote);
  liquidityDropped.home.liquidity = 99;
  liquidityDropped.home.availableLiquidity = 99;
  liquidityDropped.home.levels[0].liquidity = 99;
  assert.match(worker.validateFinalEntryBook(
    liquidityDropped,
    "market-1",
    order.legs
  ).reason, /liquidez L1 caiu abaixo da stake/);

  const highSpread = queueQuote([400, 300, 100], [2, 3, 10]);
  const highSpreadOrder = worker.calculateOrder(
    highSpread,
    100_000,
    { kind: "prelive" },
    { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 }
  );
  assert.equal(highSpreadOrder.ok, true);
  assert.equal(highSpreadOrder.limitingRunnerId, "home");
  assert.equal(worker.validateFinalEntryBook(
    highSpread,
    "market-1",
    highSpreadOrder.legs
  ).ok, true);
  const otherL1Dropped = structuredClone(highSpread);
  otherL1Dropped.away.liquidity = 79;
  otherL1Dropped.away.availableLiquidity = 79;
  otherL1Dropped.away.levels[0].liquidity = 79;
  assert.match(
    worker.validateFinalEntryBook(
      otherL1Dropped,
      "market-1",
      highSpreadOrder.legs
    ).reason,
    /liquidez L1 caiu abaixo da stake/
  );

  const movedL1 = structuredClone(quote);
  movedL1.home.levels[0].odds = 3.2;
  movedL1.home.odds = 3.2;
  assert.match(worker.validateFinalEntryBook(
    movedL1,
    "market-1",
    order.legs
  ).reason, /odd L1 mudou/);

  const lowerLevelsChanged = quoteWithLowerLevels([100, 100, 100], [3.3, 3.4, 3.5], [1, 1, 1], [2, 2.1, 2.2]);
  assert.equal(worker.validateFinalEntryBook(
    lowerLevelsChanged,
    "market-1",
    order.legs
  ).ok, true);
  assert.match(worker.validateFinalEntryBook(quote, "outro-mercado", order.legs).reason, /mercado mudou/);
  const missingRunner = structuredClone(order.legs);
  missingRunner[0].runnerId = "";
  assert.match(worker.validateFinalEntryBook(quote, "market-1", missingRunner).reason, /runners distintos/);
});

test("somente sequência relê o book final e toda reserva valida seu número antes do POST", () => {
  const workerSource = source("worker.js");
  const scanSource = workerSource.slice(
    workerSource.indexOf("async function scan"),
    workerSource.indexOf("function sanitizeSettings")
  );
  const reserveSource = workerSource.slice(
    workerSource.indexOf("async function reserveBatch"),
    workerSource.indexOf("async function patchPersistedBatch")
  );

  const gateAt = scanSource.indexOf("await readEntryBatchGate");
  const walAt = scanSource.indexOf("const dispatching = await patchPersistedBatch");
  const dispatchStartedAt = scanSource.indexOf("const dispatchStartedAt = Date.now()");
  const finalBookAt = scanSource.indexOf("readFinalEntryBookOnce(config, sharedOrderLock", dispatchStartedAt);
  const validateAt = scanSource.indexOf("validateFinalEntryBook(", finalBookAt);
  const ageAt = scanSource.indexOf("dispatchAgeMs > ENTRY_DISPATCH_MAX_AGE_MS", validateAt);
  const postAt = scanSource.indexOf("return postOffersOnce");

  assert.ok(gateAt >= 0);
  assert.ok(walAt > gateAt);
  assert.ok(dispatchStartedAt > walAt);
  assert.ok(finalBookAt > dispatchStartedAt);
  assert.ok(validateAt > finalBookAt);
  assert.ok(ageAt > validateAt);
  assert.ok(postAt > ageAt);
  assert.match(scanSource, /O cálculo usa a leitura de detalhe deste ciclo enquanto ela couber na/);
  assert.doesNotMatch(scanSource, /pendingStateKeys|evaluateBookGuard/);
  assert.doesNotMatch(reserveSource, /bookGuards|evaluateBookGuard/);
  assert.match(reserveSource, /batchCentSequences/);
  assert.match(reserveSource, /plannedSequence/);
  assert.match(reserveSource, /batch\?\.entrySequence/);
  assert.match(scanSource, /entrySequence: calculation\.entrySequence/);
  assert.match(scanSource, /dispatchBook\.quote,\s*marketId,\s*batch\.legs/);
  assert.match(reserveSource, /state\.batches\[batch\.id\]/);
});

test("gate bloqueia lote anterior parcial ou ausente nas mesmas odds", () => {
  const prior = entryGateBatch("prior-same");
  const current = entryGateBatch("current-same");
  const partialOffers = [
    entryGateOffer(prior, 0),
    entryGateOffer(prior, 1),
    entryGateOffer(prior, 2, "partial", 10, 5)
  ];
  const partial = worker.evaluateEntryBatchGate({ [prior.id]: prior }, partialOffers, current);
  assert.equal(partial.ok, false);
  assert.equal(partial.batchId, prior.id);
  assert.match(partial.reason, /pendente nas mesmas odds/);

  prior.legs[2].matched = true;
  prior.legs[2].matchedStake = 10;
  prior.legs[2].remainingStake = 0;
  prior.legs[2].offerState = "matched";
  const missing = worker.evaluateEntryBatchGate(
    { [prior.id]: prior },
    partialOffers.slice(0, 2),
    current
  );
  assert.equal(missing.ok, false);
});

test("gate permite mesmas odds somente após 3/3 exato e permite odds realmente novas", () => {
  const prior = entryGateBatch("prior-complete");
  const sameOdds = entryGateBatch("current-complete");
  const matchedOffers = prior.legs.map((_leg, index) =>
    entryGateOffer(prior, index, "matched", 10)
  );
  assert.equal(
    worker.evaluateEntryBatchGate({ [prior.id]: prior }, matchedOffers, sameOdds).ok,
    true
  );

  const newOdds = entryGateBatch("current-new-odds", [3.3, 3.45, 3.5]);
  const partialOffers = [
    entryGateOffer(prior, 0),
    entryGateOffer(prior, 1),
    entryGateOffer(prior, 2, "partial", 5, 5)
  ];
  assert.equal(
    worker.evaluateEntryBatchGate({ [prior.id]: prior }, partialOffers, newOdds).ok,
    true
  );
});

test("gate aceita customer-ref omitido, mas rejeita customer-ref divergente", () => {
  const prior = entryGateBatch("prior-customer-ref");
  const current = entryGateBatch("current-customer-ref");
  const withoutRef = prior.legs.map((_leg, index) => {
    const offer = entryGateOffer(prior, index);
    delete offer["customer-ref"];
    return offer;
  });
  assert.equal(worker.evaluateEntryBatchGate({ [prior.id]: prior }, withoutRef, current).ok, true);

  const mismatched = prior.legs.map((_leg, index) => entryGateOffer(prior, index));
  mismatched[2]["customer-ref"] = "outro-lote";
  assert.equal(worker.evaluateEntryBatchGate({ [prior.id]: prior }, mismatched, current).ok, false);
  assert.equal(worker.strictExactOfferForLeg(mismatched, prior, prior.legs[2]).exact, null);

  const mismatchedAlias = prior.legs.map((_leg, index) => entryGateOffer(prior, index));
  delete mismatchedAlias[2]["customer-ref"];
  mismatchedAlias[2]["customer-reference"] = "outro-lote";
  assert.equal(worker.evaluateEntryBatchGate({ [prior.id]: prior }, mismatchedAlias, current).ok, false);
  assert.equal(worker.strictExactOfferForLeg(mismatchedAlias, prior, prior.legs[2]).exact, null);
});

test("gate assíncrono relê storage e ofertas em toda tentativa e falha fechado", async () => {
  const prior = entryGateBatch("prior-reread");
  const current = entryGateBatch("current-reread");
  const stored = { [prior.id]: prior, [current.id]: current };
  const offers = [
    entryGateOffer(prior, 0),
    entryGateOffer(prior, 1),
    entryGateOffer(prior, 2, "partial", 5, 5)
  ];
  let storageReads = 0;
  let offerReads = 0;
  const deps = {
    readBatches: async () => {
      storageReads += 1;
      return structuredClone(stored);
    },
    listOffersForBatches: async (_config, _token, batches, options) => {
      offerReads += 1;
      assert.deepEqual(Object.keys(batches), [prior.id]);
      assert.equal(options.originalOnly, true);
      return structuredClone(offers);
    }
  };

  assert.equal((await worker.readEntryBatchGate({}, "token", current, deps)).ok, false);
  assert.equal((await worker.readEntryBatchGate({}, "token", current, deps)).ok, false);
  assert.equal(storageReads, 4);
  assert.equal(offerReads, 2);

  await assert.rejects(
    worker.readEntryBatchGate({}, "token", current, {
      readBatches: async () => structuredClone(stored),
      listOffersForBatches: async () => { throw new Error("GET indisponível"); }
    }),
    /GET indisponível/
  );
});

test("gate bloqueia quando lote anterior muda durante a releitura", async () => {
  const prior = entryGateBatch("prior-revision");
  const current = entryGateBatch("current-revision");
  let read = 0;
  const decision = await worker.readEntryBatchGate({}, "token", current, {
    readBatches: async () => {
      read += 1;
      const value = structuredClone(prior);
      if (read > 1) value.revision += 1;
      return { [value.id]: value, [current.id]: current };
    },
    listOffersForBatches: async () => prior.legs.map((_leg, index) => entryGateOffer(prior, index))
  });
  assert.equal(decision.ok, false);
  assert.match(decision.reason, /mudaram durante a releitura/);
});

test("extração agrupa duplicatas da L1 e descarta níveis inferiores", () => {
  const runner = (id, name, base) => ({
    id,
    name,
    prices: [
      { side: "back", odds: base, "available-amount": 10 },
      { side: "back", odds: base, "available-amount": 5 },
      { side: "back", odds: base - 0.05, "available-amount": 20 },
      { side: "back", odds: base - 0.1, "available-amount": 10_000 },
      { side: "lay", odds: base + 0.05, "available-amount": 50 }
    ]
  });
  const quote = worker.extractMarketQuote({
    markets: [{
      id: "market-1",
      "name-original": "Match Odds",
      runners: [runner("home", "Casa", 3.3), runner("draw", "Draw", 3.4), runner("away", "Fora", 3.5)]
    }]
  }, "match-odds");

  assert.ok(quote);
  assert.deepEqual(quote.home.levels, [
    { odds: 3.3, liquidity: 15 }
  ]);
  assert.equal(quote.home.liquidity, 15);
  assert.equal(quote.home.availableLiquidity, 15);
});

test("GET final da API pública não bloqueia proteção e ainda precede WAL e o único POST", () => {
  const workerSource = source("worker.js");
  const mutationQueue = workerSource.indexOf("placed = await withExchangeMutationLock");
  const gate = workerSource.indexOf("await readEntryBatchGate", mutationQueue);
  const wal = workerSource.indexOf('phase: "dispatching"', gate);
  const dispatchStarted = workerSource.indexOf("const dispatchStartedAt = Date.now()", wal);
  const finalGet = workerSource.indexOf("readFinalEntryBookOnce(config, sharedOrderLock", dispatchStarted);
  const validate = workerSource.indexOf("validateFinalEntryBook(", finalGet);
  const ageCheck = workerSource.indexOf("dispatchAgeMs > ENTRY_DISPATCH_MAX_AGE_MS", validate);
  const post = workerSource.indexOf("return postOffersOnce(", ageCheck);
  const dispatch = workerSource.slice(mutationQueue, post + 320);

  assert.ok(mutationQueue > 0);
  assert.ok(gate > mutationQueue);
  assert.ok(wal > gate);
  assert.ok(dispatchStarted > wal);
  assert.ok(finalGet > dispatchStarted);
  assert.ok(validate > finalGet);
  assert.ok(ageCheck > validate);
  assert.ok(post > ageCheck);
  assert.match(dispatch, /validateFinalEntryBook/);
  assert.match(dispatch, /ENTRY_DISPATCH_MAX_AGE_MS/);
  assert.match(dispatch, /SHARED_ORDER_LOCK_TTL_MS - REQUEST_TIMEOUT_MS/);
  assert.match(dispatch, /evaluatePreliveEligibility\(\s*dispatchBook\.event/);
  assert.doesNotMatch(dispatch, /fetchInplayInfoStrict\(config, session\.token\)/);
  assert.match(dispatch, /notAfter:\s*postPrelive\.startAt\s*-\s*ENTRY_CUTOFF_LEAD_MS/);
  assert.equal((dispatch.match(/postOffersOnce/g) || []).length, 1);
});

test("fila de mutações executa proteção pendente antes de nova entrada", async () => {
  const events = [];
  let releaseActive;
  const active = worker.withExchangeMutationLock(async () => {
    events.push("active-start");
    await new Promise((resolve) => { releaseActive = resolve; });
    events.push("active-end");
  }, "entry");
  await new Promise((resolve) => setImmediate(resolve));

  const entry = worker.withExchangeMutationLock(async () => { events.push("entry"); }, "entry");
  const protection = worker.withExchangeMutationLock(async () => { events.push("protection"); }, "protection");
  releaseActive();
  await Promise.all([active, entry, protection]);

  assert.deepEqual(events, ["active-start", "active-end", "protection", "entry"]);
});

test("leitura final consulta depth 1 no mesmo frame autenticado", async () => {
  const previousChrome = global.chrome;
  let request = null;
  const runner = (id, name, odd) => ({
    id,
    name,
    prices: [
      { side: "back", odds: odd, "available-amount": 100 },
      { side: "back", odds: odd - 0.05, "available-amount": 100 }
    ]
  });
  const body = {
    markets: [{
      id: "market-1",
      "name-original": "Match Odds",
      runners: [runner("home", "Casa", 3.3), runner("draw", "Draw", 3.4), runner("away", "Fora", 3.5)]
    }]
  };
  global.chrome = {
    scripting: {
      executeScript: async (options) => {
        request = options;
        return [{ result: { reached: true, ok: true, status: 200, body } }];
      }
    }
  };
  try {
    const result = await worker.readFinalEntryBookOnce(
      { api: "https://exchange.test/api" },
      { tabId: 7, frameId: 9 },
      "event-1",
      "match-odds",
      "market-1"
    );
    assert.ok(result.quote);
    assert.deepEqual(request.target, { tabId: 7, frameIds: [9] });
    assert.equal(request.world, "MAIN");
    assert.match(request.args[0], /\/events\/event-1\?odds-type=DECIMAL&price-depth=1&market-ids=market-1$/);
    assert.equal(request.args[1], "GET");
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("leitura final Ticklay consulta o mercado na API pública e não no site", async () => {
  const previousFetch = global.fetch;
  let requested = "";
  const ticklayEvent = {
    id: "event-1",
    markets: [{
      id: "market-1",
      name: "Match Odds",
      marketType: "MATCH_ODDS",
      runners: [
        { id: "home", name: "Casa", backPrices: [{ side: "back", decimalOdds: 3.3, availableAmount: 10 }] },
        { id: "draw", name: "Draw", backPrices: [{ side: "back", decimalOdds: 3.4, availableAmount: 10 }] },
        { id: "away", name: "Fora", backPrices: [{ side: "back", decimalOdds: 3.5, availableAmount: 10 }] }
      ]
    }]
  };
  global.fetch = async (url) => {
    requested = String(url);
    return {
      ok: true,
      status: 200,
      headers: { get: () => "" },
      text: async () => JSON.stringify(ticklayEvent)
    };
  };
  try {
    const result = await worker.readFinalEntryBookOnce(
      {
        ticklay: true,
        api: "https://ticklay.com/api/ticklay",
        exchangeApi: "https://exchange-api.ticklay.com/api"
      },
      { tabId: 7, frameId: 9 },
      "event-1",
      "match-odds",
      "market-1"
    );
    assert.ok(result.quote);
    assert.match(requested, /^https:\/\/exchange-api\.ticklay\.com\/api\/events\/event-1\?priceDepth=1&marketIds=market-1$/);
    assert.doesNotMatch(requested, /ticklay\.com\/api\/ticklay\/events/);
  } finally {
    if (previousFetch === undefined) delete global.fetch;
    else global.fetch = previousFetch;
  }
});

test("identidades de interface são próprias e a trava de ordens continua compartilhada", () => {
  const workerSource = source("worker.js");
  const panel = source(path.join("content", "panel.js"));
  const css = source(path.join("content", "inject.css"));
  assert.match(workerSource, /surebet-ticklay-keepalive/);
  assert.match(workerSource, /tips3x3-matchbook-new-entry/);
  assert.match(workerSource, /__tips3x3MatchbookOrderLocks/);
  assert.match(workerSource, /content\/session-ack\.js/);
  assert.match(workerSource, /__SUREBET_TICKLAY_TEST__/);
  assert.match(panel, /__SUREBET_TICKLAY_PANEL__/);
  assert.match(panel, /surebet-ticklay-show/);
  assert.match(panel, /surebet-ticklay-root-host/);
  assert.match(panel, /attachShadow\(\{ mode: "closed" \}\)/);
  assert.match(css, /#surebet-ticklay-root-host/);
  assert.match(css, /right:\s*386px/);
  assert.equal(fs.existsSync(path.join(root, "content", "session-ack.js")), true);

  if (fs.existsSync(path.join(originalRoot, "worker.js"))) {
    const originalWorker = fs.readFileSync(path.join(originalRoot, "worker.js"), "utf8");
    assert.match(originalWorker, /tips3x3-matchbook-new-entry/);
  }
});

test("aviso responsável só confirma a assinatura exata da Matchbook", () => {
  const sessionSource = source(path.join("content", "session-ack.js"));
  const warning = [
    "Alerta de Jogo Responsável",
    "Tempo gasto após o último login: 06:00:11"
  ].join(" ");

  assert.ok(sessionAck);
  assert.equal(sessionAck.isSessionWarningText(warning), true);
  assert.equal(sessionAck.isSessionWarningText("Alerta de Jogo Responsável"), false);
  assert.equal(sessionAck.isSessionWarningText("Tempo gasto após o último login: 06:00:11"), false);
  assert.equal(
    sessionAck.isSessionWarningText("Alerta de Jogo Responsável Tempo gasto após o último login: 1:99:99"),
    false
  );
  assert.equal(
    sessionAck.isSessionWarningText("Alerta de Jogo Responsável Tempo gasto após o último login: 1234:00:00"),
    false
  );
  assert.equal(sessionAck.isAckButtonText("CONTINUAR JOGANDO"), true);
  assert.equal(sessionAck.isAckButtonText("Continuar"), false);
  assert.equal(sessionAck.isAckButtonText("OK"), false);
  assert.equal(sessionAck.isAckButtonText("Confirmar aposta"), false);
  assert.equal(sessionAck.isExitButtonText("SAIR AGORA"), true);
  assert.equal(sessionAck.isAckButtonText("SAIR AGORA"), false);
  assert.equal(
    sessionAck.isSafeSessionDialog(warning, ["SAIR AGORA", "CONTINUAR JOGANDO"]),
    true
  );
  assert.equal(sessionAck.isSafeSessionDialog(warning, ["CONTINUAR JOGANDO"]), false);
  assert.equal(sessionAck.isSafeSessionDialog(warning, ["SAIR AGORA", "Continuar"]), false);
  assert.match(sessionSource, /mat-dialog-container/);
  assert.match(sessionSource, /setTimeout\(run, 0\)/);
  assert.doesNotMatch(sessionSource, /characterData:\s*true/);
});

test("leitura da API pública do Ticklay normaliza mercados-objeto e horário ISO sem fuso", () => {
  const workerSource = source("worker.js");
  assert.match(workerSource, /normalizeTicklayBody\(pathOrUrl, \(await requestDirect\(url, token\)\)\.body\)/);
  assert.match(workerSource, /exchange-api\.ticklay\.com/);
  assert.match(workerSource, /marketsLimit:\s*"10"/);
  const ticklayFinalRead = workerSource.slice(
    workerSource.indexOf("async function readFinalEntryBookOnce"),
    workerSource.indexOf("function frameScore")
  );
  assert.match(ticklayFinalRead, /if \(config\.ticklay\)/);
  assert.match(ticklayFinalRead, /await getJson\(/);
  assert.doesNotMatch(
    ticklayFinalRead.slice(0, ticklayFinalRead.indexOf("if (!eventId || !marketId")),
    /config\.api/
  );
  assert.equal(
    worker.endpointUrl(
      { ticklay: true, api: "https://ticklay.com/api/ticklay", exchangeApi: "https://exchange-api.ticklay.com/api" },
      "/events/evt-1?priceDepth=1&marketIds=m1"
    ),
    "https://exchange-api.ticklay.com/api/events/evt-1?priceDepth=1&marketIds=m1"
  );
  assert.equal(
    worker.endpointUrl(
      { ticklay: true, api: "https://ticklay.com/api/ticklay", exchangeApi: "https://exchange-api.ticklay.com/api" },
      "/offers"
    ),
    "https://ticklay.com/api/ticklay/offers"
  );

  const start = "2026-12-18T14:30:00";
  assert.equal(Number.isFinite(worker.parseEventStart(start)), true);
  assert.equal(Number.isFinite(worker.parseEventStart("18/12/2026 14:30")), false);

  const raw = {
    id: "evt-1",
    name: "Bayern Munich vs Werder Bremen",
    start,
    status: "open",
    inRunningFlag: false,
    markets: {
      m1: {
        id: "m1",
        name: "Match Odds",
        marketType: "MATCH_ODDS",
        status: "open",
        runners: {
          C: {
            id: "C",
            name: "Bayern Munich",
            status: "open",
            sortPriority: 1,
            backPrices: {
              "1.36": { odds: 1.36, availableAmount: 15900 }
            },
            layPrices: {}
          },
          D: {
            id: "D",
            name: "Empate",
            status: "open",
            sortPriority: 2,
            backPrices: {
              "6.4": { odds: 6.4, availableAmount: 1000 }
            },
            layPrices: {}
          },
          F: {
            id: "F",
            name: "Werder Bremen",
            status: "open",
            sortPriority: 3,
            backPrices: {
              "8.8": { odds: 8.8, availableAmount: 214.29 }
            },
            layPrices: {}
          }
        }
      }
    }
  };

  const quoteFromRaw = worker.extractMarketQuote(raw, "match-odds");
  assert.equal(quoteFromRaw?.home?.odds, 1.36);
  assert.equal(quoteFromRaw?.draw?.odds, 6.4);
  assert.equal(quoteFromRaw?.away?.odds, 8.8);
  assert.equal(quoteFromRaw?.home?.liquidity, 15900);

  const normalized = worker.normalizeTicklayBody("/events/evt-1?priceDepth=1", raw);
  assert.equal(Array.isArray(normalized.markets), true);
  assert.equal(normalized.markets[0].runners.length, 3);
  assert.equal(Array.isArray(normalized.markets[0].runners[0].prices), true);
  assert.equal(Number.isFinite(Date.parse(normalized.start)), true);

  const wrapped = worker.eventRoot(worker.normalizeTicklayBody("/events/evt-1?priceDepth=1", { events: [raw] }));
  assert.equal(wrapped.id, "evt-1");
  assert.ok(worker.extractMarketQuote(wrapped, "match-odds"));

  const classified = worker.classifyKnownEvents(
    [worker.normalizeTicklayEvent(raw)],
    new Map(),
    Date.parse("2026-12-18T12:00:00")
  );
  assert.equal(classified.eligible.length, 1);
  assert.equal(classified.eligible[0].marketIdHint, "m1");
});

test("catálogo Matchbook envia janela fechada de 48h em epoch-seconds", () => {
  const workerSource = source("worker.js");
  assert.match(workerSource, /params\.set\("after", String\(Math\.floor\(minStart \/ 1_000\)\)\)/);
  assert.match(workerSource, /params\.set\("before", String\(Math\.floor\(maxStart \/ 1_000\)\)\)/);
  assert.doesNotMatch(workerSource, /params\.set\("(?:after|before)", new Date/);
  const catalogSource = workerSource.slice(
    workerSource.indexOf("async function listAllEvents"),
    workerSource.indexOf("function catalogWindow")
  );
  assert.doesNotMatch(catalogSource, /useWindowParams|fallback/);
});

test("competição e horário do evento chegam intactos até a entrada exibida", () => {
  assert.equal(typeof worker.eventCompetitionName, "function");
  const startAt = new Date(2026, 8, 12, 16, 0, 0, 0).getTime();
  const event = {
    id: "event-with-meta",
    name: "Sunderland vs Arsenal",
    start: new Date(startAt).toISOString(),
    tags: [
      { type: "country", name: "Inglaterra" },
      { type: "competition", name: "Inglaterra Premier League" }
    ]
  };

  assert.equal(worker.eventCompetitionName(event), "Inglaterra Premier League");
  assert.equal(worker.eventCompetitionName({
    "meta-tags": [
      { type: "COUNTRY", name: "Inglaterra" },
      { type: "COMPETITION", name: "Premier League" }
    ]
  }), "Inglaterra Premier League");
  assert.equal(worker.eventCompetitionName({ competition: { name: "Brasil Serie A" } }), "Brasil Serie A");
  assert.equal(worker.eventCompetitionName({ competition: "Copa do Brasil" }), "Copa do Brasil");

  const opportunity = worker.makeOpportunity(
    event,
    { kind: "prelive", minute: -1, startAt },
    "match-odds",
    queueQuote([100, 100, 100]),
    { commission: 4.5, minRoi: 0.0001 }
  );
  assert.ok(opportunity);
  assert.equal(opportunity.competition, "Inglaterra Premier League");
  assert.equal(opportunity.eventStartAt, startAt);

  const workerSource = source("worker.js");
  const serializeStart = workerSource.indexOf("function serializeOpportunity(");
  const serializeEnd = workerSource.indexOf("\n\nfunction entryFromBatch(", serializeStart);
  assert.ok(serializeStart >= 0 && serializeEnd > serializeStart, "serializador da oportunidade precisa existir");
  const serializeContext = {
    quoteLegs: (quote) => [quote?.home, quote?.draw, quote?.away].filter(Boolean)
  };
  vm.runInNewContext(
    `${workerSource.slice(serializeStart, serializeEnd)}\nthis.serializeOpportunity = serializeOpportunity;`,
    serializeContext
  );
  const serialized = serializeContext.serializeOpportunity(opportunity);
  assert.equal(serialized.competition, "Inglaterra Premier League");
  assert.equal(serialized.eventStartAt, startAt);

  const entry = worker.entryFromBatch({
    ...entryGateBatch("event-meta-entry"),
    competition: serialized.competition,
    eventStartAt: serialized.eventStartAt
  }, "Entrada enviada");
  assert.equal(entry.competition, "Inglaterra Premier League");
  assert.equal(entry.eventStartAt, startAt);
});

test("cutoff T-2 e fechamento somente em T-1 permanecem sem equalização após 3/3", () => {
  const workerSource = source("worker.js");
  const reconciliationSource = workerSource.slice(
    workerSource.indexOf("async function reconcileBatches"),
    workerSource.indexOf("function attachCreatedOfferIds")
  );

  assert.match(workerSource, /const ENTRY_CUTOFF_LEAD_MS = 2 \* 60 \* 1_000;/);
  assert.match(workerSource, /const PENDING_ENTRY_DEADLINE_LEAD_MS = 1 \* 60 \* 1_000;/);
  assert.doesNotMatch(workerSource, /PENDING_ENTRY_TRIGGER_TICKS/);
  assert.match(workerSource, /leadMs <= ENTRY_CUTOFF_LEAD_MS/);
  assert.match(workerSource, /preliveState\.leadMs\) <= PENDING_ENTRY_DEADLINE_LEAD_MS/);
  assert.match(reconciliationSource, /finishMatchedBatch\(batchId, batch, requiredCount\)/);
  assert.doesNotMatch(reconciliationSource, /maybeEqualizeFinalBatch|equalizeFinal/);
  assert.equal(worker.maybeEqualizeFinalBatch, undefined);
});

test("painel usa pending fresco, total acumulado e omite o status de entradas finalizadas", () => {
  const panel = source(path.join("content", "panel.js"));

  assert.match(panel, /response\.pending \?\? response\.status\?\.pending/);
  assert.doesNotMatch(panel, /function batchSequenceLabel\(entry\)/);
  assert.doesNotMatch(panel, /\$\{batchSequenceLabel\(entry\)\}/);
  assert.match(panel, /basis !== "matched" \? " projetado" : ""/);
  assert.match(panel, /resultMoneyLabel\(entry\.netProfit, entry\.economicsBasis/);
  assert.match(panel, /entryRoiPercent\(entry\)/);
  assert.match(panel, /\.smb-result-profit\{color:var\(--green\)/);
  assert.match(panel, /\.smb-result-loss\{color:var\(--red\)/);
  assert.match(panel, /class="smb-result-profit">lucro/);
  assert.match(panel, /class="smb-result-loss">prejuízo/);
  assert.match(panel, /\.smb-leg\.ok\{color:var\(--lime\)\}/);
  assert.doesNotMatch(panel, /lote \$\{batch\.batchSequence\}/i);
  assert.match(panel, /ui\.entryCount\.textContent = String\(Math\.max\(entries\.length, entryTotal\)\)/);
  assert.match(panel, /String\(entry\?\.state \|\| ""\) === "matched"/);
  assert.match(panel, /lote\\s\+concluído/);
  assert.match(panel, /visibleEntryStatus\(entry\) \?/);
  assert.doesNotMatch(panel, /!status\.scanning/);
});

test("painel colore o texto e o valor de lucro em âmbar e de prejuízo em vermelho", () => {
  const panel = source(path.join("content", "panel.js"));
  const start = panel.indexOf("  function money(value)");
  const end = panel.indexOf("\n\n  function legExecutionLabel", start);
  assert.ok(start >= 0 && end > start, "formatadores financeiros precisam existir no painel");

  const context = {};
  vm.runInNewContext(
    `${panel.slice(start, end)}\nthis.resultMoneyLabel = resultMoneyLabel;`,
    context
  );
  assert.match(context.resultMoneyLabel(2.72, "matched", 0.146), /class="smb-result-profit">lucro USD 2\.72 \(0,15%\)<\/span>/);
  assert.match(context.resultMoneyLabel(-2.72, "matched", -0.146), /class="smb-result-loss">prejuízo USD 2\.72 \(-0,15%\)<\/span>/);
  context.entryRoiPercent = vm.runInNewContext(
    `${panel.slice(start, end)}\nentryRoiPercent;`,
    {}
  );
  assert.ok(Math.abs(context.entryRoiPercent({ netProfit: 1.29, totalStake: 883.1 }) - 0.14607632204733326) < 1e-12);
});

test("painel mostra competição, data e contagem regressiva logo abaixo do evento", () => {
  const panel = source(path.join("content", "panel.js"));
  const helpersStart = panel.indexOf("  const escapeHtml =");
  const helpersEnd = panel.indexOf("\n\n  function paintOperational()", helpersStart);
  assert.ok(helpersStart >= 0 && helpersEnd > helpersStart, "helpers do cartão precisam existir no painel");

  const context = {};
  vm.runInNewContext(
    `${panel.slice(helpersStart, helpersEnd)}
      this.eventDateTime = typeof eventDateTime === "function" ? eventDateTime : undefined;
      this.relativeStart = typeof relativeStart === "function" ? relativeStart : undefined;
      this.eventMeta = typeof eventMetaHtml === "function"
        ? eventMetaHtml
        : (typeof eventMetaLine === "function" ? eventMetaLine : undefined);`,
    context
  );
  assert.equal(typeof context.eventDateTime, "function");
  assert.equal(typeof context.relativeStart, "function");
  assert.equal(typeof context.eventMeta, "function");

  // A data é criada no próprio fuso do host para o teste não depender do TZ da máquina.
  const startAt = new Date(2026, 8, 12, 16, 0, 0, 0).getTime();
  const now = startAt - ((101 * 60) + 2) * 60_000;
  assert.equal(context.eventDateTime(startAt), "12/09, 16:00");
  assert.equal(context.relativeStart(startAt, now), "em 101h 2min");
  assert.equal(context.relativeStart(startAt, startAt + 1), "iniciado");

  const meta = context.eventMeta({
    competition: '<img src=x onerror="alert(1)">',
    eventStartAt: startAt
  }, now);
  assert.match(meta, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.doesNotMatch(meta, /<img\b/i);
  assert.match(meta, /12\/09, 16:00/);
  assert.match(meta, /em 101h 2min/);

  const legacy = context.eventMeta({ eventName: "Evento legado" }, now);
  assert.doesNotMatch(legacy, /Invalid Date|01\/01\/1970|01\/01,?\s*00:00/i);

  assert.match(panel, /\.smb-event-meta\{color:var\(--blue\)/);
  const paintStart = panel.indexOf("  function paintOperational()");
  const paintEnd = panel.indexOf("\n\n  function saveSettings()", paintStart);
  const paint = panel.slice(paintStart, paintEnd);
  const titleIndex = paint.indexOf("smb-item-title");
  const eventMetaIndex = Math.max(
    paint.indexOf("eventMetaHtml(entry", titleIndex),
    paint.indexOf("eventMetaLine(entry", titleIndex),
    paint.indexOf("smb-event-meta", titleIndex)
  );
  const resultMetaIndex = paint.indexOf("smb-item-meta", titleIndex);
  assert.ok(titleIndex >= 0, "o título do evento precisa continuar no cartão");
  assert.ok(eventMetaIndex > titleIndex, "os metadados precisam vir depois do título");
  assert.ok(resultMetaIndex > eventMetaIndex, "os metadados do evento precisam vir antes do resultado financeiro");
});

test("painel e worker não usam mais o modo de entrada teste", () => {
  const panel = source(path.join("content", "panel.js"));
  assert.doesNotMatch(panel, /data-test-mode|Entrada teste|aceita ROI até/);
  assert.doesNotMatch(panel, /testMode/);

  const workerSource = source("worker.js");
  const sanitize = workerSource.slice(
    workerSource.indexOf("function sanitizeSettings"),
    workerSource.indexOf("function minimumAllowedRoi")
  );
  assert.doesNotMatch(sanitize, /testMode|testMaxNegativeRoi/);
  assert.match(workerSource, /function minimumAllowedRoi\(\) \{\s*[\s\S]*?return 0;/);
  assert.match(workerSource, /function roiMeetsEntryFloor\(roi\) \{\s*return Number\(roi\) > 0;/);
  assert.match(workerSource, /chrome\.storage\.sync\.remove\(\["live", "liveBankPct", "testMode", "testMaxNegativeRoi"\]\)/);
});

test("painel ignora resposta GET antiga que chega depois da resposta mais nova", () => {
  const panel = source(path.join("content", "panel.js"));
  const start = panel.indexOf("  function createStateResponseGate()");
  const end = panel.indexOf("\n\n  const stateResponseGate", start);
  assert.ok(start >= 0 && end > start, "gate compartilhado precisa existir no painel");

  const context = {};
  vm.runInNewContext(
    `${panel.slice(start, end)}\nthis.createGate = createStateResponseGate;`,
    context
  );
  const gate = context.createGate();
  const paintedCounts = [];
  const response = (count) => {
    const generation = gate.issue();
    return () => {
      if (gate.accept(generation)) paintedCounts.push(count);
    };
  };
  const older = response(150);
  const newer = response(151);
  newer();
  older();
  assert.deepEqual(paintedCounts, [151]);

  const staleBeforeStatusPush = response(151);
  gate.invalidate();
  const replacementAfterStatusPush = response(152);
  staleBeforeStatusPush();
  replacementAfterStatusPush();
  assert.deepEqual(paintedCounts, [151, 152], "SMB_STATUS substitui o GET invalidado");
  assert.equal((panel.match(/stateResponseGate\.issue\(\)/g) || []).length, 1);
  assert.match(panel, /function refreshState\(\) \{\s*requestFreshState\(\);\s*\}/);
  assert.match(panel, /function refreshOperationalState\(\) \{\s*requestFreshState\(\);\s*\}/);
  const reconnect = panel.slice(
    panel.indexOf("  function connectKeepalive()"),
    panel.indexOf("\n\n  chrome.runtime.onMessage", panel.indexOf("  function connectKeepalive()"))
  );
  assert.match(reconnect, /refreshOperationalState\(\);/);
  const statusHandler = panel.slice(
    panel.indexOf('    if (message?.type === "SMB_STATUS")'),
    panel.indexOf("\n    }", panel.indexOf('    if (message?.type === "SMB_STATUS")')) + 6
  );
  assert.match(statusHandler, /stateResponseGate\.invalidate\(\);[\s\S]*refreshOperationalState\(\);/);
  assert.doesNotMatch(statusHandler, /if \(opsChanged\)/);
});

test("contador de operações passa de 150 sem deixar o histórico crescer sem limite", async () => {
  const previousChrome = global.chrome;
  const stored = {
    surebetEntries: Array.from({ length: 150 }, (_value, index) => ({
      id: `entry-${index}`,
      submittedAt: 10_000 - index
    }))
  };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };

  try {
    assert.equal(worker.normalizedEntryTotal(stored.surebetEntries, "inválido"), 150);
    await worker.upsertEntry({ id: "entry-150", submittedAt: 20_000 });
    assert.equal(stored.surebetEntries.length, 150);
    assert.equal(stored.surebetEntryTotal, 151);

    await worker.upsertEntry({ id: "entry-150", submittedAt: 20_001 });
    assert.equal(stored.surebetEntryTotal, 151, "atualização do mesmo lote não soma novamente");

    await worker.upsertEntry({ id: "entry-antiga", submittedAt: 1 });
    assert.equal(stored.surebetEntries.length, 150);
    assert.equal(stored.surebetEntryTotal, 151, "reconciliação antiga não soma uma nova operação");

    await worker.upsertEntry({ id: "entry-151", submittedAt: 21_000 });
    assert.equal(stored.surebetEntries.length, 150);
    assert.equal(stored.surebetEntryTotal, 152);
  } finally {
    global.chrome = previousChrome;
  }
});

test("atualizações concorrentes de status preservam o término mais novo do scan", async () => {
  const previousChrome = global.chrome;
  const stored = { surebetStatus: { pending: 1 } };
  let getCalls = 0;
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => {
          const call = ++getCalls;
          const snapshot = { ...stored.surebetStatus };
          await new Promise((resolve) => setTimeout(resolve, call === 1 ? 20 : 0));
          return { ...defaults, surebetStatus: snapshot };
        },
        set: async (patch) => Object.assign(stored, patch)
      }
    },
    tabs: {
      query: async () => [],
      sendMessage: async () => undefined
    }
  };

  try {
    await Promise.all([
      worker.setStatus({ scanning: true, scanStartedAt: 10 }),
      worker.setStatus({ scanning: false, lastScanAt: 20 })
    ]);
    assert.equal(stored.surebetStatus.scanning, false);
    assert.equal(stored.surebetStatus.scanStartedAt, 10);
    assert.equal(stored.surebetStatus.lastScanAt, 20);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("entrada fecha em T-2 e catálogo termina exatamente em 48 horas", () => {
  const now = 1_800_000_000_000;
  const atCutoff = { id: "cutoff", start: new Date(now + 2 * 60_000).toISOString(), status: "open" };
  const afterCutoff = { id: "eligible", start: new Date(now + 2 * 60_000 + 1).toISOString(), status: "open" };
  const atHorizon = { id: "horizon", start: new Date(now + 48 * 60 * 60_000).toISOString(), status: "open" };
  const afterHorizon = { id: "too-far", start: new Date(now + 48 * 60 * 60_000 + 1).toISOString(), status: "open" };

  assert.equal(worker.evaluatePreliveState(atCutoff, null, now).ok, true);
  assert.deepEqual(worker.catalogWindow(now), {
    minStart: now + 2 * 60_000,
    maxStart: now + 48 * 60 * 60_000
  });
  assert.equal(worker.evaluatePreliveEligibility(atCutoff, null, now).ok, false);
  assert.match(worker.evaluatePreliveEligibility(atCutoff, null, now).reason, /2 minutos ou menos/);
  assert.equal(worker.eventInCatalogWindow(atCutoff, now), false);
  assert.equal(worker.evaluatePreliveEligibility(afterCutoff, null, now).ok, true);
  assert.equal(worker.eventInCatalogWindow(afterCutoff, now), true);
  assert.equal(worker.eventInCatalogWindow(atHorizon, now), true);
  assert.equal(worker.eventInCatalogWindow(afterHorizon, now), false);
  assert.equal(worker.catalogPageEntirelyAfterHorizon([afterHorizon], now), true);
  assert.equal(worker.catalogPageEntirelyAfterHorizon([atHorizon, afterHorizon], now), false);
  assert.equal(worker.catalogPageEntirelyAfterHorizon([{ id: "undated" }], now), false);
  assert.deepEqual(
    worker.classifyKnownEvents([afterCutoff, afterHorizon], new Map(), now).eligible.map((item) => item.event.id),
    ["eligible"]
  );
});

test("documentação alerta contra duas execuções automáticas independentes", () => {
  const readme = source("README.txt");
  assert.match(readme, /Não deixe a execução automática desta variante e da Surebet Matchbook padrão/);
  assert.match(readme, /não deduplica a\s+mesma oportunidade/);
});

test("cada book preserva o instante em que sua própria resposta terminou", async () => {
  let now = 1_000;
  const pending = new Map();
  const requestedDepths = [];
  const event = (id) => ({
    id,
    name: `Evento ${id}`,
    status: "open",
    start: new Date(60 * 60_000).toISOString()
  });
  const selected = ["primeiro", "segundo"].map((id) => ({
    event: event(id),
    phase: { kind: "prelive" },
    marketIdHint: `mercado-${id}`
  }));

  const readsPromise = worker.readSelectedBooks(
    {},
    "",
    selected,
    "match-odds",
    {
      now: () => now,
      getFreshMarketQuote: async (_config, _token, eventId, _kind, _seed, _partial, _marketId, priceDepth) => new Promise((resolve) => {
        requestedDepths.push(priceDepth);
        pending.set(eventId, resolve);
      })
    }
  );

  await Promise.resolve();
  pending.get("primeiro")({ event: event("primeiro"), quote: queueQuote([10, 10, 10]) });
  await new Promise((resolve) => setImmediate(resolve));
  now = 2_000;
  pending.get("segundo")({ event: event("segundo"), quote: queueQuote([10, 10, 10]) });

  const reads = await readsPromise;
  assert.deepEqual(reads.map((read) => read.quoteReadAt), [1_000, 2_000]);
  assert.deepEqual(requestedDepths, [1, 1]);
});

test("freshness usa o horário da resposta do book, não o fim do scan", () => {
  const candidate = {
    event: {},
    quote: { marketId: "m1" },
    quoteDepth: 1,
    quoteReadAt: 1_000,
    scannedAt: 10_000
  };

  assert.equal(worker.quoteFreshEnough(candidate, 1_500), true);
  assert.equal(worker.quoteFreshEnough(candidate, 1_501), false);
  assert.equal(worker.quoteFreshEnough({ ...candidate, quoteDepth: 0 }, 1_500), false);
  assert.equal(worker.quoteFreshEnough({ ...candidate, quoteReadAt: 0 }, 1_000), false);
});

test("queda de preço é ignorada antes de T-1 e somente exposição é fechada no minuto final", () => {
  const prelive = { ok: true, leadMs: 20 * 60_000 };
  const withoutExposure = {
    matchedCount: 0,
    legs: [{ matched: false, matchedStake: 0 }, { matched: false, matchedStake: 0 }, { matched: false, matchedStake: 0 }]
  };
  const withExposure = {
    matchedCount: 0,
    legs: [{ matched: false, matchedStake: 1 }, { matched: false, matchedStake: 0 }, { matched: false, matchedStake: 0 }]
  };

  for (const batch of [withoutExposure, withExposure]) {
    assert.equal(worker.pendingRepriceMode(batch, prelive), "wait");
    assert.equal(worker.pendingRepriceMode(batch, { ok: true, leadMs: 60_001 }), "wait");
  }
  assert.equal(worker.pendingRepriceMode(withoutExposure, prelive, true), "wait");
  assert.equal(worker.pendingRepriceMode(withExposure, prelive, false), "wait");
  assert.equal(worker.pendingRepriceMode(withoutExposure, { ok: true, leadMs: 60_000 }), "blocked");
  assert.equal(worker.pendingRepriceMode(withExposure, { ok: true, leadMs: 60_000 }), "force");
  assert.equal(worker.pendingRepriceMode(withoutExposure, { ok: true, leadMs: 59_999 }, true), "force");
  assert.equal(
    worker.pendingRepriceMode(withExposure, { ok: false, leadMs: 60_000 }),
    "blocked"
  );
});

test("somente fechamento force que melhora a exposição pode alterar oferta", () => {
  const matchedOnly = { netProfit: -10 };
  assert.equal(
    worker.repriceEconomicsAllowed({ netProfit: -9.98 }, {}, "force", matchedOnly),
    true
  );
  assert.equal(
    worker.repriceEconomicsAllowed({ netProfit: -9.995 }, {}, "force", matchedOnly),
    false
  );
  assert.equal(
    worker.repriceEconomicsAllowed({ netProfit: 1 }, {}, "safe", matchedOnly),
    false
  );
  assert.equal(
    worker.repriceEconomicsAllowed({ netProfit: 1 }, {}, "force", null),
    false
  );
});

test("remaining zero é reconhecido como casado sem perder prioridade de cancelamento", () => {
  assert.equal(worker.classifyOffer({ status: "", remaining: 0, stake: 10 }), "matched");
  assert.equal(worker.classifyOffer({ status: "pending", remaining: 0, stake: 10 }), "matched");
  assert.equal(worker.classifyOffer({ status: "cancelled", remaining: 0, stake: 10 }), "cancelled");
});

test("IDs do POST nunca são anexados por posição e customer-ref recupera somente oferta única", () => {
  const legs = [
    { runnerId: "home", ownerCustomerRef: "batch-1" },
    { runnerId: "draw", ownerCustomerRef: "batch-1" },
    { runnerId: "away", ownerCustomerRef: "batch-1" }
  ];
  const attachedByPosition = worker.attachCreatedOfferIds(legs, {
    offers: [{ id: "wrong", "runner-id": "other" }]
  });
  assert.equal(attachedByPosition, 0);
  assert.equal(legs.some((leg) => leg.offerId), false);

  const batch = {
    id: "batch-1",
    eventId: "event-1",
    marketId: "market-1",
    state: "confirmation-unknown",
    mutation: {},
    legs
  };
  const offer = (runnerId, id) => ({
    id,
    "customer-ref": "batch-1",
    "event-id": "event-1",
    "market-id": "market-1",
    "runner-id": runnerId,
    side: "back",
    remaining: 1,
    stake: 1,
    odds: 3
  });
  const offers = [offer("home", "h1"), offer("draw", "d1"), offer("away", "a1")];
  assert.equal(worker.rebindOwnedOffers(batch, offers), true);
  assert.deepEqual(batch.legs.map((leg) => leg.offerId), ["h1", "d1", "a1"]);
  assert.equal(batch.state, "accepted");

  const ambiguous = {
    ...batch,
    state: "confirmation-unknown",
    legs: [{ runnerId: "home", ownerCustomerRef: "batch-1" }]
  };
  assert.equal(worker.rebindOwnedOffers(ambiguous, [offer("home", "h2"), offer("home", "h3")]), false);
  assert.equal(ambiguous.legs[0].offerId, undefined);
});

test("IDs do POST são anexados pela assinatura de odd e stake, nunca só pelo runner", () => {
  const leg = {
    runnerId: "home",
    ownerCustomerRef: "batch-2",
    entryOdds: 3.3,
    entryStake: 9.99,
    odds: 3.3,
    stake: 9.99
  };
  const offer = (id, stake) => ({
    id,
    "event-id": "event-1",
    "market-id": "market-1",
    "runner-id": "home",
    side: "back",
    odds: 3.3,
    stake
  });
  const attached = worker.attachCreatedOfferIds([leg], {
    offers: [offer("old-10", 10), offer("new-999", 9.99)]
  });
  assert.equal(attached, 1);
  assert.equal(leg.offerId, "new-999");
  assert.equal(leg.identityConfirmed, true);
  assert.equal(leg.identitySource, "entry-signature");

  const ambiguousLeg = { ...leg, offerId: undefined, betId: undefined, identityConfirmed: false };
  assert.equal(worker.attachCreatedOfferIds([ambiguousLeg], {
    offers: [offer("new-a", 9.99), offer("new-b", 9.99)]
  }), 0);
  assert.equal(ambiguousLeg.offerId, undefined);
});

test("customer-ref ausente exige assinatura e ID duplicado fica só com o lote compatível", () => {
  const first = entryGateBatch("batch-first");
  const second = entryGateBatch("batch-second");
  second.legs.forEach((leg, index) => {
    leg.offerId = first.legs[index].offerId;
    leg.betId = first.legs[index].betId;
    leg.stake = 9.99;
    leg.entryStake = 9.99;
    leg.entryOdds = leg.odds;
    leg.identityConfirmed = true;
  });
  first.legs.forEach((leg) => {
    leg.entryStake = 10;
    leg.entryOdds = leg.odds;
    leg.identityConfirmed = true;
  });
  const offers = first.legs.map((_leg, index) => {
    const value = entryGateOffer(first, index, "matched", 10, 0);
    delete value["customer-ref"];
    return value;
  });

  const mismatch = { ...offers[0], stake: 9.98 };
  const unconfirmed = { ...first.legs[0], identityConfirmed: false };
  const legacyUntrusted = {
    ...first.legs[0],
    identityConfirmed: true,
    identitySource: undefined
  };
  assert.equal(worker.offerEntryFingerprintCompatible(offers[0], first.legs[0]), true);
  assert.equal(worker.offerEntryFingerprintCompatible(mismatch, first.legs[0]), false);
  assert.equal(worker.strictExactOfferForLeg([mismatch], first, unconfirmed).exact, null);
  assert.equal(worker.strictExactOfferForLeg([mismatch], first, legacyUntrusted).exact, null);

  const batches = { [first.id]: first, [second.id]: second };
  const quarantine = worker.quarantineDuplicateOfferClaims(batches, offers);
  assert.equal(quarantine.changed, true);
  assert.ok(first.legs.every((leg) => leg.offerId));
  assert.ok(second.legs.every((leg) => !leg.offerId && !leg.betId));
  assert.ok(second.legs.every((leg) => leg.identityConflict === true));
  assert.match(second.lastError, /Conflito de identidade/);
});

test("offerId e betId cruzados da mesma oferta nunca podem pertencer a dois lotes", () => {
  for (const reverseAliases of [false, true]) {
    const first = entryGateBatch(`batch-alias-first-${reverseAliases}`);
    const second = entryGateBatch(`batch-alias-second-${reverseAliases}`);
    const offers = first.legs.map((leg, index) => ({
      id: `canonical-offer-${index}`,
      "bet-id": `canonical-bet-${index}`,
      "event-id": first.eventId,
      "market-id": first.marketId,
      "runner-id": leg.runnerId,
      side: "back",
      status: "matched",
      odds: leg.odds,
      stake: 10,
      remaining: 0,
      "stake-matched": 10
    }));
    first.legs.forEach((leg, index) => {
      delete leg.offerId;
      delete leg.betId;
      leg[reverseAliases ? "betId" : "offerId"] = offers[index][reverseAliases ? "bet-id" : "id"];
      leg.entryStake = 10;
      leg.entryOdds = leg.odds;
      leg.identityConfirmed = true;
    });
    second.legs.forEach((leg, index) => {
      delete leg.offerId;
      delete leg.betId;
      leg[reverseAliases ? "offerId" : "betId"] = offers[index][reverseAliases ? "id" : "bet-id"];
      leg.stake = 9.99;
      leg.entryStake = 9.99;
      leg.entryOdds = leg.odds;
      leg.identityConfirmed = true;
    });

    const batches = { [first.id]: first, [second.id]: second };
    const quarantine = worker.quarantineDuplicateOfferClaims(batches, offers);
    assert.equal(quarantine.changed, true);
    assert.ok(first.legs.every((leg) => leg.offerId || leg.betId));
    assert.ok(second.legs.every((leg) => !leg.offerId && !leg.betId));
    assert.ok(second.legs.every((leg) => leg.identityConflict === true));
    assert.ok(second.legs.every((leg) => worker.strictExactOfferForLeg(offers, second, leg).exact === null));
  }
});

test("offerIds exclusivos prevalecem quando duas respostas repetem um betId", () => {
  const first = entryGateBatch("batch-primary-offer-a");
  const second = entryGateBatch("batch-primary-offer-b");
  const offers = [
    {
      id: "offer-primary-a", "bet-id": "shared-bet", "customer-ref": first.id,
      "event-id": first.eventId, "market-id": first.marketId, "runner-id": "home",
      side: "back", odds: 3.3, stake: 10, remaining: 0
    },
    {
      id: "offer-primary-b", "bet-id": "shared-bet", "customer-ref": second.id,
      "event-id": second.eventId, "market-id": second.marketId, "runner-id": "home",
      side: "back", odds: 3.3, stake: 9.99, remaining: 0
    }
  ];
  first.legs = [{
    ...first.legs[0], offerId: "offer-primary-a", betId: "shared-bet",
    entryStake: 10, entryOdds: 3.3, identityConfirmed: true
  }];
  second.legs = [{
    ...second.legs[0], offerId: "offer-primary-b", betId: "shared-bet", stake: 9.99,
    entryStake: 9.99, entryOdds: 3.3, identityConfirmed: true
  }];

  assert.equal(worker.strictExactOfferForLeg(offers, first, first.legs[0]).exact, offers[0]);
  assert.equal(worker.strictExactOfferForLeg(offers, second, second.legs[0]).exact, offers[1]);
  assert.equal(worker.quarantineDuplicateOfferClaims({ [first.id]: first, [second.id]: second }, offers).changed, false);
  assert.equal(first.legs[0].offerId, "offer-primary-a");
  assert.equal(second.legs[0].offerId, "offer-primary-b");
});

test("betId reaproveitado não substitui offerId primário sem customer-ref atual", () => {
  const current = entryGateBatch("primary-id-owner");
  current.legs = [{
    ...current.legs[0],
    offerId: "known-primary",
    betId: "reused-alias",
    entryStake: 10,
    entryOdds: 3.3,
    identityConfirmed: true,
    identitySource: "customer-ref"
  }];
  const reused = {
    id: "different-primary",
    "bet-id": "reused-alias",
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": "home",
    side: "back",
    status: "matched",
    odds: 9,
    stake: 99,
    remaining: 0
  };

  assert.equal(worker.strictExactOfferForLeg([reused], current, current.legs[0]).exact, null);
  const authenticated = { ...reused, "customer-ref": current.id };
  assert.equal(
    worker.strictExactOfferForLeg([authenticated], current, current.legs[0]).exact,
    authenticated
  );
  assert.equal(worker.rebindOwnedOffers(current, [authenticated]), true);
  assert.equal(current.legs[0].offerId, "different-primary");
  assert.equal(current.legs[0].betId, "reused-alias");
  assert.equal(
    worker.strictExactOfferForLeg([reused], current, current.legs[0]).exact,
    reused,
    "o offerId remigrado por customer-ref continua seguro quando o GET seguinte omite a ref"
  );
});

test("paginação e rebind priorizam offerId sem serem envenenados por betId repetido", () => {
  const runners = ["home", "draw", "away"];
  const legs = runners.map((runnerId, index) => ({
    runnerId,
    offerId: `new-offer-${index}`,
    betId: `shared-bet-${index}`,
    odds: 3.3 + index * 0.1,
    stake: 9.99,
    entryOdds: 3.3 + index * 0.1,
    entryStake: 9.99,
    ownerCustomerRef: "new-batch"
  }));
  const oldPage = runners.map((runnerId, index) => ({
    id: `old-offer-${index}`,
    "bet-id": `shared-bet-${index}`,
    "runner-id": runnerId,
    odds: 3.3 + index * 0.1,
    stake: 10
  }));
  const newPage = runners.map((runnerId, index) => ({
    id: `new-offer-${index}`,
    "bet-id": `shared-bet-${index}`,
    "runner-id": runnerId,
    odds: 3.3 + index * 0.1,
    stake: 9.99
  }));
  assert.equal(worker.allTrackedLegOffersPresent(oldPage, legs), false);
  assert.equal(worker.allTrackedLegOffersPresent([...oldPage, ...newPage], legs), true);
  const betIdOnlyLegs = legs.map((leg) => ({ ...leg, offerId: undefined }));
  assert.equal(worker.allTrackedLegOffersPresent(oldPage, betIdOnlyLegs), false);
  assert.equal(worker.allTrackedLegOffersPresent([...oldPage, ...newPage], betIdOnlyLegs), false);

  const prior = entryGateBatch("prior-shared-bet");
  prior.legs = [{
    ...prior.legs[0], offerId: "old-offer-home", betId: "shared-home",
    entryStake: 10, entryOdds: 3.3, identityConfirmed: true, identitySource: "entry-signature"
  }];
  const pending = entryGateBatch("pending-shared-bet");
  pending.state = "confirmation-unknown";
  pending.legs = [{
    ...pending.legs[0], offerId: undefined, betId: undefined,
    stake: 9.99, entryStake: 9.99, entryOdds: 3.3
  }];
  const offers = [
    {
      id: "old-offer-home", "bet-id": "shared-home", "event-id": prior.eventId,
      "market-id": prior.marketId, "runner-id": "home", side: "back", odds: 3.3, stake: 10
    },
    {
      id: "new-offer-home", "bet-id": "shared-home", "event-id": pending.eventId,
      "market-id": pending.marketId, "runner-id": "home", side: "back", odds: 3.3, stake: 9.99
    }
  ];
  const claimed = worker.claimedOfferIdsByOtherBatches(
    { [prior.id]: prior, [pending.id]: pending },
    pending.id
  );
  assert.deepEqual([...claimed], ["offer:old-offer-home"]);
  assert.equal(worker.rebindOwnedOffers(pending, offers, claimed), true);
  assert.equal(pending.legs[0].offerId, "new-offer-home");
  assert.equal(pending.legs[0].identityConfirmed, true);
});

test("vínculo autenticado anterior prevalece sobre fingerprint coincidente após PUT", () => {
  const first = entryGateBatch("batch-repriced-owner");
  const second = entryGateBatch("batch-fingerprint-collision");
  first.legs = [{
    ...first.legs[0],
    entryStake: 10,
    entryOdds: 3.3,
    identityConfirmed: true,
    identitySource: "customer-ref"
  }];
  second.legs = [{
    ...second.legs[0],
    offerId: first.legs[0].offerId,
    betId: first.legs[0].betId,
    stake: 9.99,
    entryStake: 9.99,
    entryOdds: 3.3,
    identityConfirmed: true
  }];
  const offer = {
    id: first.legs[0].offerId,
    "bet-id": first.legs[0].betId,
    "event-id": first.eventId,
    "market-id": first.marketId,
    "runner-id": "home",
    side: "back",
    odds: 3.3,
    stake: 9.99,
    remaining: 0
  };

  const quarantine = worker.quarantineDuplicateOfferClaims(
    { [first.id]: first, [second.id]: second },
    [offer]
  );
  assert.equal(quarantine.changed, true);
  assert.equal(first.legs[0].offerId, offer.id);
  assert.equal(first.legs[0].identitySource, "customer-ref");
  assert.equal(second.legs[0].offerId, undefined);
  assert.equal(second.legs[0].identityConflict, true);
});

test("reserva transacional aceita vários lotes no mesmo mercado e rejeita somente ID/revisão duplicados", async () => {
  const previousChrome = global.chrome;
  const stored = {
    surebetBookGuards: {
      "event-1:market-1:match-odds:": { matchedAt: Date.now(), bookFingerprint: "antigo" }
    }
  };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  const batch = (id) => ({
    id,
    key: id,
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    marketId: "market-1",
    kind: "match-odds",
    legs: [
      { runnerId: "home", odds: 3.3, stake: 10 },
      { runnerId: "draw", odds: 3.4, stake: 10 },
      { runnerId: "away", odds: 3.5, stake: 10 }
    ],
    submittedAt: Date.now(),
    state: "sending"
  });
  try {
    const [first, second] = await Promise.all([
      worker.reserveBatch(batch("batch-a")),
      worker.reserveBatch(batch("batch-b"))
    ]);
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.deepEqual([first.batch.batchSequence, second.batch.batchSequence], [1, 2]);
    assert.deepEqual(first.batch.legs.map((leg) => leg.stake), [10, 10, 10]);
    assert.equal(second.batch.totalStake, first.batch.totalStake);
    assert.ok(second.batch.legs.every((leg, index) => leg.stake !== first.batch.legs[index].stake));
    assert.equal(stored.surebetBatchCentSequences[batch("x").stateKey].lastSequence, 2);
    assert.deepEqual(Object.keys(stored.surebetBatches).sort(), ["batch-a", "batch-b"]);

    const duplicate = await worker.reserveBatch(batch("batch-a"));
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.reason, /identificador/);

    const updated = await worker.patchPersistedBatch(
      "batch-a",
      (current) => ({ ...current, state: "accepted" }),
      1
    );
    assert.equal(updated.ok, true);
    assert.equal(updated.batch.revision, 2);
    const stale = await worker.patchPersistedBatch(
      "batch-a",
      (current) => ({ ...current, state: "should-not-win" }),
      1
    );
    assert.equal(stale.ok, false);
    assert.equal(stored.surebetBatches["batch-a"].state, "accepted");
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("reserva preserva a sequência sem reduzir a capacidade dos lotes seguintes", async () => {
  const previousChrome = global.chrome;
  const stored = {};
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  const stateKey = "event-anchor:market-anchor:match-odds:";
  const settings = { commission: 4.5, minRoi: 0, preliveBankPct: 100 };
  const firstOrder = worker.calculateOrder(
    queueQuote([101, 101, 100]),
    100_000,
    { kind: "prelive" },
    settings,
    1
  );
  const followupOrder = worker.calculateOrder(
    queueQuote([101, 101, 100]),
    100_000,
    { kind: "prelive" },
    settings,
    2
  );
  const makeBatch = (id, order, overrides = {}) => ({
    id,
    key: id,
    stateKey,
    eventId: "event-anchor",
    marketId: "market-anchor",
    kind: "match-odds",
    entrySequence: order.entrySequence,
    limitingRunnerId: order.limitingRunnerId,
    legs: structuredClone(order.legs),
    totalStake: order.totalStake,
    netProfit: order.netProfit,
    roi: order.roi,
    submittedAt: Date.now(),
    state: "sending",
    mutation: { kind: "entry-post", phase: "prepared" },
    ...overrides
  });

  try {
    assert.deepEqual(firstOrder.legs.map((leg) => leg.stake), followupOrder.legs.map((leg) => leg.stake));
    assert.equal(firstOrder.limitingRunnerId, "home");

    const first = await worker.reserveBatch(makeBatch("anchor-first", firstOrder));
    assert.equal(first.ok, true);
    assert.equal(first.batch.batchSequence, 1);
    assert.equal(first.batch.entrySequence, 1);
    assert.deepEqual(first.batch.legs.map((leg) => leg.stake), [100.99, 98.02, 95.22]);

    const staleFirst = await worker.reserveBatch(makeBatch("anchor-stale-first", firstOrder));
    assert.equal(staleFirst.ok, false);
    assert.match(staleFirst.reason, /sequência da entrada mudou/);

    const wrongSequence = await worker.reserveBatch(
      makeBatch("anchor-wrong-sequence", followupOrder, { entrySequence: 3 })
    );
    assert.equal(wrongSequence.ok, false);
    assert.match(wrongSequence.reason, /sequência da entrada mudou/);

    const followup = await worker.reserveBatch(makeBatch("anchor-followup", followupOrder));
    assert.equal(followup.ok, true);
    assert.equal(followup.batch.batchSequence, 2);
    assert.equal(followup.batch.entrySequence, 2);
    assert.equal(followup.batch.totalStake, firstOrder.totalStake);
    assert.equal(followup.batch.totalStake, followupOrder.totalStake);
    assert.ok(followup.batch.legs.every((leg, index) => leg.stake !== first.batch.legs[index].stake));

    const thirdOrder = worker.calculateOrder(
      queueQuote([101, 101, 100]),
      100_000,
      { kind: "prelive" },
      settings,
      3
    );
    const third = await worker.reserveBatch(makeBatch("anchor-third", thirdOrder));
    assert.equal(third.ok, true);
    assert.equal(third.batch.batchSequence, 3);
    assert.equal(third.batch.entrySequence, 3);
    assert.equal(third.batch.totalStake, firstOrder.totalStake);
    for (let index = 0; index < 3; index++) {
      assert.equal(new Set([
        first.batch.legs[index].stake,
        followup.batch.legs[index].stake,
        third.batch.legs[index].stake
      ]).size, 3);
    }

    const independent = await worker.reserveBatch(makeBatch("anchor-other-market", firstOrder, {
      stateKey: "event-anchor:other-market:match-odds:",
      marketId: "other-market"
    }));
    assert.equal(independent.ok, true);
    assert.equal(independent.batch.batchSequence, 1);
    assert.equal(independent.batch.entrySequence, 1);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("duas reservas concorrentes não conseguem ocupar a mesma sequência", async () => {
  const previousChrome = global.chrome;
  const stored = {};
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  const settings = { commission: 4.5, minRoi: 0.0001, preliveBankPct: 100 };
  const stateKey = "event-race:market-race:match-odds:";
  const firstOrder = worker.calculateOrder(
    queueQuote([101, 101, 100]), 100_000, { kind: "prelive" }, settings, 1
  );
  const followupOrder = worker.calculateOrder(
    queueQuote([101, 101, 100]), 100_000, { kind: "prelive" }, settings, 2
  );
  const makeBatch = (id, order) => ({
    id,
    key: id,
    stateKey,
    eventId: "event-race",
    marketId: "market-race",
    kind: "match-odds",
    entrySequence: order.entrySequence,
    limitingRunnerId: order.limitingRunnerId,
    legs: structuredClone(order.legs),
    totalStake: order.totalStake,
    netProfit: order.netProfit,
    roi: order.roi,
    submittedAt: Date.now(),
    state: "sending",
    mutation: { kind: "entry-post", phase: "prepared" }
  });

  try {
    assert.equal(await worker.readNextBatchSequence({ stateKey }), 1);
    const results = await Promise.all([
      worker.reserveBatch(makeBatch("race-a", firstOrder), settings),
      worker.reserveBatch(makeBatch("race-b", firstOrder), settings)
    ]);
    assert.equal(results.filter((result) => result.ok).length, 1);
    assert.equal(results.filter((result) => !result.ok).length, 1);
    assert.match(results.find((result) => !result.ok).reason, /sequência da entrada mudou/);
    assert.equal(await worker.readNextBatchSequence({ stateKey }), 2);

    const recalculated = await worker.reserveBatch(makeBatch("race-followup", followupOrder), settings);
    assert.equal(recalculated.ok, true);
    assert.equal(recalculated.batch.batchSequence, 2);
    assert.equal(recalculated.batch.entrySequence, 2);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("lote posterior pode crescer com a liquidez sem ser limitado pela menor stake anterior", async () => {
  const previousChrome = global.chrome;
  const stateKey = "event-1:market-1:match-odds:";
  const stored = {
    surebetBatchCentSequences: {
      [stateKey]: {
        lastSequence: 1,
        lastOffsetCents: 0,
        lastBatchId: "batch-1",
        updatedAt: Date.now(),
        stakesByRunner: {
          home: [3_400],
          draw: [3_300],
          away: [3_300]
        },
        minimumStakeCentsByRunner: { home: 3_400, draw: 3_300, away: 3_300 }
      }
    }
  };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };

  try {
    const reserved = await worker.reserveBatch({
      id: "batch-2",
      key: "batch-2",
      stateKey,
      eventId: "event-1",
      marketId: "market-1",
      kind: "match-odds",
      legs: [
        { runnerId: "home", odds: 3.3, stake: 334 },
        { runnerId: "draw", odds: 3.4, stake: 333 },
        { runnerId: "away", odds: 3.5, stake: 333 }
      ],
      submittedAt: Date.now(),
      state: "sending"
    });

    assert.equal(reserved.ok, true);
    assert.equal(reserved.batch.batchSequence, 2);
    assert.equal(reserved.batch.stakeSignatureCents, 1);
    assert.equal(reserved.batch.totalStake, 1_000);
    assert.ok(reserved.batch.totalStake > 100);
    assert.deepEqual(
      reserved.batch.mutation.payloadProof.offers.map((offer) => offer.stake),
      reserved.batch.legs.map((leg) => leg.stake)
    );
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("histórico de assinaturas cheio falha fechado em vez de esquecer stakes antigas", async () => {
  const previousChrome = global.chrome;
  const stateKey = "event-full:market-full:match-odds:";
  const usedStakes = Array.from({ length: 1_000 }, (_value, index) => 10_000 + index);
  const stored = {
    surebetBatchCentSequences: {
      [stateKey]: {
        lastSequence: 1_000,
        lastOffsetCents: 1_000,
        lastBatchId: "batch-1000",
        updatedAt: Date.now(),
        stakesByRunner: {
          home: usedStakes,
          draw: usedStakes,
          away: usedStakes
        }
      }
    }
  };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };

  try {
    const reserved = await worker.reserveBatch({
      id: "batch-1001",
      key: "batch-1001",
      stateKey,
      eventId: "event-full",
      marketId: "market-full",
      kind: "match-odds",
      legs: [
        { runnerId: "home", odds: 3.3, stake: 500 },
        { runnerId: "draw", odds: 3.4, stake: 500 },
        { runnerId: "away", odds: 3.5, stake: 500 }
      ],
      submittedAt: Date.now(),
      state: "sending"
    });

    assert.equal(reserved.ok, false);
    assert.match(reserved.reason, /histórico de assinaturas.*limite seguro/);
    assert.equal(stored.surebetBatches, undefined);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("abortos comprovadamente anteriores ao POST não consomem lote nem centavos", async () => {
  const previousChrome = global.chrome;
  const stored = {};
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  const batch = (id) => ({
    id,
    key: `${id}:3.30-3.40-3.50`,
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    marketId: "market-1",
    kind: "match-odds",
    legs: [
      { runnerId: "home", odds: 3.3, stake: 10 },
      { runnerId: "draw", odds: 3.4, stake: 10 },
      { runnerId: "away", odds: 3.5, stake: 10 }
    ],
    submittedAt: Date.now(),
    state: "sending",
    mutation: { kind: "entry-post", phase: "prepared" }
  });
  try {
    const submitted = await worker.reserveBatch(batch("submitted"));
    assert.equal(submitted.batch.batchSequence, 1);
    const accepted = await worker.patchPersistedBatch(
      submitted.batch.id,
      (current) => ({
        ...current,
        state: "accepted",
        mutation: { ...current.mutation, phase: "accepted" }
      }),
      submitted.batch.revision
    );
    await worker.mergeReconciliationResult(
      { [accepted.batch.id]: accepted.batch.revision },
      {},
      { batches: {}, bookGuards: {}, effects: [] }
    );
    assert.equal(stored.surebetBatchCentSequences[submitted.batch.stateKey].lastSequence, 1);

    for (let index = 0; index < 10; index++) {
      const reserved = await worker.reserveBatch(batch(`definite-abort-${index}`));
      assert.equal(reserved.batch.batchSequence, 2);
      assert.equal(reserved.batch.totalStake, 30);
      assert.equal((await worker.removePersistedBatch(reserved.batch.id, reserved.batch.revision)).ok, true);
      assert.equal(stored.surebetBatchCentSequences[submitted.batch.stateKey].lastSequence, 1);
    }

    const interrupted = await worker.reserveBatch(batch("interrupted-before-post"));
    await worker.mergeReconciliationResult(
      { [interrupted.batch.id]: interrupted.batch.revision },
      {},
      { batches: {}, bookGuards: {}, effects: [] }
    );
    stored.surebetEntries = [worker.entryFromBatch({
      ...interrupted.batch,
      state: "entry-not-sent"
    }, "Reserva recuperada antes do POST")];

    const nextSubmitted = await worker.reserveBatch(batch("next-submitted"));
    assert.equal(nextSubmitted.batch.batchSequence, 2);
    assert.equal(nextSubmitted.batch.totalStake, 30);
    await worker.removePersistedBatch(nextSubmitted.batch.id, nextSubmitted.batch.revision);

    const concurrentA = await worker.reserveBatch(batch("concurrent-abort-a"));
    const concurrentB = await worker.reserveBatch(batch("concurrent-abort-b"));
    assert.deepEqual([concurrentA.batch.batchSequence, concurrentB.batch.batchSequence], [2, 3]);
    await worker.removePersistedBatch(concurrentA.batch.id, concurrentA.batch.revision);
    await worker.removePersistedBatch(concurrentB.batch.id, concurrentB.batch.revision);
    assert.equal(stored.surebetBatchCentSequences[submitted.batch.stateKey].lastSequence, 1);

    const afterOutOfOrderAbort = await worker.reserveBatch(batch("after-out-of-order-abort"));
    assert.equal(afterOutOfOrderAbort.batch.batchSequence, 2);
    assert.equal(afterOutOfOrderAbort.batch.totalStake, 30);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("commit transacional remove do storage um lote concluído no reconciliador", async () => {
  const previousChrome = global.chrome;
  const batch = {
    id: "batch-finished",
    key: "batch-finished",
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    marketId: "market-1",
    kind: "match-odds",
    legs: [{ runnerId: "home" }, { runnerId: "draw" }, { runnerId: "away" }],
    submittedAt: Date.now(),
    state: "accepted",
    revision: 4
  };
  const stored = { surebetBatches: { [batch.id]: batch }, surebetBookGuards: {} };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  try {
    const revisions = worker.snapshotBatchRevisions(stored.surebetBatches);
    assert.deepEqual(revisions, { [batch.id]: 4 });
    const committed = await worker.mergeReconciliationResult(
      revisions,
      {},
      { batches: {}, bookGuards: {} }
    );
    assert.deepEqual(committed.committed, [batch.id]);
    assert.equal(stored.surebetBatches[batch.id], undefined);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

function pendingBatch(id = "batch-pending") {
  return {
    id,
    key: id,
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    eventName: "Casa x Fora",
    marketId: "market-1",
    kind: "match-odds",
    submittedAt: Date.now() - 10_000,
    state: "accepted",
    requiresExactConfirmation: true,
    revision: 1,
    legs: [
      { runnerId: "home", offerId: `${id}-home`, stake: 10, odds: 3.3, matchedBaseline: 0 },
      { runnerId: "draw", offerId: `${id}-draw`, stake: 10, odds: 3.4, matchedBaseline: 0 },
      { runnerId: "away", offerId: `${id}-away`, stake: 10, odds: 3.5, matchedBaseline: 0 }
    ]
  };
}

function openOffersFor(batch) {
  return batch.legs.map((leg) => ({
    id: leg.offerId,
    "event-id": batch.eventId,
    "market-id": batch.marketId,
    "runner-id": leg.runnerId,
    side: "back",
    status: "open",
    odds: leg.odds,
    stake: leg.stake,
    remaining: leg.stake,
    "stake-matched": 0
  }));
}

function offersWithOnlyAwayUnmatched(batch) {
  return openOffersFor(batch).map((offer, index) => index < 2 ? {
    ...offer,
    status: "matched",
    remaining: 0,
    "stake-matched": offer.stake,
    "avg-decimal-odds-matched": offer.odds
  } : offer);
}

function applyPendingMutationIntent(batch, updater) {
  const updated = updater({
    ...batch,
    legs: batch.legs.map((leg) => ({ ...leg }))
  });
  for (const key of Object.keys(batch)) delete batch[key];
  Object.assign(batch, updated);
  return Promise.resolve({ ok: true, batch });
}

function protectionDeps({
  initialQuote,
  finalQuote,
  eventStartAt,
  finalEventStartAt = eventStartAt,
  offers,
  onQueue,
  onPut
}) {
  let freshReads = 0;
  return {
    getFreshMarketQuote: async () => {
      const initial = freshReads++ === 0;
      return {
        event: {
          start: new Date(initial ? eventStartAt : finalEventStartAt).toISOString(),
          status: "open"
        },
        quote: initial ? initialQuote : finalQuote
      };
    },
    fetchInplayInfo: async () => new Map(),
    fetchInplayInfoStrict: async () => new Map(),
    listAllOffers: async () => offers,
    listOffersForBatches: async () => offers,
    readSettings: async () => ({ enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 }),
    withExchangeMutationLock: async (operation) => {
      await onQueue?.();
      return operation();
    },
    updateOfferOnce: async (...args) => {
      await onPut?.(...args);
      return { status: 200, body: { offers: [{ delay: 0 }] } };
    },
    freshReadCount: () => freshReads
  };
}

test("queda forte antes de T-1 não grava WAL, entra na fila ou envia PUT", async () => {
  assert.equal(typeof worker.maybeAcceptMovedOdd, "function");
  const now = Date.now();
  const batch = pendingBatch("batch-waits-final-minute");
  batch.eventStartAt = now + 10 * 60_000;
  const offers = offersWithOnlyAwayUnmatched(batch);
  let intentCalls = 0;
  let queueCalls = 0;
  let strictCalls = 0;
  let putCalls = 0;
  const deps = protectionDeps({
    initialQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.1]),
    finalQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.1]),
    eventStartAt: batch.eventStartAt,
    onQueue: async () => { queueCalls += 1; },
    offers,
    onPut: async () => { putCalls += 1; }
  });
  deps.fetchInplayInfoStrict = async () => {
    strictCalls += 1;
    return new Map();
  };

  const result = await worker.maybeAcceptMovedOdd(
    {},
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    null,
    null,
    async (...args) => {
      intentCalls += 1;
      return applyPendingMutationIntent(...args);
    },
    deps
  );

  assert.equal(deps.freshReadCount(), 1);
  assert.equal(intentCalls, 0);
  assert.equal(queueCalls, 0);
  assert.equal(strictCalls, 0);
  assert.equal(putCalls, 0);
  assert.notEqual(result.didPut, true);
  assert.equal(batch.state, "waiting-final-protection");
  assert.match(result.message || result.reason, /minuto final/i);
  assert.notEqual(batch.repriceConfirmationUnknown, true);
  assert.equal(batch.pendingReprice, undefined);
});

test("fechamento T-1 aborta se a automação for desligada enquanto aguarda a fila", async () => {
  assert.equal(typeof worker.maybeAcceptMovedOdd, "function");
  const now = Date.now();
  const batch = pendingBatch("batch-final-disabled-in-queue");
  batch.eventStartAt = now + 30_000;
  const offers = offersWithOnlyAwayUnmatched(batch);
  let enabled = true;
  let settingsReads = 0;
  let putCalls = 0;
  const deps = protectionDeps({
    initialQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    finalQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    eventStartAt: batch.eventStartAt,
    offers,
    onQueue: async () => { enabled = false; },
    onPut: async () => { putCalls += 1; }
  });
  deps.readSettings = async () => {
    settingsReads += 1;
    return { enabled, prelive: true, commission: 4.5, minRoi: 0.0001 };
  };

  const result = await worker.maybeAcceptMovedOdd(
    {},
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    null,
    null,
    applyPendingMutationIntent,
    deps
  );

  assert.ok(settingsReads >= 2, "settings precisam ser relidas dentro da fila");
  assert.equal(putCalls, 0);
  assert.equal(result.didPut, false);
  assert.match(result.message || result.reason, /desligad/i);
  assert.notEqual(batch.repriceConfirmationUnknown, true);
});

test("fechamento T-1 altera só a perna descoberta e confirma in-play antes do PUT", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-final-strict-success");
  batch.eventStartAt = now + 30_000;
  const offers = offersWithOnlyAwayUnmatched(batch);
  const calls = [];
  let sentPayload = null;
  let dispatchWindow = null;
  const deps = protectionDeps({
    initialQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    finalQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    eventStartAt: batch.eventStartAt,
    offers,
    onQueue: async () => { calls.push("queue"); },
    onPut: async (_config, _token, payload, window) => {
      calls.push("put");
      sentPayload = payload;
      dispatchWindow = window;
    }
  });
  deps.fetchInplayInfoStrict = async () => {
    calls.push("strict");
    return new Map();
  };

  const result = await worker.maybeAcceptMovedOdd(
    {},
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    null,
    null,
    async (...args) => {
      calls.push("wal");
      return applyPendingMutationIntent(...args);
    },
    deps
  );

  assert.equal(result.didPut, true);
  assert.deepEqual(calls, ["wal", "queue", "strict", "put"]);
  assert.deepEqual(sentPayload, { offers: [{
    id: batch.legs[2].offerId,
    "current-odds": 3.5,
    "new-odds": 3.3,
    "current-stake": 10,
    "new-stake": 10
  }] });
  assert.deepEqual(dispatchWindow, {
    notBefore: batch.eventStartAt - 60_000,
    notAfter: batch.eventStartAt
  });
  assert.equal(batch.repriceConfirmationUnknown, true);
  assert.ok(batch.pendingReprice);
  assert.equal(batch.pendingReprice.mode, "force");
  assert.deepEqual(batch.pendingReprice.offers.map((offer) => offer.runnerId), ["away"]);
  assert.equal(batch.mutation?.phase, "response-confirmed");
  assert.equal(batch.state, "force-reprice-sent");
  assert.equal(batch.legs[0].repriceCount, undefined);
  assert.equal(batch.legs[1].repriceCount, undefined);
});

test("fechamento T-1 falha fechado sem status strict ou quando o evento já está live", async () => {
  const cases = [
    {
      name: "endpoint indisponível",
      strict: async () => { throw new Error("endpoint indisponível"); },
      expected: /in-play indisponível/i
    },
    {
      name: "evento live",
      strict: async (batch) => new Map([[
        batch.eventId,
        { eventId: batch.eventId, inPlayMatchStatus: "LIVE" }
      ]]),
      expected: /ao vivo|live/i
    }
  ];

  for (const [index, scenario] of cases.entries()) {
    const now = Date.now();
    const batch = pendingBatch(`batch-final-strict-block-${index}`);
    batch.eventStartAt = now + 30_000;
    const offers = offersWithOnlyAwayUnmatched(batch);
    let putCalls = 0;
    const deps = protectionDeps({
      initialQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
      finalQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
      eventStartAt: batch.eventStartAt,
      offers,
      onPut: async () => { putCalls += 1; }
    });
    deps.fetchInplayInfoStrict = () => scenario.strict(batch);

    const result = await worker.maybeAcceptMovedOdd(
      {},
      { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
      batch,
      offers,
      "",
      null,
      null,
      applyPendingMutationIntent,
      deps
    );

    assert.equal(putCalls, 0, scenario.name);
    assert.equal(result.didPut, false, scenario.name);
    assert.match(result.message || result.reason, scenario.expected, scenario.name);
    assert.equal(batch.repriceConfirmationUnknown, undefined, scenario.name);
    assert.equal(batch.pendingReprice, undefined, scenario.name);
    assert.equal(batch.mutation.phase, "aborted-stale-offer", scenario.name);
    assert.equal(batch.state, "pending", scenario.name);
  }
});

test("fechamento T-1 aborta se a releitura na fila adiar a partida para fora do minuto final", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-final-postponed-in-queue");
  batch.eventStartAt = now + 30_000;
  const offers = offersWithOnlyAwayUnmatched(batch);
  let putCalls = 0;
  const deps = protectionDeps({
    initialQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    finalQuote: queueQuote([100, 100, 100], [3.3, 3.4, 3.3]),
    eventStartAt: batch.eventStartAt,
    finalEventStartAt: now + 10 * 60_000,
    offers,
    onPut: async () => { putCalls += 1; }
  });

  const result = await worker.maybeAcceptMovedOdd(
    {},
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    null,
    null,
    applyPendingMutationIntent,
    deps
  );

  assert.equal(deps.freshReadCount(), 2);
  assert.equal(putCalls, 0);
  assert.equal(result.didPut, false);
  assert.equal(batch.repriceConfirmationUnknown, undefined);
  assert.equal(batch.pendingReprice, undefined);
  assert.equal(batch.mutation.phase, "aborted-stale-offer");
  assert.equal(batch.state, "pending");
  assert.match(result.message || result.reason, /minuto final mudou|recalculando/i);
});

test("PUT pendente antigo com oferta inalterada mantém WAL e não libera retry", () => {
  const now = Date.now();
  const batch = pendingBatch("batch-old-unknown-put");
  const offers = openOffersFor(batch);
  const pendingReprice = {
    at: now - 15_000,
    mode: "safe",
    offers: [{
      id: batch.legs[0].offerId,
      runnerId: batch.legs[0].runnerId,
      currentOdds: 3.3,
      odds: 3.2,
      currentStake: 10,
      stake: 10,
      matchedBefore: 0
    }]
  };
  batch.state = "reprice-confirmation-unknown";
  batch.repriceConfirmationUnknown = true;
  batch.pendingReprice = pendingReprice;
  batch.mutation = { kind: "offers-put", phase: "confirmation-unknown" };
  const states = worker.pendingLegStates(batch, offers);

  const first = worker.reconcileUnknownReprice(batch, states, now);

  assert.equal(first.wait, true);
  assert.equal(first.changed, true);
  assert.equal(batch.state, "exposure-needs-action");
  assert.equal(batch.repriceConfirmationUnknown, true);
  assert.equal(batch.pendingReprice, pendingReprice);
  assert.equal(batch.mutation.phase, "put-inconclusive-stable-get");
  assert.match(first.reason, /sem efeito confirmado|bloqueado/i);

  const second = worker.reconcileUnknownReprice(batch, states, now + 30_000);
  assert.equal(second.wait, true);
  assert.equal(batch.repriceConfirmationUnknown, true);
  assert.equal(batch.pendingReprice, pendingReprice);
  assert.equal(batch.state, "exposure-needs-action");
});

test("PUT inconclusivo é reconciliado antes do book e não atrasa outros lotes", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-unknown-before-book");
  const offers = openOffersFor(batch);
  batch.state = "reprice-confirmation-unknown";
  batch.repriceConfirmationUnknown = true;
  batch.pendingReprice = {
    at: now - 16_000,
    mode: "safe",
    offers: [{
      id: batch.legs[0].offerId,
      runnerId: batch.legs[0].runnerId,
      currentOdds: 3.3,
      odds: 3.2,
      currentStake: 10,
      stake: 10,
      matchedBefore: 0
    }]
  };
  let bookReads = 0;

  const result = await worker.maybeAcceptMovedOdd(
    {},
    { enabled: false, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    null,
    null,
    null,
    {
      getFreshMarketQuote: async () => {
        bookReads += 1;
        throw new Error("book não deveria ser lido");
      }
    }
  );

  assert.equal(bookReads, 0);
  assert.equal(result.changed, true);
  assert.equal(batch.state, "exposure-needs-action");
  assert.equal(batch.repriceConfirmationUnknown, true);
  assert.match(result.message, /bloqueado|sem efeito confirmado/i);
});

test("DELETE em lote usa offer-ids na query e fallback individual", async () => {
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.method, options.body]);
    if (url.includes("/offers?")) {
      throw Object.assign(new Error("bulk não suportado"), { definite: true, status: 405 });
    }
    if (url.endsWith("/b")) {
      throw Object.assign(new Error("já removida"), { definite: true, status: 404 });
    }
    return { status: 204, body: {} };
  };

  const result = await worker.deleteOffersOnce(
    { api: "https://exchange.test" },
    "",
    ["a", "b", "c"],
    { pageRequest: request }
  );
  assert.equal(result.gone, true);
  assert.deepEqual(calls, [
    ["https://exchange.test/v2/offers?offer-ids=a%2Cb%2Cc", "DELETE", undefined],
    ["https://exchange.test/v2/offers/a", "DELETE", undefined],
    ["https://exchange.test/v2/offers/b", "DELETE", undefined],
    ["https://exchange.test/v2/offers/c", "DELETE", undefined]
  ]);
});

test("DELETE bulk Matchbook conclui em uma única chamada documentada", async () => {
  const calls = [];
  const result = await worker.deleteOffersOnce(
    { api: "https://exchange.test" },
    "",
    ["10", "20", "10"],
    {
      pageRequest: async (url, options) => {
        calls.push({ url, options });
        return { status: 200, body: { offers: [] } };
      }
    }
  );

  assert.equal(result.status, 200);
  assert.deepEqual(calls, [{
    url: "https://exchange.test/v2/offers?offer-ids=10%2C20",
    options: { method: "DELETE" }
  }]);
});

test("PUT Matchbook usa somente o contrato oficial de edição", () => {
  const payload = worker.buildMatchbookUpdatePayload([{
    exact: { id: "offer-1" },
    currentOdds: 3.4,
    newOdds: 3.3,
    currentStake: 8.25,
    newStake: 8.25,
    leg: { runnerId: "runner-1" }
  }]);

  assert.deepEqual(payload, { offers: [{
    id: "offer-1",
    "current-odds": 3.4,
    "new-odds": 3.3,
    "current-stake": 8.25,
    "new-stake": 8.25
  }] });
});

test("horário fresco dentro de T-1 inicia DELETE mesmo se o triângulo ainda é surebet", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-fresh-final-window");
  batch.eventStartAt = now + 20 * 60_000;
  const freshStart = now + 30_000;
  const openOffers = openOffersFor(batch);
  const cancelledOffers = openOffers.map((offer) => ({
    ...offer,
    status: "cancelled",
    remaining: 0
  }));
  let walObserved = false;
  let deleteCalls = 0;
  let offerReads = 0;
  let freshReads = 0;
  const persistIntent = async (target, updater) => {
    const next = updater({ ...target });
    Object.assign(target, next, { revision: Number(target.revision || 0) + 1 });
    walObserved = target.state === "cancel-confirmation-unknown" &&
      target.cancelConfirmationUnknown === true &&
      target.mutation?.kind === "offers-delete" &&
      target.mutation?.phase === "dispatching";
    return { ok: true, batch: target };
  };

  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { commission: 4.5, minRoi: 0.0001 },
    batch,
    openOffers,
    "",
    persistIntent,
    {
      getFreshMarketQuote: async () => {
        freshReads += 1;
        return {
          event: { start: new Date(freshStart).toISOString(), status: "open" },
          quote: queueQuote([100, 100, 100])
        };
      },
      listOffersForBatches: async () => {
        offerReads += 1;
        return offerReads === 1 ? openOffers : cancelledOffers;
      },
      deleteOffersOnce: async (_config, _token, ids) => {
        assert.equal(walObserved, true);
        assert.deepEqual(ids, batch.legs.map((leg) => leg.offerId));
        deleteCalls += 1;
        return { status: 200, body: {} };
      },
      withExchangeMutationLock: async (task) => task()
    }
  );

  assert.equal(walObserved, true);
  assert.equal(freshReads, 2, "20 min persistidos exigem leitura inicial e releitura na fila");
  assert.equal(deleteCalls, 1);
  assert.equal(offerReads, 2);
  assert.equal(result.cancelled, true);
  assert.equal(batch.state, "cancelled-unmatched");
  assert.match(batch.lastAction, /Janela final iniciada/);
  assert.ok(Math.abs(batch.eventStartAt - freshStart) < 1_000);
});

test("deadline T-1 ignora idade, backoff e ausência do book para cancelar lote sem casamento", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-deadline-bypass");
  batch.submittedAt = now;
  batch.nextCancelAfter = now + 60_000;
  batch.eventStartAt = now + 30_000;
  const openOffers = openOffersFor(batch);
  const cancelledOffers = openOffers.map((offer) => ({
    ...offer,
    status: "cancelled",
    remaining: 0
  }));
  let deleteCalls = 0;
  let offerReads = 0;
  let freshReads = 0;
  const persistIntent = async (target, updater) => {
    const next = updater({ ...target });
    Object.assign(target, next, { revision: Number(target.revision || 0) + 1 });
    return { ok: true, batch: target };
  };

  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { commission: 4.5, minRoi: 0.0001 },
    batch,
    openOffers,
    "",
    persistIntent,
    {
      getFreshMarketQuote: async () => {
        freshReads += 1;
        return {
          event: { start: new Date(now + 30_000).toISOString(), status: "open" },
          quote: null
        };
      },
      listOffersForBatches: async () => {
        offerReads += 1;
        return offerReads === 1 ? openOffers : cancelledOffers;
      },
      deleteOffersOnce: async (_config, _token, ids) => {
        assert.deepEqual(ids, batch.legs.map((leg) => leg.offerId));
        deleteCalls += 1;
        return { status: 200, body: {} };
      },
      withExchangeMutationLock: async (task) => task()
    }
  );

  assert.equal(freshReads, 1, "T-1 persistido faz somente a releitura obrigatória dentro da fila");
  assert.equal(deleteCalls, 1);
  assert.equal(offerReads, 2);
  assert.equal(result.cancelled, true);
  assert.equal(batch.state, "cancelled-unmatched");
  assert.match(batch.lastAction, /Janela final iniciada/);
});

test("DELETE aborta e limpa o WAL se a automação for desligada durante o gate final", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-delete-disabled-in-queue");
  batch.eventStartAt = now + 30_000;
  const offers = openOffersFor(batch);
  let enabled = true;
  let settingsReads = 0;
  let deleteCalls = 0;

  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    applyPendingMutationIntent,
    {
      readSettings: async () => {
        settingsReads += 1;
        return { enabled, prelive: true, commission: 4.5, minRoi: 0.0001 };
      },
      getFreshMarketQuote: async () => {
        enabled = false;
        return {
          event: { start: new Date(batch.eventStartAt).toISOString(), status: "open" },
          quote: queueQuote([100, 100, 100])
        };
      },
      listOffersForBatches: async () => offers,
      deleteOffersOnce: async () => {
        deleteCalls += 1;
        return { status: 200, body: {} };
      },
      withExchangeMutationLock: async (operation) => operation()
    }
  );

  assert.equal(settingsReads, 2);
  assert.equal(deleteCalls, 0);
  assert.equal(result.cancelled, false);
  assert.equal(result.wait, true);
  assert.equal(batch.cancelConfirmationUnknown, undefined);
  assert.equal(batch.pendingCancel, undefined);
  assert.equal(batch.mutation.phase, "cancel-aborted-automation-disabled");
  assert.match(result.message, /desligada/i);
});

test("DELETE revalida o horário dentro da fila e aborta se o jogo foi adiado para fora de T-1", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-delete-postponed-in-queue");
  batch.eventStartAt = now + 30_000;
  const postponedStart = now + 30 * 60_000;
  const offers = openOffersFor(batch);
  let freshReads = 0;
  let deleteCalls = 0;

  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    applyPendingMutationIntent,
    {
      getFreshMarketQuote: async () => {
        freshReads += 1;
        return {
          event: { start: new Date(postponedStart).toISOString(), status: "open" },
          quote: null
        };
      },
      listOffersForBatches: async () => offers,
      deleteOffersOnce: async () => {
        deleteCalls += 1;
        return { status: 200, body: {} };
      },
      withExchangeMutationLock: async (operation) => operation()
    }
  );

  assert.equal(freshReads, 1, "o único book de T-1 precisa ser relido dentro da fila");
  assert.equal(deleteCalls, 0);
  assert.equal(result.cancelled, false);
  assert.ok(Math.abs(batch.eventStartAt - postponedStart) < 1_000);
  assert.notEqual(batch.cancelConfirmationUnknown, true);
  assert.match(result.message || batch.lastAction, /adiad|hor[aá]rio|janela|recalcul/i);
});

test("DELETE lê as ofertas após o book da fila e preserva perna que casou durante essa espera", async () => {
  const now = Date.now();
  const batch = pendingBatch("batch-matched-while-queue-book-waits");
  batch.eventStartAt = now + 30_000;
  let currentOffers = openOffersFor(batch);
  const events = [];
  let freshReads = 0;
  let offerReads = 0;
  let deleteCalls = 0;
  let resolveQueueBook;
  let signalQueueBookStarted;
  const queueBookStarted = new Promise((resolve) => { signalQueueBookStarted = resolve; });

  const cancellation = worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { commission: 4.5, minRoi: 0.0001 },
    batch,
    currentOffers,
    "",
    applyPendingMutationIntent,
    {
      getFreshMarketQuote: async () => {
        freshReads += 1;
        events.push("book:queue-start");
        signalQueueBookStarted();
        return new Promise((resolve) => { resolveQueueBook = resolve; });
      },
      listOffersForBatches: async () => {
        offerReads += 1;
        events.push("offers:read");
        return currentOffers;
      },
      deleteOffersOnce: async () => {
        deleteCalls += 1;
        events.push("delete");
        return { status: 200, body: {} };
      },
      withExchangeMutationLock: async (operation) => operation()
    }
  );

  await queueBookStarted;
  assert.equal(offerReads, 0, "ofertas não podem ser lidas em paralelo com o book lento");
  currentOffers = currentOffers.map((offer, index) => index === 0 ? {
    ...offer,
    status: "matched",
    remaining: 0,
    "stake-matched": offer.stake,
    "avg-decimal-odds-matched": offer.odds
  } : offer);
  events.push("leg:matched");
  events.push("book:queue-resolve");
  resolveQueueBook({
    event: { start: new Date(batch.eventStartAt).toISOString(), status: "open" },
    quote: queueQuote([100, 100, 100])
  });

  const result = await cancellation;

  assert.equal(freshReads, 1);
  assert.equal(offerReads, 1);
  assert.ok(events.indexOf("book:queue-resolve") < events.indexOf("offers:read"));
  assert.equal(deleteCalls, 0);
  assert.equal(result.cancelled, false);
  assert.equal(result.wait, true);
  assert.equal(batch.state, "exposure-needs-action");
  assert.match(result.message, /casou|exposi[cç][aã]o/i);
});

test("reconciliador prioriza risco, drena ajuste legado e conclui 3/3 sem proteção adicional", async () => {
  const now = Date.now();
  const deadline = now + 30_000;
  const unknown = pendingBatch("urgency-unknown");
  unknown.eventStartAt = deadline;
  unknown.state = "reprice-confirmation-unknown";
  unknown.repriceConfirmationUnknown = true;

  const exposed = pendingBatch("urgency-exposed");
  exposed.eventStartAt = deadline;

  const adjustment = pendingBatch("urgency-final-adjustment");
  adjustment.eventStartAt = deadline;
  adjustment.state = "final-adjustment-pending";
  adjustment.finalReview = {
    reviewAt: deadline - 60_000,
    phase: "waiting-fill",
    attempts: 1,
    baseFills: adjustment.legs.map((leg) => ({
      ...leg,
      side: "back",
      matchedStake: leg.stake,
      matchedOdds: leg.odds,
      remainingStake: 0,
      offerState: "matched",
      matched: true
    })),
    adjustments: [{
      runnerId: "home",
      side: "back",
      offerId: "urgency-adjustment-offer",
       odds: 2,
       stake: 5,
       matchedStake: 0,
       remainingStake: 5,
       offerState: "open",
       matched: false
    }]
  };

  const unmatched = pendingBatch("urgency-unmatched");
  unmatched.eventStartAt = deadline;
  const complete = pendingBatch("urgency-complete");
  complete.eventStartAt = deadline;

  const openUnknown = openOffersFor(unknown);
  const partialExposed = openOffersFor(exposed).map((offer, index) => index === 0 ? {
    ...offer,
    status: "partial",
    remaining: 5,
    "stake-matched": 5,
    "avg-decimal-odds-matched": offer.odds
  } : offer);
  const openUnmatched = openOffersFor(unmatched);
  const freshPartialAdjustment = {
    id: "urgency-adjustment-offer",
    "event-id": adjustment.eventId,
    "market-id": adjustment.marketId,
    "runner-id": "home",
    side: "back",
    status: "partial",
    odds: 2,
    stake: 5,
    remaining: 4,
    "stake-matched": 1,
    "avg-decimal-odds-matched": 2
  };
  const matchedComplete = openOffersFor(complete).map((offer) => ({
    ...offer,
    status: "matched",
    remaining: 0,
    "stake-matched": offer.stake,
    "avg-decimal-odds-matched": offer.odds
  }));
  const allOffers = [
    ...openUnknown,
    ...partialExposed,
    freshPartialAdjustment,
    ...openUnmatched,
    ...matchedComplete
  ];
  const callOrder = [];
  const batches = {
    [complete.id]: complete,
    [unmatched.id]: unmatched,
    [adjustment.id]: adjustment,
    [exposed.id]: exposed,
    [unknown.id]: unknown
  };

  const confirmationPending = {
    ...adjustment,
    state: "final-adjustment-confirmation-pending",
    finalReview: { ...adjustment.finalReview, pendingIntent: { attemptId: "pending" } }
  };
  assert.equal(worker.reconciliationBatchUrgency(confirmationPending, allOffers, now), 1_000);

  await worker.reconcileBatches(
    { appName: "Teste" },
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    batches,
    allOffers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async (_config, _settings, current) => {
        callOrder.push(current.id);
        return { cancelled: false, wait: true, message: "observado" };
      },
      maybeAcceptMovedOdd: async (_config, _settings, current) => {
        callOrder.push(current.id);
        return { changed: false, message: "observado" };
      },
      retireLegacyFinalReview: async (_config, _settings, current) => {
        callOrder.push(current.id);
        return { terminal: false, changed: false, wait: true, message: "observado" };
      }
    }
  );

  assert.deepEqual(callOrder, [
    unknown.id,
    exposed.id,
    adjustment.id,
    unmatched.id
  ]);
  assert.equal(batches[complete.id], undefined);
});

test("cleanup legado respeita backoff sem integrar a fila de entradas pendentes", () => {
  const now = Date.now();
  const legacy = pendingBatch("legacy-cleanup-backoff");
  legacy.legs.forEach((leg) => {
    leg.matched = true;
    leg.matchedStake = leg.stake;
    leg.remainingStake = 0;
    leg.offerState = "matched";
  });
  legacy.matchedCount = 3;
  legacy.finalReview = {
    baseFills: legacy.legs.map((leg) => ({ ...leg })),
    adjustments: [{ runnerId: "home", offerState: "open", matched: false }]
  };
  legacy.legacyFinalCleanup = { nextAttemptAt: now + 30_000 };

  assert.equal(worker.batchReconciliationDue(legacy, now), false);
  assert.equal(worker.batchReconciliationDue(legacy, now + 30_000), true);
  assert.equal(worker.countPendingOriginalBatches({ [legacy.id]: legacy }), 0);
  assert.ok(worker.nextBatchReconciliationDelay({ [legacy.id]: legacy }, now) >= 29_000);
});

test("DELETE incerto permanece em WAL e exige GET antes de qualquer outra mutação", async () => {
  const batch = pendingBatch("batch-delete-unknown");
  const offers = openOffersFor(batch);
  let walObserved = false;
  const persistIntent = async (target, updater) => {
    const next = updater({ ...target });
    Object.assign(target, next, { revision: target.revision + 1 });
    walObserved = target.mutation.phase === "dispatching" && target.cancelConfirmationUnknown === true;
    return { ok: true, batch: target };
  };
  const uncertain = Object.assign(new Error("timeout"), { definite: false });

  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    { commission: 4.5, minRoi: 0.0001 },
    batch,
    offers,
    "",
    persistIntent,
    {
      getFreshMarketQuote: async () => ({ event: {}, quote: queueQuote([10, 10, 10], [2, 2, 2]) }),
      listOffersForBatches: async () => offers,
      deleteOffersOnce: async () => { throw uncertain; },
      withExchangeMutationLock: async (task) => task()
    }
  );

  assert.equal(walObserved, true);
  assert.equal(result.cancelled, false);
  assert.equal(result.wait, true);
  assert.equal(batch.state, "cancel-confirmation-unknown");
  assert.equal(batch.cancelConfirmationUnknown, true);
  assert.equal(batch.mutation.phase, "confirmation-unknown");
});

test("DELETE não é considerado enquanto um PUT anterior está sem confirmação", async () => {
  const batch = {
    ...pendingBatch("batch-put-before-delete"),
    repriceConfirmationUnknown: true,
    state: "reprice-confirmation-unknown"
  };
  let freshReads = 0;
  const result = await worker.maybeCancelUnmatchedBrokenTriangle(
    {},
    {},
    batch,
    openOffersFor(batch),
    "",
    null,
    {
      getFreshMarketQuote: async () => {
        freshReads += 1;
        return null;
      }
    }
  );
  assert.equal(result.cancelled, false);
  assert.equal(freshReads, 0);
});

test("reconciliador não chama PUT após cancelamento pendente de confirmação", async () => {
  const batch = pendingBatch("batch-no-put-after-delete");
  const offers = openOffersFor(batch);
  let putCalls = 0;
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
    { [batch.id]: batch },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({
        cancelled: false,
        changed: true,
        wait: true,
        message: "aguardando DELETE"
      }),
      maybeAcceptMovedOdd: async () => {
        putCalls += 1;
        return { changed: true };
      }
    }
  );

  assert.equal(putCalls, 0);
  assert.ok(result.batches[batch.id]);
  assert.equal(result.effects[0].entry.status, "aguardando DELETE");
});

test("commit por revisão aceita WAL e descarta efeitos de resultado concorrente", async () => {
  const previousChrome = global.chrome;
  const batch = pendingBatch("batch-wal");
  const stored = { surebetBatches: { [batch.id]: batch }, surebetBookGuards: {} };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  try {
    const wal = await worker.patchPersistedBatch(
      batch.id,
      (current) => ({ ...current, state: "reprice-confirmation-unknown" }),
      1
    );
    assert.equal(wal.batch.revision, 2);
    const committed = await worker.mergeReconciliationResult(
      { [batch.id]: 2 },
      {},
      {
        batches: { [batch.id]: { ...wal.batch, state: "pending" } },
        bookGuards: {},
        guardOwners: {}
      }
    );
    assert.deepEqual(committed.committed, [batch.id]);
    assert.equal(stored.surebetBatches[batch.id].revision, 3);

    const stateKey = batch.stateKey;
    const conflict = await worker.mergeReconciliationResult(
      { [batch.id]: 2 },
      {},
      {
        batches: {},
        bookGuards: { [stateKey]: { stateKey, matchedAt: Date.now() } },
        guardOwners: { [stateKey]: batch.id }
      }
    );
    assert.deepEqual(conflict.committed, []);
    assert.equal(stored.surebetBookGuards[stateKey], undefined);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("reconciliador atualiza a revisão esperada depois de gravar o WAL", async () => {
  const previousChrome = global.chrome;
  const batch = pendingBatch("batch-wal-integration");
  const offers = openOffersFor(batch);
  const stored = { surebetBatches: { [batch.id]: batch }, surebetBookGuards: {} };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  try {
    const reconciled = await worker.reconcileBatches(
      { appName: "Teste" },
      { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 },
      { [batch.id]: { ...batch, legs: batch.legs.map((leg) => ({ ...leg })) } },
      offers,
      {},
      "",
      new Map(),
      false,
      {
        maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
        maybeAcceptMovedOdd: async (...args) => {
          const currentBatch = args[2];
          const persistIntent = args[7];
          const wal = await persistIntent(currentBatch, (current) => ({
            ...current,
            state: "reprice-confirmation-unknown",
            mutation: { kind: "offers-put", phase: "dispatching" }
          }));
          assert.equal(wal.ok, true);
          return { changed: true, message: "WAL gravado" };
        }
      }
    );
    assert.equal(reconciled.commitRevisions[batch.id], 2);
    assert.equal(stored.surebetBatches[batch.id].revision, 2);

    const merged = await worker.mergeReconciliationResult(
      reconciled.commitRevisions,
      {},
      reconciled
    );
    assert.deepEqual(merged.committed, [batch.id]);
    assert.equal(stored.surebetBatches[batch.id].revision, 3);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("efeitos de reconciliação rodam somente depois do commit do lote", async () => {
  const calls = [];
  const effects = [
    { batchId: "committed", entry: { id: "entry-1" }, reportBatch: { id: "batch-1" } },
    { batchId: "conflict", entry: { id: "entry-2" }, notification: { title: "x", message: "y", kind: "matched" } }
  ];
  await worker.applyReconciliationEffects({}, effects, ["committed"], {
    upsertEntry: async (entry) => calls.push(["entry", entry.id]),
    report: async (_config, batch) => calls.push(["report", batch.id]),
    notify: async () => calls.push(["notify"])
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["entry", "entry-1"], ["report", "batch-1"]]);
});

test("conclusão grava outbox no mesmo commit que remove o lote", async () => {
  const previousChrome = global.chrome;
  const batch = pendingBatch("batch-durable-effect");
  const stored = {
    surebetBatches: { [batch.id]: batch },
    surebetBookGuards: {},
    surebetReconciliationEffects: {}
  };
  global.chrome = {
    storage: {
      local: {
        get: async (defaults) => ({ ...defaults, ...stored }),
        set: async (patch) => Object.assign(stored, patch)
      }
    }
  };
  try {
    const effect = {
      batchId: batch.id,
      final: true,
      entry: { id: batch.id, status: "3 backs casados" },
      reportBatch: batch
    };
    const merged = await worker.mergeReconciliationResult(
      { [batch.id]: 1 },
      {},
      { batches: {}, bookGuards: {}, guardOwners: {}, effects: [effect] }
    );
    assert.deepEqual(merged.committed, [batch.id]);
    assert.equal(stored.surebetBatches[batch.id], undefined);
    assert.ok(stored.surebetReconciliationEffects[`final:${batch.id}`]);

    const calls = [];
    await worker.drainReconciliationEffectOutbox({}, {
      upsertEntry: async (entry) => calls.push(["entry", entry.id]),
      report: async (_config, reportBatch) => calls.push(["report", reportBatch.id]),
      notify: async () => calls.push(["notify"])
    });
    assert.deepEqual(calls, [["entry", batch.id], ["report", batch.id]]);
    assert.equal(stored.surebetReconciliationEffects[`final:${batch.id}`], undefined);
  } finally {
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
  }
});

test("GET final do PUT recusa odd ou remaining que mudaram na fila", () => {
  const batch = pendingBatch("batch-final-put");
  const offers = openOffersFor(batch);
  const plan = {
    leg: batch.legs[0],
    exact: offers[0],
    currentOdds: offers[0].odds,
    currentStake: offers[0].remaining,
    newOdds: offers[0].odds,
    newStake: offers[0].remaining
  };
  assert.equal(worker.validateRepricePlans(batch, [plan], offers).ok, true);
  assert.equal(
    worker.validateRepricePlans(batch, [plan], [{ ...offers[0], remaining: 9 }, ...offers.slice(1)]).ok,
    false
  );
});
