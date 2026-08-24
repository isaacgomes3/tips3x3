const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

global.self = global;
require("../worker.js");
const worker = global.__LCB_TEST__;
const root = path.resolve(__dirname, "..");

test("operação preserva Lay, responsabilidade e resultado", () => {
  const operation = worker.operationFromBatch({
    id: "op-1", eventId: "e1", eventName: "Casa vs Fora", marketId: "m1",
    runnerId: "r1", targetScore: "0-0", liveScore: "1-0", minute: 61,
    odds: 150, stake: 6.71, liability: 999.79, expectedProfit: 6.52,
    matchedStake: 6.71, remainingStake: 0, state: "completed", realizedProfit: 6.52
  }, "final");
  assert.equal(operation.marketName, "Resultado Correto · Lay 0-0");
  assert.equal(operation.legs[0].selection, "Lay 0-0");
  assert.equal(operation.realizedProfit, 6.52);
  assert.match(operation.message, /placar 1-0/);
  assert.match(operation.message, /responsabilidade R\$ 999,79/);
});

test("leitor de saldo aceita real antes ou depois do valor", () => {
  assert.equal(worker.parseDisplayedBrl("R$ 1.895,90"), 1895.9);
  assert.equal(worker.parseDisplayedBrl("1.895,90 R$"), 1895.9);
  assert.equal(worker.parseDisplayedBrl("Gabriela 1895,90 R$"), 1895.9);
  assert.equal(worker.parseDisplayedBrl("Gabycamposm7 1894,51 R$"), 1894.51);
  assert.equal(worker.parseDisplayedBrl("Gabycamposm71894,51 R$"), null);
  assert.equal(worker.parseDisplayedBrl("R$ 1,895.90"), 1895.9);
  assert.equal(worker.parseDisplayedBrl("sem saldo"), null);
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /Array\.from\(element\.children/);
  assert.doesNotMatch(source, /querySelectorAll\("body \*"\)/);
  assert.match(source, /elementsFromPoint/);
  assert.match(source, /HEADER_BALANCE_THROTTLE_MS = 6_000/);
});

test("oferta própria exige identidade exata e lado Lay", () => {
  const batch = { eventId: "e", marketId: "m", runnerId: "r", offerId: "o1", betId: "", odds: 120, stake: 8.41 };
  const exact = { id: "o1", "event-id": "e", "market-id": "m", "runner-id": "r", side: "lay", odds: 120, stake: 8.41 };
  assert.equal(worker.findBatchOffer([exact], batch), exact);
  assert.equal(worker.findBatchOffer([{ ...exact, side: "back" }], batch), null);
  assert.equal(worker.findBatchOffer([{ ...exact, "runner-id": "outro" }], batch), null);
});

test("casamento parcial e total são classificados sem inventar fill", () => {
  assert.equal(worker.classifyOffer({ status: "open", remaining: 2, matchedStake: 1 }), "partial");
  assert.equal(worker.classifyOffer({ status: "matched", remaining: 0, matchedStake: 3 }), "matched");
  assert.equal(worker.classifyOffer({ status: "cancelled", remaining: 0 }), "cancelled");
});

test("evento removido pela BetBra não é tratado como aberto", () => {
  assert.equal(worker.classifyEventSettlement({}), "missing");
  assert.equal(worker.classifyEventSettlement({ status: "open" }), "open");
  assert.equal(worker.classifyEventSettlement({ status: "finished" }), "finished");
  assert.equal(worker.classifyEventSettlement({ "event-status": "Finalizado" }), "finished");
  assert.equal(worker.classifyEventSettlement({ status: "cancelled" }), "void");
  assert.equal(worker.classifyEventSettlement({
    status: "open",
    markets: [{ status: "settled" }, { status: "closed" }]
  }), "open");
});

