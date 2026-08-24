const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadWorker() {
  const sandbox = {
    self: {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    AbortController,
    crypto: globalThis.crypto
  };
  vm.createContext(sandbox);
  const source = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  vm.runInContext(source, sandbox, { filename: "worker.js" });
  return sandbox.self.__SUREBET_BETESPECIAL_MIXED_TEST__;
}

const api = loadWorker();

function live(minute, status = "LIVE") {
  return { minute, status, inPlayMatchStatus: status };
}

function event(start, liveNow = false) {
  return { id: "event-1", live: liveNow, status: "open", start };
}

function matchedState(runnerId, stake, odds) {
  return {
    leg: { runnerId, matched: true, matchedStake: stake, matchedOdds: odds, stake, odds },
    exact: { id: `offer-${runnerId}` },
    exactValid: true,
    state: "matched",
    matchedStake: stake,
    matchedOdds: odds,
    remaining: 0,
    currentOdds: odds
  };
}

function openState(runnerId, remaining, odds) {
  return {
    leg: { runnerId, matched: false, matchedStake: 0, matchedOdds: odds, stake: remaining, odds },
    exact: { id: `offer-${runnerId}` },
    exactValid: true,
    state: "open",
    matchedStake: 0,
    matchedOdds: odds,
    remaining,
    currentOdds: odds
  };
}

function quote(awayOdds, liquidity = 500) {
  return {
    home: { runnerId: "home", odds: 4, levels: [{ odds: 4, liquidity }] },
    draw: { runnerId: "draw", odds: 4, levels: [{ odds: 4, liquidity }] },
    away: { runnerId: "away", odds: awayOdds, levels: [{ odds: awayOdds, liquidity }] }
  };
}

test("pré-live abre aos 20 minutos e fecha aos 5 minutos", () => {
  const now = Date.parse("2026-08-20T11:40:00Z");
  assert.equal(api.evaluatePreliveState(event("2026-08-20T12:00:00Z"), null, now).ok, true);
  assert.equal(api.evaluatePreliveState(event("2026-08-20T12:00:00.001Z"), null, now).ok, false);
  assert.equal(api.evaluatePreliveState(event("2026-08-20T11:45:00.001Z"), null, now).ok, true);
  assert.equal(api.evaluatePreliveState(event("2026-08-20T11:45:00Z"), null, now).ok, false);
});

test("intervalo aceita entrada e força proteção imediatamente após exposição", () => {
  const batch = { phase: "halftime", matchedCount: 1, legs: [{ matched: true, matchedStake: 2 }] };
  const halftime = api.evaluatePreliveState(event("2026-08-20T12:00:00Z", true), live(45, "HALF TIME"));
  assert.equal(halftime.ok, true);
  assert.equal(halftime.entryMode, "halftime");
  assert.equal(api.pendingRepriceMode(batch, halftime), "force");
  const suspended = api.evaluatePreliveState(event("2026-08-20T12:00:00Z", true), live(45, "SUSPENDED"));
  assert.equal(suspended.suspended, true);
  assert.equal(api.pendingRepriceMode(batch, suspended), "blocked");
});

test("pré-live força proteção aos 4 minutos e mantém ajuste seguro antes disso", () => {
  const now = Date.parse("2026-08-20T11:56:00Z");
  const batch = { phase: "prelive", matchedCount: 1, legs: [{ matched: true, matchedStake: 2 }] };
  const atFour = api.evaluatePreliveState(event("2026-08-20T12:00:00Z"), null, now);
  assert.equal(atFour.ok, false);
  assert.equal(api.pendingRepriceMode(batch, atFour), "force");
  const beforeFour = api.evaluatePreliveState(event("2026-08-20T12:00:00.001Z"), null, now);
  assert.equal(api.pendingRepriceMode(batch, beforeFour), "safe");
});

test("drift positivo eleva a odd e reduz a stake para equalizar o lucro", () => {
  const states = [matchedState("home", 25, 4), matchedState("draw", 25, 4), openState("away", 60, 2.05)];
  const matchedOnly = api.matchedOnlyBatchEconomics(states, 4.5);
  const result = api.buildRepricePlans(states, quote(2.24), { commission: 4.5, minRoi: 0.1 }, "force", matchedOnly);
  assert.equal(result.ok, true);
  assert.equal(result.projections.length, 1);
  assert.equal(result.projections[0].newOdds, 2.24);
  assert.ok(result.projections[0].newStake < 60);
  assert.ok(result.economics.netProfit > matchedOnly.netProfit);
  assert.ok(result.spread <= 0.1);
});

test("drift negativo aceita prejuízo apenas quando reduz a pior exposição", () => {
  const states = [matchedState("home", 25, 4), matchedState("draw", 25, 4), openState("away", 60, 2.05)];
  const matchedOnly = api.matchedOnlyBatchEconomics(states, 4.5);
  const result = api.buildRepricePlans(states, quote(1.8), { commission: 4.5, minRoi: 0.1 }, "force", matchedOnly);
  assert.equal(result.ok, true);
  assert.equal(result.projections[0].newOdds, 1.8);
  assert.ok(result.projections[0].newStake <= 60);
  assert.ok(result.economics.netProfit < 0);
  assert.ok(result.economics.netProfit > matchedOnly.netProfit);
});

test("correção nunca amplia a stake além do restante autorizado", () => {
  const states = [matchedState("home", 25, 4), matchedState("draw", 25, 4), openState("away", 20, 1.6)];
  const matchedOnly = api.matchedOnlyBatchEconomics(states, 4.5);
  const result = api.buildRepricePlans(states, quote(1.6), { commission: 4.5, minRoi: 0.1 }, "force", matchedOnly);
  assert.equal(result.ok, true);
  assert.ok(result.projections[0].newStake <= 20);
});

test("oferta terminal exige dois GETs exatos antes de autorizar reposição", () => {
  const batch = { legs: [{ runnerId: "away", stake: 10 }] };
  const state = {
    leg: batch.legs[0],
    exact: { id: "old-away", status: "cancelled" },
    exactValid: true,
    state: "cancelled",
    matchedStake: 4,
    matchedOdds: 3,
    remaining: 0,
    currentOdds: 3
  };
  const first = api.observeTerminalReplacement(batch, [state]);
  assert.equal(first.waiting, true);
  assert.equal(first.ready.length, 0);
  const second = api.observeTerminalReplacement(batch, [state]);
  assert.equal(second.ready.length, 1);
  assert.equal(second.ready[0].deficit, 6);
});

test("reposição incerta só é correlacionada por customer-ref e runner exatos", () => {
  const batch = {
    eventId: "event-1",
    marketId: "market-1",
    state: "replacement-confirmation-unknown",
    legs: [{ runnerId: "away", offerId: "old-away" }],
    replacementIntent: {
      intentId: "intent-1",
      items: [{ runnerId: "away", oldOfferId: "old-away", applied: false, offerId: "" }]
    }
  };
  const wrong = api.reconcileReplacementIntent(batch, [{
    id: "manual-away", "event-id": "event-1", "market-id": "market-1",
    "runner-id": "away", side: "back", "customer-ref": "outro"
  }]);
  assert.equal(wrong.wait, true);
  assert.equal(batch.legs[0].offerId, "old-away");
  const exact = api.reconcileReplacementIntent(batch, [{
    id: "new-away", "event-id": "event-1", "market-id": "market-1",
    "runner-id": "away", side: "back", "customer-ref": "intent-1"
  }]);
  assert.equal(exact.wait, true);
  assert.equal(batch.legs[0].offerId, "new-away");
  assert.equal(batch.replacementIntent, undefined);
});

test("resposta compactada sem runner não associa IDs por posição", () => {
  const legs = [{ runnerId: "home" }, { runnerId: "draw" }, { runnerId: "away" }];
  const attached = api.attachCreatedOfferIds(legs, { offers: [{ id: "unknown-id" }] });
  assert.equal(attached, 0);
  assert.ok(legs.every((leg) => !leg.offerId));
});

test("POST inicial sem IDs é reatado somente por referência proprietária única", () => {
  const batch = {
    eventId: "event-1",
    marketId: "market-1",
    legs: [{ runnerId: "home", ownerCustomerRef: "batch-1" }]
  };
  assert.equal(api.rebindOwnedOffers(batch, [{
    id: "manual", "event-id": "event-1", "market-id": "market-1",
    "runner-id": "home", side: "back", "customer-ref": "manual"
  }]), false);
  assert.equal(api.rebindOwnedOffers(batch, [{
    id: "owned", "event-id": "event-1", "market-id": "market-1",
    "runner-id": "home", side: "back", "customer-ref": "batch-1"
  }]), true);
  assert.equal(batch.legs[0].offerId, "owned");
});

test("contrato da extensão permanece isolado", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "manifest.json"), "utf8"));
  const config = fs.readFileSync(path.join(__dirname, "..", "config.js"), "utf8");
  const panel = fs.readFileSync(path.join(__dirname, "..", "content", "panel.js"), "utf8");
  const worker = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  assert.equal(manifest.version, "1.9.9");
  assert.match(config, /surebet-betespecial-mixed/);
  assert.match(config, /catalogRefreshIntervalMs:\s*30_000/);
  assert.match(config, /hotScanMinIntervalMs:\s*100/);
  assert.match(config, /hotScanMaxIntervalMs:\s*250/);
  assert.match(panel, /SBEL_GET_STATE/);
  assert.doesNotMatch(panel, /SBE_GET_STATE/);
  assert.match(panel, /Pré-live 20:00–05:01/);
  assert.match(panel, /Controle ADM/);
  assert.match(panel, /Jogos próximos/);
  assert.match(panel, /books lidos/);
  assert.match(panel, /v1\.9\.9/);
  assert.match(panel, /data-bank-pct/);
  assert.match(panel, /data-sound/);
  assert.match(panel, /Alerta sonoro/);
  assert.match(panel, /SBEL_PLAY_SOUND/);
  assert.match(panel, /opsChanged && !status\.scanning/);
  assert.match(panel, /type="range"/);
  assert.doesNotMatch(panel, /data-balance-via/);
  assert.doesNotMatch(panel, /Fonte:/);
  assert.equal((panel.match(/type="checkbox"/g) || []).length, 2);
  assert.match(worker, /minRoi: 0\.05/);
  assert.match(worker, /L1_USABLE_RATIO = 0\.85/);
  assert.match(worker, /HEADER_BALANCE_MIN_INTERVAL_MS = 6_000/);
  assert.match(worker, /SNAPSHOT_REUSE_MAX_AGE_MS = 2_000/);
  assert.doesNotMatch(worker, /querySelectorAll\("body \*"\)/);
  assert.doesNotMatch(worker, /hotSnapshot \|\| await getFreshMarketQuote/);
});

