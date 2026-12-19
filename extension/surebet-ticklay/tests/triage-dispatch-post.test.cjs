const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

global.self = global;
require(path.join(root, "worker.js"));

const worker = global.__SUREBET_TICKLAY_TEST__;
const settings = { commission: 2, minRoi: 0, preliveBankPct: 100 };

function source(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function catalogEvent(id, marketId, odds, liquidities) {
  const names = ["Casa", "Draw", "Fora"];
  const runners = {};
  names.forEach((name, index) => {
    runners[name] = {
      id: `${id}-${index}`,
      name,
      sortPriority: index + 1,
      backPrices: {
        [String(odds[index])]: { odds: odds[index], availableAmount: liquidities[index] }
      },
      layPrices: {}
    };
  });
  return {
    id,
    name: `Evento ${id}`,
    status: "open",
    markets: {
      [marketId]: {
        id: marketId,
        name: "Match Odds",
        marketType: "MATCH_ODDS",
        runners
      }
    }
  };
}

function eligibleItem(event) {
  return {
    event,
    phase: { kind: "prelive", leadMs: 60_000 },
    marketIdHint: ""
  };
}

function placementOffer(runnerId, odds) {
  return {
    eventId: "event-1",
    marketId: "market-1",
    runnerId,
    side: "back",
    odds,
    stake: 1,
    keepInPlay: false
  };
}

test("triagem do catálogo manda ao detalhe só ROI líquido acima de 0 e L1 de pelo menos 1 USD", () => {
  const now = 50_000;
  const surebet = eligibleItem(catalogEvent("sure", "m-sure", [3.3, 3.4, 3.5], [20, 20, 20]));
  const overround = eligibleItem(catalogEvent("over", "m-over", [2.0, 3.4, 3.6], [20, 20, 20]));
  const shallow = eligibleItem(catalogEvent("raso", "m-raso", [3.3, 3.4, 3.5], [0.5, 20, 20]));
  const incomplete = eligibleItem({ id: "vazio", name: "Sem book", markets: {} });

  const triage = worker.triageCatalogBooks(
    [surebet, overround, shallow, incomplete],
    settings,
    1_000,
    now - 800,
    now
  );

  assert.equal(triage.stale, false);
  assert.equal(triage.books, 3);
  assert.equal(triage.passed, 1);
  assert.equal(triage.candidates.length, 1);
  assert.equal(triage.candidates[0].event.id, "sure");
  assert.equal(triage.candidates[0].marketIdHint, "m-sure");
  assert.ok(triage.candidates[0].triageNetRoi > 0);

  const workerSource = source("worker.js");
  assert.match(workerSource, /function roiMeetsEntryFloor\(roi\) \{\s*return Number\(roi\) > 0;/);
  assert.match(workerSource, /const MIN_STAKE = 1; \/\/ USD/);
  assert.equal(worker.CATALOG_TRIAGE_INTERVAL_MS, 2_500);
  assert.equal(worker.CATALOG_TRIAGE_MIN_GAP_MS, 500);
  assert.equal(worker.nextTriageDelayMs(800), 1_700);
  assert.equal(worker.nextTriageDelayMs(2_400), 500);
});

test("catálogo mais velho que o limite não dispara leitura de detalhe", () => {
  const item = eligibleItem(catalogEvent("sure", "m-sure", [3.3, 3.4, 3.5], [20, 20, 20]));
  const now = 80_000;
  const stale = worker.triageCatalogBooks(
    [item],
    settings,
    1_000,
    now - worker.CATALOG_TRIAGE_MAX_AGE_MS - 1,
    now
  );
  assert.equal(stale.stale, true);
  assert.equal(stale.books, 0);
  assert.equal(stale.passed, 0);
  assert.deepEqual(stale.candidates, []);

  const fresh = worker.triageCatalogBooks(
    [item],
    settings,
    1_000,
    now - worker.CATALOG_TRIAGE_MAX_AGE_MS,
    now
  );
  assert.equal(fresh.stale, false);
  assert.equal(fresh.candidates.length, 1);
});

test("triagem limita as leituras de detalhe e ordena pelo ROI líquido", () => {
  const items = [];
  for (let index = 0; index < 20; index += 1) {
    const bump = index * 0.01;
    items.push(eligibleItem(catalogEvent(
      `e${index}`,
      `m${index}`,
      [3.3 + bump, 3.4 + bump, 3.5 + bump],
      [20, 20, 20]
    )));
  }
  const triage = worker.triageCatalogBooks(items, settings, 1_000, 1_000, 1_200, 18);
  assert.equal(triage.passed, 20);
  assert.equal(triage.candidates.length, 18);
  assert.equal(new Set(triage.candidates.map((item) => item.event.id)).size, 18);
  for (let index = 1; index < triage.candidates.length; index += 1) {
    assert.ok(triage.candidates[index - 1].triagePriority >= triage.candidates[index].triagePriority);
  }
});

test("POST paralelo aceita as três pernas, recusa definitiva sem aceite e cancela lote parcial", async () => {
  const offers = [
    placementOffer("home", 3.3),
    placementOffer("draw", 3.4),
    placementOffer("away", 3.5)
  ];
  const config = { ticklay: true, api: "https://ticklay.com/api/ticklay" };

  let inFlight = 0;
  let maxInFlight = 0;
  const accepted = await worker.postOffersOnce(config, "", { offers }, null, null, {
    pageRequest: async (_url, options) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      const offer = JSON.parse(options.body);
      return {
        status: 200,
        body: { intent: { state: "submitted", offerIds: [`off-${offer.runnerId}`] } }
      };
    }
  });
  assert.equal(maxInFlight, 3);
  assert.equal(accepted.status, 200);
  assert.deepEqual(accepted.body.offers.map((offer) => offer.id).sort(), ["off-away", "off-draw", "off-home"]);

  await assert.rejects(
    () => worker.postOffersOnce(config, "", { offers }, null, null, {
      pageRequest: async () => ({
        status: 200,
        body: { intent: { state: "rejected", offerIds: [] }, message: "Aposta recusada pela exchange." }
      })
    }),
    (error) => error.definite === true && /perna 1/.test(error.message)
  );

  const cancelled = [];
  await assert.rejects(
    () => worker.postOffersOnce(config, "", { offers }, null, null, {
      pageRequest: async (_url, options) => {
        const offer = JSON.parse(options.body);
        if (offer.runnerId === "away") {
          return {
            status: 200,
            body: { intent: { state: "rejected", offerIds: [] }, message: "Aposta recusada pela exchange." }
          };
        }
        return {
          status: 200,
          body: { intent: { state: "submitted", offerIds: [`off-${offer.runnerId}`] } }
        };
      },
      deleteOffersOnce: async (_config, _token, ids) => {
        cancelled.push(...ids);
        return { status: 200, body: {} };
      }
    }),
    (error) => {
      assert.equal(error.definite, false);
      assert.equal(error.partialPlacement.offers.length, 2);
      assert.equal(error.partialPlacement.cancelAttempted, true);
      assert.equal(error.partialPlacement.cancelOk, true);
      assert.equal(error.partialPlacement.rejected[0].definite, true);
      return true;
    }
  );
  assert.deepEqual(cancelled.sort(), ["off-draw", "off-home"]);

  const batch = {
    legs: offers.map((offer) => ({ runnerId: offer.runnerId, side: "back", odds: offer.odds, stake: offer.stake }))
  };
  const applied = worker.applyPartialPlacement(batch, {
    offers: [
      { ...offers[0], id: "off-home" },
      { ...offers[1], id: "off-draw" }
    ],
    rejected: [{ index: 2, definite: true, reason: "Aposta recusada pela exchange." }],
    cancelAttempted: true,
    cancelOk: true
  });
  assert.equal(applied.state, "exposure-needs-action");
  assert.equal(batch.legs[0].offerId, "off-home");
  assert.equal(batch.legs[1].offerId, "off-draw");
  assert.equal(batch.legs[2].entryRejected, true);
  assert.match(applied.message, /Lote parcial/);
});

test("envio paralelo com falha incerta não cancela as pernas aceitas", async () => {
  const offers = [
    placementOffer("home", 3.3),
    placementOffer("draw", 3.4),
    placementOffer("away", 3.5)
  ];
  let cancelCalls = 0;
  await assert.rejects(
    () => worker.postOffersOnce(
      { ticklay: true, api: "https://ticklay.com/api/ticklay" },
      "",
      { offers },
      null,
      null,
      {
        pageRequest: async (_url, options) => {
          const offer = JSON.parse(options.body);
          if (offer.runnerId === "away") {
            return { status: 200, body: { intent: { state: "open", offerIds: [] } } };
          }
          return {
            status: 200,
            body: { intent: { state: "submitted", offerIds: [`off-${offer.runnerId}`] } }
          };
        },
        deleteOffersOnce: async () => {
          cancelCalls += 1;
          return { status: 200, body: {} };
        }
      }
    ),
    (error) => {
      assert.equal(error.definite, false);
      assert.equal(error.partialPlacement.cancelAttempted, false);
      assert.equal(error.partialPlacement.rejected[0].definite, false);
      return true;
    }
  );
  assert.equal(cancelCalls, 0);
});