test("corpo vazio aciona confirmação final no servidor", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /lucro-certo\/settlement/);
  assert.match(source, /home:\s*String\(batch\?\.home/);
  assert.match(source, /away:\s*String\(batch\?\.away/);
  assert.match(source, /start:\s*String\(batch\?\.start/);
  assert.match(source, /finalScore:\s*String\(remote\?\.finalScore/);
});

test("confirmação fresca fica imediatamente antes de autorização, commit e POST", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  const authorize = source.indexOf('control().authorize(config, "open_batch"');
  const confirm = source.indexOf('control().request(config, "lucro-certo/confirm"');
  const commit = source.indexOf("control().commitMutation(config");
  const post = source.indexOf('pageRequest(`${config.api}/offers`');
  assert.ok(confirm > 0 && confirm < authorize);
  assert.ok(authorize < commit && commit < post);
  assert.match(source, /reuseCurrentLease:\s*true/);
  assert.match(source, /side:\s*"lay"/);
  assert.match(source, /"keep-in-play": false/);
});

test("manifesto e configuração mantêm produto, faixa e isolamento", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
  const config = fs.readFileSync(path.join(root, "config.js"), "utf8");
  const worker = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.equal(manifest.name, "Lucro Certo BetBra");
  assert.equal(manifest.version, "1.7.72");
  assert.match(config, /product:\s*"lucro-certo-betbra-live"/);
  assert.match(config, /scanIntervalMs:\s*750/);
  assert.doesNotMatch(worker, /localEnabled:\s*settings\.enabled,\s*force:\s*true/);
  assert.match(config, /minMinute:\s*45/);
  assert.match(config, /maxMinute:\s*98/);
  assert.match(config, /minLayOdds:\s*500/);
  assert.match(config, /maxLayOdds:\s*1000/);
  assert.doesNotMatch(config, /fixedLiability/);
});

test("entrada apenas é exposta se tiver estado confirmado em mercado", () => {
  const visible = worker.shouldExposeEntry({
    id: "a", state: "accepted", offerId: "offer-1", betId: "", eventName: "Casa x Fora", minute: 60
  });
  const hiddenUnknown = worker.shouldExposeEntry({
    id: "b", state: "confirmation-unknown", offerId: "offer-1", betId: "", eventName: "Casa x Fora", minute: 60
  });
  const hiddenWithoutIdentity = worker.shouldExposeEntry({
    id: "c", state: "accepted", offerId: "", betId: "", eventName: "Casa x Fora", minute: 60
  });
  assert.equal(visible, true);
  assert.equal(hiddenUnknown, false);
  assert.equal(hiddenWithoutIdentity, false);
});

test("entryFromBatch carrega identidade da oferta para persistência segura", () => {
  const entry = worker.entryFromBatch({
    id: "op-2", offerId: "off-9", betId: "bet-9", eventName: "Casa x Fora",
    targetScore: "2-1", liveScore: "1-0", minute: 78, odds: 145, stake: 14.2, liability: 100,
    eventBudget: 200, reusesMarketExposure: true, expectedProfit: 1.2, realizedProfit: null,
    finalScore: "", matchedStake: 0.11, remainingStake: 12.3, state: "accepted"
  });
  assert.equal(entry.offerId, "off-9");
  assert.equal(entry.betId, "bet-9");
});

test("botão injeta o painel em aba já aberta quando o content script ainda não existe", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /chrome\.scripting\.insertCSS/);
  assert.match(source, /files: \["content\/panel\.js"\]/);
  assert.match(source, /LCB_SHOW_PANEL/);
});

test("saldo não correspondido é cancelado por ID exato e casamento parcial é preservado", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /exact && remaining >= 0\.01/);
  assert.match(source, /cancelUnmatchedRemainder\(config, batch, exact/);
  assert.match(source, /method: "DELETE", body: JSON\.stringify\(\{ offers: \[\{ id \}\] \}\)/);
  assert.match(source, /state = matched >= 0\.01 \? "matched" : "cancelled"/);
  assert.match(source, /action: "protect_pending"/);
});