test("leitor de saldo aceita R$ antes e depois do valor", () => {
  assert.equal(api.parseBetEspecialBalanceText("R$ 1.848,80"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("1.848,80 R$"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("R$1.848,80"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("1.848,80R$"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("R$\u00a01,848.80"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("1,848.80\u00a0R$"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("Saldo 1.848,80 R$"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("Saldo disponível R$ 1.848,80"), 1848.8);
  assert.equal(api.parseBetEspecialBalanceText("80,50 R$"), 80.5);
  assert.equal(api.parseBetEspecialBalanceText("R$ 80.50"), 80.5);
  assert.equal(api.parseBetEspecialBalanceText("1.848,80"), null);
  assert.equal(api.parseBetEspecialBalanceText("Gabycamposm7 104,47 R$"), 104.47);
  assert.equal(api.parseBetEspecialBalanceText("Gabycamposm7104,47 R$"), null);
  assert.equal(api.parseBetEspecialBalanceText("104,47 R$"), 104.47);
  assert.equal(api.parseBetEspecialBalanceText("2024,38 R$"), 2024.38);
  assert.equal(api.parseBetEspecialBalanceText("Gabycamposm7 2024,38 R$"), 2024.38);
  assert.equal(api.parseBetEspecialBalanceText("R$ 2024,38"), 2024.38);
  assert.equal(api.parseBetEspecialBalanceText("Gabycamposm72024,38 R$"), null);
});

test("percentual da banca é configurável e limitado entre 1 e 100", () => {
  assert.equal(api.sanitizeSettings({ preliveBankPct: 35 }).preliveBankPct, 35);
  assert.equal(api.sanitizeSettings({ preliveBankPct: 0 }).preliveBankPct, 1);
  assert.equal(api.sanitizeSettings({ preliveBankPct: 140 }).preliveBankPct, 100);
  assert.equal(api.sanitizeSettings({}).preliveBankPct, 100);
  const calculation = api.calculateOrder(
    quote(4),
    100,
    "live",
    { preliveBankPct: 25, commission: 4.5, minRoi: 0.05 }
  );
  assert.equal(calculation.ok, true);
  assert.ok(calculation.totalStake <= 25);
  assert.ok(calculation.totalStake >= 24.9);
});

test("entrada usa somente a primeira camada e não amplia stake na profundidade", () => {
  const layered = quote(4);
  for (const leg of [layered.home, layered.draw, layered.away]) {
    leg.levels = [
      { odds: 4, liquidity: 2 },
      { odds: 3.8, liquidity: 100 }
    ];
  }
  const top = api.entryTopLayerQuote(layered);
  const calculation = api.calculateOrder(top, 1_000, "live", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.05
  });
  assert.equal(calculation.ok, true);
  assert.ok(calculation.totalStake < 6.1);
  assert.ok(calculation.legs.every((leg) => leg.depthLevels === 1));
});

test("L1 útil de 85% recusa perna rasa demais", () => {
  assert.equal(api.usableL1(5), 4.25);
  assert.equal(api.usableL1(1), 0.85);
  const thin = quote(4, 1);
  const result = api.calculateOrder(thin, 1_000, "prelive", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.05
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /folga de liquidez/);
});

test("margens rasas acima de 0,05% são aceitas", () => {
  const shallow = {
    home: { runnerId: "home", odds: 1.49, levels: [{ odds: 1.49, liquidity: 100 }] },
    draw: { runnerId: "draw", odds: 4.20, levels: [{ odds: 4.20, liquidity: 100 }] },
    away: { runnerId: "away", odds: 12, levels: [{ odds: 12, liquidity: 100 }] }
  };
  const result = api.calculateOrder(shallow, 100, "live", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.05
  });
  assert.equal(result.ok, true);
  assert.ok(result.roi >= 0.05);
});

test("margens líquidas abaixo de 0,05% continuam bloqueadas", () => {
  const belowMinimum = {
    home: { runnerId: "home", odds: 3.001, levels: [{ odds: 3.001, liquidity: 100 }] },
    draw: { runnerId: "draw", odds: 3.001, levels: [{ odds: 3.001, liquidity: 100 }] },
    away: { runnerId: "away", odds: 3.001, levels: [{ odds: 3.001, liquidity: 100 }] }
  };
  const result = api.calculateOrder(belowMinimum, 100, "prelive", {
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.05
  });
  assert.equal(result.ok, false);
  assert.match(result.reason, /ROI líquido mínimo de 0\.05%/);
});

test("confirmação rejeita odd alterada ou perda superior a 20% da liquidez", () => {
  const first = api.entryTopLayerQuote(quote(4, 100));
  assert.equal(api.entryQuoteStable(first, api.entryTopLayerQuote(quote(4, 80))), true);
  assert.equal(api.entryQuoteStable(first, api.entryTopLayerQuote(quote(4, 79))), false);
  assert.equal(api.entryQuoteStable(first, api.entryTopLayerQuote(quote(3.99, 100))), false);
});

test("scanner usa a função existente de validação live em todos os gates", () => {
  const worker = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  assert.doesNotMatch(worker, /\bevaluateLiveState\s*\(/);
  assert.ok((worker.match(/\bevaluatePreliveState\s*\(/g) || []).length >= 8);
});

test("book pré-live só entra na fila durante a janela e intervalo pode aquecer", () => {
  const start = "2026-08-20T12:00:00Z";
  const warm = api.hotEventDescriptor(event(start), null, Date.parse("2026-08-20T11:36:00Z"));
  assert.equal(warm, null);
  assert.equal(api.hotEventDescriptor(event(start), null, Date.parse("2026-08-20T11:29:59Z")), null);
  const active = api.hotEventDescriptor(event(start), null, Date.parse("2026-08-20T11:40:00Z"));
  assert.equal(active?.entryReady, true);
  const nearHalftime = api.hotEventDescriptor(event(start, true), live(42, "LIVE"), Date.parse("2026-08-20T12:42:00Z"));
  assert.equal(nearHalftime?.entryReady, false);
  assert.equal(api.hotEventDescriptor(event(start, true), live(60, "LIVE"), Date.parse("2026-08-20T13:00:00Z")), null);
});

test("feed in-play preserva intervalo mesmo fora do catálogo pré-live", () => {
  const now = Date.parse("2026-08-20T12:45:00Z");
  const inplay = new Map([["live-ht", live(45, "HALF TIME")]]);
  const queue = api.selectHotQueue([], inplay, now, 18, 0);
  assert.equal(queue.total, 1);
  assert.equal(queue.selected[0].eventId, "live-ht");
  assert.equal(queue.selected[0].entryReady, true);
});

test("eventos aptos têm prioridade absoluta sobre aquecimento do intervalo", () => {
  const now = Date.parse("2026-08-20T11:40:00Z");
  const ready = [{ ...event("2026-08-20T12:00:00Z"), id: "ready-1" }];
  const inplay = new Map([
    ["warm-1", live(40, "LIVE")],
    ["warm-2", live(42, "LIVE")],
    ["warm-3", live(44, "LIVE")]
  ]);
  const queue = api.selectHotQueue(ready, inplay, now, 2, 0);
  assert.equal(queue.selected.length, 2);
  assert.equal(queue.selected[0].eventId, "ready-1");
  assert.equal(queue.selected[0].entryReady, true);
});

test("fila quente alterna lotes e usa cadência adaptativa de 100 a 250 ms", () => {
  const now = Date.parse("2026-08-20T11:40:00Z");
  const events = Array.from({ length: 25 }, (_, index) => ({ ...event("2026-08-20T12:00:00Z"), id: `event-${index}` }));
  const first = api.selectHotQueue(events, new Map(), now, 18, 0);
  const second = api.selectHotQueue(events, new Map(), now, 18, first.nextCursor);
  assert.equal(first.total, 25);
  assert.equal(first.selected.length, 18);
  assert.notEqual(first.selected[0].eventId, second.selected[0].eventId);
  assert.equal(api.hotScanDelay(3, 1, { hotScanMinIntervalMs: 100 }), 100);
  assert.equal(api.hotScanDelay(3, 0, { hotScanMaxIntervalMs: 250 }), 250);
  assert.equal(api.hotScanDelay(0, 0, { scanIntervalMs: 2000 }), 2000);
});

test("descoberta geral não baixa profundidade do book", () => {
  const worker = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  const start = worker.indexOf("async function listAllEvents");
  const end = worker.indexOf("function eventItems", start);
  const discovery = worker.slice(start, end);
  assert.doesNotMatch(discovery, /price-depth/);
  assert.match(worker, /catalogRefreshIntervalMs/);
  assert.match(worker, /getFreshMarketQuote/);
});

test("catálogo mantém somente 25:00–05:01 e encerra cedo quando ordenado", () => {
  const now = Date.parse("2026-08-20T11:40:00Z");
  const page = [
    { ...event("2026-08-20T11:45:00Z"), id: "close-boundary" },
    { ...event("2026-08-20T11:45:00.001Z"), id: "inside-close" },
    { ...event("2026-08-20T12:05:00Z"), id: "inside-upper" },
    { ...event("2026-08-20T12:05:00.001Z"), id: "past-upper" }
  ];
  const result = api.analyzeCatalogPage(page, now);
  assert.deepEqual(Array.from(result.relevant, (item) => item.id), ["inside-close", "inside-upper"]);
  assert.equal(result.orderingValid, true);
  assert.equal(result.canStop, true);
});

test("catálogo não faz early-stop com horário ausente ou fora de ordem", () => {
  const now = Date.parse("2026-08-20T11:40:00Z");
  const reversed = api.analyzeCatalogPage([
    { ...event("2026-08-20T12:05:00.001Z"), id: "past-upper" },
    { ...event("2026-08-20T12:00:00Z"), id: "regression" }
  ], now);
  assert.equal(reversed.orderingValid, false);
  assert.equal(reversed.canStop, false);
  const missing = api.analyzeCatalogPage([{ id: "missing" }], now);
  assert.equal(missing.orderingValid, false);
  assert.equal(missing.canStop, false);
});

test("catálogo vazio respeita cache e não dispara paginação em cada ciclo", () => {
  const worker = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  const start = worker.indexOf("async function discoverySnapshot");
  const end = worker.indexOf("function hotEventDescriptor", start);
  const discovery = worker.slice(start, end);
  assert.doesNotMatch(discovery, /!discoveryCatalog\.events\.length/);
  assert.match(discovery, /Array\.isArray\(catalogResult\.events\)/);
});

test("entrada usa depth 1 e proteção usa somente depth 2", () => {
  const worker = fs.readFileSync(path.join(__dirname, "..", "worker.js"), "utf8");
  assert.match(worker, /ENTRY_FRESH_PRICE_DEPTH\s*=\s*1/);
  assert.match(worker, /CORRECTION_PRICE_DEPTH\s*=\s*2/);
  assert.doesNotMatch(worker, /CORRECTION_PRICE_DEPTH\s*=\s*10/);
});