test("ciclo respeita 750 ms e o ping do painel não dispara scan", () => {
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /scanIntervalMs:\s*750|config\.scanIntervalMs \|\| 750/);
  assert.match(source, /port\.onDisconnect\.addListener/);
  assert.doesNotMatch(source, /port\.onMessage\.addListener\(\(\) => schedule\(config, 0\)\)/);
  assert.match(source, /executionLocks\.executed/);
  assert.doesNotMatch(source, /fotmob:\s*confirmation\.liveScore/);
  assert.match(source, /betbraScore/);
  assert.match(source, /fotmobScore/);
  assert.match(source, /readLocalBetbraScore/);
});

test("confirmação exige BetBra e FotMob distintos e recusa lado invertido ou 1-1 em Lay 2-1", () => {
  const opportunity = { targetScore: "2-1" };
  assert.equal(worker.targetImpossible({ home: 1, away: 1 }, { home: 2, away: 1 }), false);
  assert.equal(worker.targetImpossible({ home: 1, away: 2 }, { home: 2, away: 1 }), true);
  assert.equal(worker.evaluateConfirmation({
    liveScore: "1-1", sources: ["BetBra", "FotMob"], betbraScore: "1-1", fotmobScore: "1-1"
  }, opportunity).ok, false);
  assert.equal(worker.evaluateConfirmation({
    liveScore: "1-2", sources: ["BetBra", "FotMob"], betbraScore: "1-2", fotmobScore: "2-1"
  }, opportunity).ok, false);
  assert.match(worker.evaluateConfirmation({
    liveScore: "1-2", sources: ["BetBra", "FotMob"], betbraScore: "1-2", fotmobScore: "2-1"
  }, opportunity).reason, /invertido/);
  assert.equal(worker.evaluateConfirmation({
    liveScore: "1-2", sources: ["BetBra"], betbraScore: "1-2", fotmobScore: "1-2"
  }, opportunity).ok, false);
  assert.equal(worker.evaluateConfirmation({
    liveScore: "1-2", sources: ["BetBra", "FotMob"]
  }, opportunity).ok, false);
  assert.equal(worker.evaluateConfirmation({
    liveScore: "1-2", sources: ["BetBra", "FotMob"], betbraScore: "1-2", fotmobScore: "1-2"
  }, opportunity).ok, true);
  assert.deepEqual(worker.readDirectScore(
    { home: "Casa", away: "Fora" },
    { home: { name: "Fora", score: 2 }, away: { name: "Casa", score: 1 } }
  ), { ok: false, reason: "inverted" });
});

test("book fresco confirma a odd e a stake continua pelo orçamento inteiro", () => {
  assert.deepEqual(worker.stakeFromLiability(1354.03, 500), { ok: true, stake: 2.71 });
  assert.equal(worker.stakeFromLiability(400, 500).ok, false);
  const source = fs.readFileSync(path.join(root, "worker.js"), "utf8");
  assert.match(source, /readFreshLayQuote/);
  assert.match(source, /price-depth=1&market-ids=/);
  assert.match(source, /stakeFromLiability\(requestedLiability, odds\)/);
  assert.doesNotMatch(source, /L1_USABLE_RATIO/);
  assert.doesNotMatch(source, /Math\.min\(byBudget, usable\)/);
});

test("primeira ordem usa saldo e novas seleções reutilizam orçamento do mesmo mercado", () => {
  assert.deepEqual(worker.marketExposureBudget({}, "e1", "m1", 1354.03), {
    budget: 1354.03, reuses: false
  });
  const pending = {
    a: { eventId: "e1", marketId: "m1", eventBudget: 1354.03, liability: 1353.2, state: "accepted" },
    b: { eventId: "e2", marketId: "m1", eventBudget: 900, state: "accepted" }
  };
  assert.deepEqual(worker.marketExposureBudget(pending, "e1", "m1", 0), {
    budget: 1354.03, reuses: true
  });
  assert.deepEqual(worker.marketExposureBudget(pending, "e1", "outro", 0), {
    budget: 0, reuses: false
  });
});
