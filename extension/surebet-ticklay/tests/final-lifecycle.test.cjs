const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

global.self = global;
require(path.join(root, "worker.js"));

const worker = global.__SUREBET_TICKLAY_TEST__;

function leg(runnerId, index, matched = false) {
  return {
    result: runnerId,
    name: runnerId,
    runnerId,
    side: "back",
    ownerCustomerRef: "batch-ref",
    offerId: `offer-${index}`,
    betId: `bet-${index}`,
    stake: 10,
    odds: 3 + index * 0.1,
    matchedStake: matched ? 10 : 0,
    matchedOdds: 3 + index * 0.1,
    remainingStake: matched ? 0 : 10,
    offerState: matched ? "matched" : "open",
    matched
  };
}

function batch(id, matched = [false, false, false]) {
  return {
    id,
    key: `${id}:key`,
    stateKey: "event-1:market-1:match-odds:",
    eventId: "event-1",
    eventName: "Casa vs Fora",
    marketId: "market-1",
    kind: "match-odds",
    phase: "prelive",
    eventStartAt: Date.now() + 20 * 60_000,
    submittedAt: Date.now() - 5_000,
    requiresExactConfirmation: true,
    state: "accepted",
    legs: ["home", "draw", "away"].map((runnerId, index) => ({
      ...leg(runnerId, index, matched[index]),
      ownerCustomerRef: id,
      offerId: `${id}-offer-${index}`,
      betId: `${id}-bet-${index}`
    }))
  };
}

function offerFor(batchValue, index, state = "matched", matchedStake = 10) {
  const item = batchValue.legs[index];
  const remaining = state === "matched" ? 0 : Math.max(0, item.stake - matchedStake);
  return {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": batchValue.eventId,
    "market-id": batchValue.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: state,
    odds: item.odds,
    stake: item.stake,
    remaining,
    "stake-matched": matchedStake,
    "avg-decimal-odds-matched": item.odds
  };
}

const settings = { enabled: true, prelive: true, commission: 4.5, minRoi: 0.0001 };

test("falhas HTTP ambíguas nunca autorizam repetir mutação automaticamente", () => {
  for (const status of [0, 408, 409, 425, 429, 500, 502, 503, 599]) {
    assert.equal(worker.mutationHttpFailureIsDefinite(status), false, `HTTP ${status}`);
  }
  for (const status of [400, 401, 403, 404, 422, 499]) {
    assert.equal(worker.mutationHttpFailureIsDefinite(status), true, `HTTP ${status}`);
  }
});

test("matched-bets calcula fill, mas remaining positivo mantém a oferta parcial", async () => {
  const officialOffer = {
    id: "official-offer",
    "bet-id": "official-bet",
    "customer-ref": "official-ref",
    "event-id": "event-1",
    "market-id": "market-1",
    "runner-id": "home",
    side: "back",
    status: "matched",
    odds: 2.4,
    stake: 5,
    remaining: 5,
    "matched-bets": [
      { stake: 2, "decimal-odds": 2.3 },
      { stake: 3, "decimal-odds": 2.5 }
    ]
  };
  assert.equal(worker.offerMatchedSize(officialOffer), 5);
  assert.equal(worker.offerMatchedOdds(officialOffer), 2.42);
  assert.equal(worker.classifyOffer(officialOffer), "partial");

  const current = batch("official-matched-bets");
  const offers = current.legs.map((item, index) => ({
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: item.stake,
    remaining: 0,
    ...(index === 2
      ? {}
      : { "matched-bets": [{ stake: item.stake, "decimal-odds": item.odds }] })
  }));
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  assert.equal(result.batches[current.id], undefined);
  assert.equal(result.effects[0].entry.economicsBasis, "matched");
  assert.deepEqual(result.effects[0].entry.legs.map((item) => item.matchedStake), [10, 10, 10]);
  assert.deepEqual(result.effects[0].entry.legs.map((item) => item.remainingStake), [0, 0, 0]);
});

test("3/3 confirmado conclui imediatamente, mesmo antes de T-1 e sem equalização", async () => {
  const current = batch("complete-now");
  const offers = current.legs.map((_item, index) => offerFor(current, index));
  let pendingProtectionCalls = 0;
  let legacyCalls = 0;

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    { [current.stateKey]: { stateKey: current.stateKey, matchedAt: Date.now() } },
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => {
        pendingProtectionCalls += 1;
        return { cancelled: false };
      },
      maybeAcceptMovedOdd: async () => {
        pendingProtectionCalls += 1;
        return { changed: false };
      },
      retireLegacyFinalReview: async () => {
        legacyCalls += 1;
        return { terminal: false };
      }
    }
  );

  assert.equal(result.batches[current.id], undefined);
  assert.deepEqual(result.bookGuards, {});
  assert.equal(result.effects.length, 1);
  assert.equal(result.effects[0].final, true);
  assert.equal(result.effects[0].entry.matchedCount, 3);
  assert.equal(result.effects[0].entry.economicsBasis, "matched");
  assert.equal(result.effects[0].entry.status, "");
  assert.equal(current.finalReview, undefined);
  assert.equal(pendingProtectionCalls, 0);
  assert.equal(legacyCalls, 0);
});

test("IDs compartilhados sem customer-ref concluem somente o lote cuja assinatura confere", async () => {
  const first = batch("signature-first");
  const second = batch("signature-second");
  first.batchSequence = 1;
  first.stakeSignatureCents = 0;
  second.batchSequence = 2;
  second.stakeSignatureCents = 1;
  first.legs.forEach((item) => {
    item.entryStake = item.stake;
    item.entryOdds = item.odds;
    item.identityConfirmed = true;
  });
  second.legs.forEach((item, index) => {
    item.offerId = first.legs[index].offerId;
    item.betId = first.legs[index].betId;
    item.stake = 9.99;
    item.entryStake = 9.99;
    item.entryOdds = item.odds;
    item.identityConfirmed = true;
  });
  const offers = first.legs.map((_item, index) => {
    const value = offerFor(first, index, "matched", 10);
    delete value["customer-ref"];
    return value;
  });

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [first.id]: first, [second.id]: second },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({
        cancelled: false,
        wait: true,
        message: "aguardando identidade exclusiva"
      }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.equal(result.batches[first.id], undefined);
  assert.ok(result.batches[second.id]);
  assert.ok(result.batches[second.id].legs.every((item) => !item.offerId && !item.betId));
  assert.ok(result.batches[second.id].legs.every((item) => item.rejectedOfferKeys.length === 1));
  assert.equal(result.effects.filter((effect) => effect.final).length, 1);
  assert.equal(result.effects.find((effect) => effect.final).batchId, first.id);

  let pending = result.batches;
  for (let cycle = 0; cycle < 3; cycle++) {
    const repeated = await worker.reconcileBatches(
      { appName: "Teste" },
      settings,
      pending,
      offers,
      {},
      "",
      new Map(),
      false,
      {
        maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
        maybeAcceptMovedOdd: async () => ({ changed: false })
      }
    );
    assert.ok(repeated.batches[second.id]);
    assert.equal(repeated.effects.filter((effect) => effect.final).length, 0);
    assert.ok(repeated.batches[second.id].legs.every((item) => item.identityConflict === true));
    pending = repeated.batches;
  }
});

test("lote legado em conflito nunca conclui por total agregado", async () => {
  const first = batch("legacy-conflict-first");
  const second = batch("legacy-conflict-second");
  first.requiresExactConfirmation = false;
  second.requiresExactConfirmation = false;
  first.legs.forEach((item) => {
    item.entryStake = item.stake;
    item.entryOdds = item.odds;
  });
  second.legs.forEach((item, index) => {
    item.offerId = first.legs[index].offerId;
    item.betId = first.legs[index].betId;
    item.entryStake = item.stake;
    item.entryOdds = item.odds;
  });
  const offers = first.legs.map((_item, index) => {
    const value = offerFor(first, index, "matched", 10);
    delete value["customer-ref"];
    return value;
  });

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [first.id]: first, [second.id]: second },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.ok(result.batches[first.id]);
  assert.ok(result.batches[second.id]);
  assert.equal(result.effects.filter((effect) => effect.final).length, 0);
  assert.ok(Object.values(result.batches).every((item) =>
    item.state === "confirmation-unknown" &&
    item.legs.every((leg) => leg.identityConflict === true)
  ));
});

test("lote legado sem identidade não herda fills agregados de outro lote", async () => {
  const owner = batch("legacy-aggregate-owner");
  const pending = batch("legacy-aggregate-pending");
  owner.requiresExactConfirmation = false;
  pending.requiresExactConfirmation = false;
  owner.legs.forEach((item) => {
    delete item.offerId;
    delete item.betId;
    item.entryStake = 10;
    item.entryOdds = item.odds;
    item.matchedBaseline = 0;
  });
  pending.legs.forEach((item) => {
    delete item.offerId;
    delete item.betId;
    item.stake = 9.99;
    item.entryStake = 9.99;
    item.entryOdds = item.odds;
    item.matchedBaseline = 0;
    item.remainingStake = 9.99;
  });
  const offers = owner.legs.map((item, index) => ({
    id: `legacy-owner-offer-${index}`,
    "bet-id": `legacy-owner-bet-${index}`,
    "event-id": owner.eventId,
    "market-id": owner.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 10,
    remaining: 0,
    "stake-matched": 10,
    "avg-decimal-odds-matched": item.odds
  }));

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [owner.id]: owner, [pending.id]: pending },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.equal(result.effects.filter((effect) => effect.final).length, 1);
  assert.equal(result.effects.find((effect) => effect.final)?.batchId, owner.id);
  assert.equal(result.batches[owner.id], undefined);
  assert.ok(result.batches[pending.id]);
  assert.equal(result.batches[pending.id].matchedCount, 0);
  assert.ok(result.batches[pending.id].legs.every((item) => item.matched === false));
});

test("snapshot legado casado sem oferta exata não conclui via finalReview", async () => {
  const legacy = batch("legacy-review-without-identity", [true, true, true]);
  legacy.requiresExactConfirmation = false;
  legacy.finalReview = { adjustments: [] };
  legacy.legs.forEach((item) => {
    delete item.offerId;
    delete item.betId;
    item.stake = 9.99;
    item.entryStake = 9.99;
    item.entryOdds = item.odds;
    item.matchedStake = 9.99;
    item.matchedTotal = 10;
    item.remainingStake = 0;
    item.offerState = "unknown";
    item.matched = true;
  });
  const unrelatedOffers = legacy.legs.map((item, index) => ({
    id: `unrelated-review-offer-${index}`,
    "bet-id": `unrelated-review-bet-${index}`,
    "customer-ref": "another-batch",
    "event-id": legacy.eventId,
    "market-id": legacy.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 10,
    remaining: 0,
    "stake-matched": 10
  }));

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [legacy.id]: legacy },
    unrelatedOffers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.equal(result.effects.filter((effect) => effect.final).length, 0);
  assert.ok(result.batches[legacy.id]);
  assert.equal(result.batches[legacy.id].finalReview, undefined);
  assert.equal(result.batches[legacy.id].matchedCount, 0);
  assert.ok(result.batches[legacy.id].legs.every((item) => item.matched === false));
});

test("aliases alternados entre GETs não permitem casar a mesma oferta em sequência", async () => {
  const first = batch("alternating-offer-id");
  const second = batch("alternating-bet-id");
  first.legs.forEach((item, index) => {
    item.offerId = `alternating-offer-${index}`;
    delete item.betId;
    item.entryStake = item.stake;
    item.entryOdds = item.odds;
    delete item.identityConfirmed;
    delete item.identitySource;
  });
  second.legs.forEach((item, index) => {
    delete item.offerId;
    item.betId = `alternating-bet-${index}`;
    item.entryStake = item.stake;
    item.entryOdds = item.odds;
    delete item.identityConfirmed;
    delete item.identitySource;
  });
  const offerIdSnapshot = first.legs.map((item) => ({
    id: item.offerId,
    "event-id": first.eventId,
    "market-id": first.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: item.stake,
    remaining: 0,
    "stake-matched": item.stake
  }));
  const firstCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [first.id]: first, [second.id]: second },
    offerIdSnapshot,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(firstCycle.effects.filter((effect) => effect.final).length, 0);
  assert.ok(firstCycle.batches[first.id]);
  assert.ok(firstCycle.batches[second.id]);
  assert.ok(Object.values(firstCycle.batches).every((item) =>
    item.legs.every((leg) => leg.identityConflictKind === "duplicate-entry-signature")
  ));

  const betIdSnapshot = second.legs.map((item) => ({
    "bet-id": item.betId,
    "event-id": second.eventId,
    "market-id": second.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: item.stake,
    remaining: 0,
    "stake-matched": item.stake
  }));
  let pending = firstCycle.batches;
  for (let cycle = 0; cycle < 3; cycle++) {
    const repeated = await worker.reconcileBatches(
      { appName: "Teste" },
      settings,
      pending,
      betIdSnapshot,
      {},
      "",
      new Map(),
      false,
      {
        maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
        maybeAcceptMovedOdd: async () => ({ changed: false })
      }
    );
    assert.equal(repeated.effects.filter((effect) => effect.final).length, 0);
    assert.ok(repeated.batches[first.id]);
    assert.ok(repeated.batches[second.id]);
    pending = repeated.batches;
  }
});

test("dois lotes sem IDs e com assinatura igual não disputam a única oferta pelo primeiro da lista", async () => {
  for (const reverseOrder of [false, true]) {
    const first = batch(`missing-id-first-${reverseOrder}`);
    const second = batch(`missing-id-second-${reverseOrder}`);
    for (const current of [first, second]) {
      current.state = "confirmation-unknown";
      current.legs.forEach((leg) => {
        delete leg.offerId;
        delete leg.betId;
        delete leg.identityConfirmed;
        delete leg.identitySource;
        leg.entryStake = leg.stake;
        leg.entryOdds = leg.odds;
      });
    }
    const offers = first.legs.map((leg, index) => ({
      id: `single-offer-${index}`,
      "bet-id": `single-bet-${index}`,
      "event-id": first.eventId,
      "market-id": first.marketId,
      "runner-id": leg.runnerId,
      side: "back",
      status: "matched",
      odds: leg.odds,
      stake: leg.stake,
      remaining: 0,
      "stake-matched": leg.stake
    }));
    const ordered = reverseOrder
      ? { [second.id]: second, [first.id]: first }
      : { [first.id]: first, [second.id]: second };
    const result = await worker.reconcileBatches(
      { appName: "Teste" },
      settings,
      ordered,
      offers,
      {},
      "",
      new Map(),
      false,
      {
        maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
        maybeAcceptMovedOdd: async () => ({ changed: false })
      }
    );

    assert.equal(result.effects.filter((effect) => effect.final).length, 0);
    assert.ok(result.batches[first.id]);
    assert.ok(result.batches[second.id]);
    assert.ok(Object.values(result.batches).every((item) =>
      item.legs.every((leg) => leg.identityConflictKind === "duplicate-entry-signature")
    ));
  }
});

test("PUT que coincide com a assinatura seguinte não permite duplo casamento com alias alternado", async () => {
  const owner = batch("put-alias-owner");
  const collision = batch("put-alias-collision");
  owner.legs.forEach((leg, index) => {
    leg.offerId = `put-owner-offer-${index}`;
    delete leg.betId;
    leg.entryStake = 10;
    leg.entryOdds = leg.odds;
    leg.identityConfirmed = true;
    leg.identitySource = "customer-ref";
  });
  collision.legs.forEach((leg, index) => {
    delete leg.offerId;
    leg.betId = `put-owner-bet-${index}`;
    leg.stake = 9.99;
    leg.entryStake = 9.99;
    leg.entryOdds = leg.odds;
    delete leg.identityConfirmed;
    delete leg.identitySource;
  });
  const offerIdSnapshot = owner.legs.map((leg) => ({
    id: leg.offerId,
    "event-id": owner.eventId,
    "market-id": owner.marketId,
    "runner-id": leg.runnerId,
    side: "back",
    status: "matched",
    odds: leg.odds,
    stake: 9.99,
    remaining: 0,
    "stake-matched": 9.99
  }));
  const firstCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [owner.id]: owner, [collision.id]: collision },
    offerIdSnapshot,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(firstCycle.effects.filter((effect) => effect.final).length, 1);
  assert.equal(firstCycle.effects.find((effect) => effect.final).batchId, owner.id);
  assert.ok(firstCycle.batches[collision.id]);
  assert.ok(firstCycle.batches[collision.id].legs.every((leg) =>
    leg.identityConflictKind === "duplicate-entry-signature"
  ));

  const betIdSnapshot = collision.legs.map((leg) => ({
    "bet-id": leg.betId,
    "event-id": collision.eventId,
    "market-id": collision.marketId,
    "runner-id": leg.runnerId,
    side: "back",
    status: "matched",
    odds: leg.odds,
    stake: leg.stake,
    remaining: 0,
    "stake-matched": leg.stake
  }));
  const repeated = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    firstCycle.batches,
    betIdSnapshot,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(repeated.effects.filter((effect) => effect.final).length, 0);
  assert.ok(repeated.batches[collision.id]);
});

test("alias betId visto antes do offerId não rouba fill de lote autenticado após PUT", async () => {
  const owner = batch("put-reverse-owner");
  const collision = batch("put-reverse-collision");
  owner.legs.forEach((item, index) => {
    item.offerId = `put-reverse-offer-${index}`;
    delete item.betId;
    item.entryStake = 10;
    item.entryOdds = item.odds;
    item.stake = 9.99;
    item.remainingStake = 9.99;
    item.repriceCount = 1;
    item.identityConfirmed = true;
    item.identitySource = "customer-ref";
  });
  collision.legs.forEach((item, index) => {
    delete item.offerId;
    item.betId = `put-reverse-bet-${index}`;
    item.stake = 9.99;
    item.entryStake = 9.99;
    item.entryOdds = item.odds;
    item.remainingStake = 9.99;
    delete item.identityConfirmed;
    delete item.identitySource;
  });
  const betIdSnapshot = collision.legs.map((item) => ({
    "bet-id": item.betId,
    "event-id": collision.eventId,
    "market-id": collision.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 9.99,
    remaining: 0,
    "stake-matched": 9.99
  }));

  const firstCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [owner.id]: owner, [collision.id]: collision },
    betIdSnapshot,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(firstCycle.effects.filter((effect) => effect.final).length, 0);
  assert.ok(firstCycle.batches[owner.id]);
  assert.ok(firstCycle.batches[collision.id]);
  assert.ok(firstCycle.batches[collision.id].legs.every((item) =>
    item.identityConflictKind === "ambiguous-offer-alias"
  ));

  const offerIdSnapshot = owner.legs.map((item) => ({
    id: item.offerId,
    "event-id": owner.eventId,
    "market-id": owner.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 9.99,
    remaining: 0,
    "stake-matched": 9.99
  }));
  const secondCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    firstCycle.batches,
    offerIdSnapshot,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(secondCycle.effects.filter((effect) => effect.final).length, 1);
  assert.equal(secondCycle.effects.find((effect) => effect.final)?.batchId, owner.id);
  assert.ok(secondCycle.batches[collision.id]);
  assert.ok(secondCycle.batches[collision.id].legs.every((item) => item.identityConflict === true));
});

test("quarentena de alias é liberada quando offerIds primários distintos ficam comprovados", async () => {
  const owner = batch("alias-release-owner");
  const pending = batch("alias-release-pending");
  owner.legs.forEach((item, index) => {
    item.offerId = `alias-release-owner-${index}`;
    delete item.betId;
    item.entryStake = 10;
    item.entryOdds = item.odds;
    item.stake = 9.99;
    item.remainingStake = 9.99;
    item.repriceCount = 1;
    item.identityConfirmed = true;
    item.identitySource = "customer-ref";
  });
  pending.legs.forEach((item, index) => {
    item.offerId = `alias-release-pending-${index}`;
    delete item.betId;
    item.stake = 9.99;
    item.entryStake = 9.99;
    item.entryOdds = item.odds;
    item.remainingStake = 9.99;
    delete item.identityConfirmed;
    delete item.identitySource;
  });
  const pendingOffers = pending.legs.map((item) => ({
    id: item.offerId,
    "event-id": pending.eventId,
    "market-id": pending.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 9.99,
    remaining: 0,
    "stake-matched": 9.99
  }));
  const quarantined = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [owner.id]: owner, [pending.id]: pending },
    pendingOffers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(quarantined.effects.filter((effect) => effect.final).length, 0);
  assert.ok(quarantined.batches[pending.id].legs.every((item) =>
    item.identityConflictKind === "ambiguous-offer-alias"
  ));

  const ownerOffers = owner.legs.map((item) => ({
    id: item.offerId,
    "event-id": owner.eventId,
    "market-id": owner.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: 9.99,
    remaining: 0,
    "stake-matched": 9.99
  }));
  const proven = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    quarantined.batches,
    [...ownerOffers, ...pendingOffers],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(
    proven.effects.filter((effect) => effect.final).length,
    2,
    JSON.stringify({
      effects: proven.effects.map((effect) => ({ batchId: effect.batchId, final: effect.final })),
      batches: Object.fromEntries(Object.entries(proven.batches).map(([id, value]) => [
        id,
        value.legs.map((item) => ({
          runnerId: item.runnerId,
          offerId: item.offerId,
          conflict: item.identityConflictKind,
          confirmed: item.identityConfirmed,
          state: item.offerState
        }))
      ]))
    })
  );
  assert.equal(Object.keys(proven.batches).length, 0);
});

test("peer autenticado sem colisão de reprice não bloqueia oferta betId-only legítima", async () => {
  const unrelated = batch("unrelated-trusted-peer");
  const current = batch("legitimate-bet-only");
  unrelated.legs.forEach((item, index) => {
    item.offerId = `unrelated-primary-${index}`;
    delete item.betId;
    item.entryStake = 10;
    item.entryOdds = item.odds;
    item.identityConfirmed = true;
    item.identitySource = "customer-ref";
  });
  current.legs.forEach((item, index) => {
    delete item.offerId;
    item.betId = `legitimate-bet-${index}`;
    item.odds = 4.2 + index * 0.1;
    item.stake = 7 + index * 0.01;
    item.entryOdds = item.odds;
    item.entryStake = item.stake;
    item.remainingStake = item.stake;
    delete item.identityConfirmed;
    delete item.identitySource;
  });
  const offers = current.legs.map((item) => ({
    "bet-id": item.betId,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: item.odds,
    stake: item.stake,
    remaining: 0,
    "stake-matched": item.stake
  }));

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [unrelated.id]: unrelated, [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );
  assert.equal(result.effects.filter((effect) => effect.final).length, 1);
  assert.equal(result.effects.find((effect) => effect.final)?.batchId, current.id);
  assert.ok(result.batches[unrelated.id]);
});

test("conclusão 3/3 usa stakes e odds efetivamente casados", async () => {
  const current = batch("complete-real-economics");
  const stakes = [12, 8, 5];
  const odds = [2.5, 4, 7];
  current.legs.forEach((item, index) => {
    item.stake = stakes[index];
    item.odds = odds[index];
  });
  const offers = current.legs.map((item, index) => ({
    ...offerFor(current, index),
    odds: odds[index],
    stake: stakes[index],
    "stake-matched": stakes[index],
    "avg-decimal-odds-matched": odds[index]
  }));

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  const entry = result.effects[0].entry;
  assert.equal(entry.totalStake, 25);
  assert.equal(entry.netProfit, 4.78);
  assert.equal(entry.roi, 19.1);
  assert.deepEqual(entry.legs.map((item) => item.stake), stakes);
  assert.deepEqual(entry.legs.map((item) => item.odds), odds);
});

test("casamento parcial é derivado por stake menos remaining sem campos explícitos", () => {
  const current = batch("partial-implied-by-remaining");
  const item = current.legs[2];
  item.stake = 5;
  item.odds = 7;
  const offer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "partial",
    odds: 7,
    stake: 5,
    remaining: 1
  };

  assert.equal(worker.offerMatchedSize(offer), 4);
  assert.equal(worker.classifyOffer(offer), "partial");
  const state = worker.pendingLegStates(current, [offer])[2];
  assert.equal(state.state, "partial");
  assert.equal(state.matchedStake, 4);
  assert.equal(state.remaining, 1);
  assert.equal(state.matchedOdds, 7);
});

test("fragmento final de matched-bets não encolhe stake nem cria prejuízo falso", async () => {
  const current = batch("partial-then-delta-only-final");
  const stakes = [12, 8, 5];
  const odds = [2.5, 4, 7];
  current.legs.forEach((item, index) => {
    item.stake = stakes[index];
    item.odds = odds[index];
    item.matchedStake = 0;
    item.remainingStake = stakes[index];
    item.matched = false;
    item.offerState = "open";
  });
  const nestedOffer = (index, status, matchedStake, remaining, matchedOdds = odds[index]) => {
    const item = current.legs[index];
    return {
      id: item.offerId,
      "bet-id": item.betId,
      "customer-ref": item.ownerCustomerRef,
      "event-id": current.eventId,
      "market-id": current.marketId,
      "runner-id": item.runnerId,
      side: "back",
      status,
      odds: odds[index],
      stake: stakes[index],
      remaining,
      "matched-bets": [{ stake: matchedStake, "decimal-odds": matchedOdds }]
    };
  };
  const waitForFill = {
    maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
    maybeAcceptMovedOdd: async () => ({ changed: false })
  };

  const partial = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [
      nestedOffer(0, "matched", 12, 0),
      nestedOffer(1, "matched", 8, 0),
      nestedOffer(2, "partial", 4, 1)
    ],
    {},
    "",
    new Map(),
    false,
    waitForFill
  );

  assert.equal(partial.batches[current.id].legs[2].stake, 5);
  assert.equal(partial.batches[current.id].legs[2].matchedStake, 4);
  assert.equal(partial.batches[current.id].legs[2].remainingStake, 1);

  const completed = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    partial.batches,
    [
      nestedOffer(0, "matched", 12, 0),
      nestedOffer(1, "matched", 8, 0),
      // O GET final contém somente o último fragmento, não os 5 já acumulados.
      nestedOffer(2, "matched", 1, 0)
    ],
    {},
    "",
    new Map(),
    false,
    waitForFill
  );

  const entry = completed.effects.find((effect) => effect.final).entry;
  assert.equal(completed.batches[current.id], undefined);
  assert.equal(entry.economicsBasis, "matched");
  assert.deepEqual(entry.legs.map((item) => item.stake), stakes);
  assert.deepEqual(entry.legs.map((item) => item.matchedStake), stakes);
  assert.deepEqual(entry.legs.map((item) => item.remainingStake), [0, 0, 0]);
  assert.equal(entry.totalStake, 25);
  assert.equal(entry.netProfit, 4.78);
  assert.equal(entry.roi, 19.1);
});

test("PUT que reduz remaining preserva o total contábil reduzido e o prejuízo real", async () => {
  const current = batch("legitimate-put-reduction");
  const stakes = [12, 8, 3];
  const odds = [2.5, 4, (2 * 7.2 + 7) / 3];
  current.legs.forEach((item, index) => {
    item.stake = stakes[index];
    item.odds = odds[index];
  });
  Object.assign(current.legs[2], {
    matchedStake: 2,
    matchedOdds: 7.2,
    remainingStake: 1,
    offerState: "partial",
    repriceCount: 1
  });
  const offers = [
    { ...offerFor(current, 0), odds: 2.5, stake: 12, "stake-matched": 12, "avg-decimal-odds-matched": 2.5 },
    { ...offerFor(current, 1), odds: 4, stake: 8, "stake-matched": 8, "avg-decimal-odds-matched": 4 },
    {
      id: current.legs[2].offerId,
      "bet-id": current.legs[2].betId,
      "customer-ref": current.legs[2].ownerCustomerRef,
      "event-id": current.eventId,
      "market-id": current.marketId,
      "runner-id": current.legs[2].runnerId,
      side: "back",
      status: "matched",
      odds: 7,
      // Após o PUT, esta oferta representa somente o remaining reduzido.
      stake: 1,
      remaining: 0,
      "matched-bets": [{ stake: 1, "decimal-odds": 7 }]
    }
  ];

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  const entry = result.effects[0].entry;
  assert.deepEqual(entry.legs.map((item) => item.stake), stakes);
  assert.deepEqual(entry.legs.map((item) => item.matchedStake), stakes);
  assert.ok(Math.abs(entry.legs[2].matchedOdds - odds[2]) < 1e-9);
  assert.equal(entry.totalStake, 23);
  assert.equal(entry.netProfit, -1.6);
});

test("GET confirma PUT incerto antes de reconciliar o fragmento final", async () => {
  const current = batch("unknown-put-then-final-fragment", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 10,
    odds: 7.2,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 6,
    offerState: "partial",
    matched: false
  });
  current.state = "reprice-confirmation-unknown";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "force",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7.2,
      odds: 6.8,
      currentStake: 6,
      stake: 1,
      matchedBefore: 4
    }]
  };
  const editedOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "edited",
    odds: 6.8,
    stake: 1,
    remaining: 1,
    "stake-matched": 4,
    "avg-decimal-odds-matched": 7.2
  };
  const confirmationStates = worker.pendingLegStates(current, [editedOffer]);
  const confirmationState = confirmationStates[2];
  assert.equal(confirmationState.pendingReprice.valuesApplied, true);
  assert.equal(confirmationState.targetStake, 5);
  assert.equal(confirmationState.matchedStake, 4);
  assert.equal(confirmationState.accountingRemaining, 1);

  const confirmation = worker.reconcileUnknownReprice(current, confirmationStates);
  assert.equal(confirmation.wait, false);
  assert.equal(current.repriceConfirmationUnknown, undefined);
  assert.equal(current.pendingReprice, undefined);
  assert.equal(item.stake, 5);
  assert.equal(item.matchedStake, 4);
  assert.equal(item.remainingStake, 1);
  assert.ok(Math.abs(item.odds - 7.12) < 1e-9);

  const completed = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [
      offerFor(current, 0),
      offerFor(current, 1),
      {
        ...editedOffer,
        status: "matched",
        remaining: 0,
        "stake-matched": 5,
        "avg-decimal-odds-matched": 7.12,
        "matched-bets": [{ stake: 1, "decimal-odds": 6.8 }]
      }
    ],
    {},
    "",
    new Map(),
    false
  );

  const finalLeg = completed.effects[0].entry.legs[2];
  assert.equal(finalLeg.stake, 5);
  assert.equal(finalLeg.matchedStake, 5);
  assert.ok(Math.abs(finalLeg.matchedOdds - 7.12) < 1e-9);
});

test("reconciliador resolve WAL do PUT antes de concluir GET já matched", async () => {
  const current = batch("unknown-put-already-matched", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 10,
    odds: 7.2,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 6,
    offerState: "partial",
    matched: false
  });
  current.state = "reprice-confirmation-unknown";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "force",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7.2,
      odds: 6.8,
      currentStake: 6,
      stake: 1,
      matchedBefore: 4
    }]
  };
  const finalOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: 6.8,
    stake: 1,
    remaining: 0,
    "stake-matched": 5,
    "avg-decimal-odds-matched": 7.12,
    "matched-bets": [{ stake: 1, "decimal-odds": 6.8 }]
  };
  const offers = [offerFor(current, 0), offerFor(current, 1), finalOffer];
  assert.equal(worker.pendingLegStates(current, offers)[2].pendingReprice.ambiguous, false);

  const walCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  assert.ok(walCycle.batches[current.id], "o ciclo do WAL não pode finalizar o lote");
  assert.equal(walCycle.effects.some((effect) => effect.final), false);
  assert.equal(item.stake, 5);
  assert.equal(item.matchedStake, 5);
  assert.ok(Math.abs(item.matchedOdds - 7.12) < 1e-9);
  assert.equal(current.pendingReprice, undefined);

  const finalCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    walCycle.batches,
    offers,
    {},
    "",
    new Map(),
    false
  );
  const finalLeg = finalCycle.effects.find((effect) => effect.final).entry.legs[2];
  assert.equal(finalCycle.batches[current.id], undefined);
  assert.equal(finalLeg.stake, 5);
  assert.equal(finalLeg.matchedStake, 5);
  assert.ok(Math.abs(finalLeg.matchedOdds - 7.12) < 1e-9);
});

test("ordem antiga que casa durante atraso após PUT 2xx preserva stake e odd originais", async () => {
  const current = batch("successful-put-old-order-filled", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    // Estado otimista logo após a resposta 2xx do PUT.
    stake: 5,
    odds: 6.8,
    matchedStake: 0,
    matchedOdds: 7,
    remainingStake: 5,
    offerState: "open",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 10,
      stake: 5,
      matchedBefore: 0
    }]
  };
  current.mutation = { kind: "offers-put", phase: "response-confirmed" };

  const oldOfferFilled = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: 7,
    stake: 10,
    remaining: 0,
    "stake-matched": 10,
    "avg-decimal-odds-matched": 7
  };
  const offers = [offerFor(current, 0), offerFor(current, 1), oldOfferFilled];

  const walCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  assert.ok(walCycle.batches[current.id], "o GET primeiro precisa resolver o recibo do PUT");
  assert.equal(walCycle.effects.some((effect) => effect.final), false);
  assert.equal(item.stake, 10);
  assert.equal(item.matchedStake, 10);
  assert.equal(item.matchedOdds, 7);
  assert.equal(item.odds, 7);
  assert.equal(item.remainingStake, 0);
  assert.equal(item.matched, true);
  assert.equal(current.pendingReprice, undefined);
  assert.equal(current.repriceConfirmationUnknown, undefined);
  assert.equal(current.mutation.phase, "put-confirmed-by-get");

  const finalCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    walCycle.batches,
    offers,
    {},
    "",
    new Map(),
    false
  );
  const finalEffect = finalCycle.effects.find((effect) => effect.final);
  assert.equal(finalCycle.batches[current.id], undefined);
  assert.ok(finalEffect);
  const finalLeg = finalEffect.entry.legs[2];
  assert.equal(finalLeg.stake, 10);
  assert.equal(finalLeg.matchedStake, 10);
  assert.equal(finalLeg.matchedOdds, 7);
  assert.equal(finalEffect.entry.economicsBasis, "matched");
});

test("fills entre o GET e a aplicação do PUT ampliam o alvo para o acumulado real", async () => {
  const current = batch("successful-put-interleaved-fills", [true, true, false]);
  const item = current.legs[2];
  const actualMatchedOdds = ((4 * 7.2) + (2 * 7) + (1 * 6.8)) / 7;
  Object.assign(item, {
    // O PUT foi calculado quando havia USD 4 casados e USD 6 pendentes. A edição
    // pretendia deixar apenas USD 1 pendente, formando um alvo total de USD 5.
    stake: 5,
    odds: ((4 * 7.2) + (1 * 6.8)) / 5,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 1,
    offerState: "partial",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 6,
      stake: 1,
      matchedBefore: 4
    }]
  };
  current.mutation = { kind: "offers-put", phase: "response-confirmed" };

  const finalOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: 6.8,
    stake: 1,
    remaining: 0,
    // USD 2 casaram na oferta antiga durante o atraso; depois o USD 1 editado
    // também casou. O campo cumulativo é a autoridade para os USD 7.
    "stake-matched": 7,
    "avg-decimal-odds-matched": actualMatchedOdds
  };
  const offers = [offerFor(current, 0), offerFor(current, 1), finalOffer];

  const walCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false
  );

  assert.ok(walCycle.batches[current.id]);
  assert.equal(walCycle.effects.some((effect) => effect.final), false);
  assert.equal(item.stake, 7);
  assert.equal(item.matchedStake, 7);
  assert.ok(Math.abs(item.matchedOdds - actualMatchedOdds) < 1e-9);
  assert.ok(Math.abs(item.odds - actualMatchedOdds) < 1e-9);
  assert.equal(item.remainingStake, 0);
  assert.equal(current.pendingReprice, undefined);

  const finalCycle = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    walCycle.batches,
    offers,
    {},
    "",
    new Map(),
    false
  );
  const finalEffect = finalCycle.effects.find((effect) => effect.final);
  assert.equal(finalCycle.batches[current.id], undefined);
  assert.ok(finalEffect);
  assert.equal(finalEffect.entry.legs[2].stake, 7);
  assert.equal(finalEffect.entry.legs[2].matchedStake, 7);
  assert.ok(Math.abs(finalEffect.entry.legs[2].matchedOdds - actualMatchedOdds) < 1e-9);
  assert.equal(finalEffect.entry.economicsBasis, "matched");
});

test("fill antigo delta-only durante o PUT mantém o recibo até surgir acumulado confiável", () => {
  const current = batch("put-old-delta-without-cumulative-proof", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 9,
    odds: ((4 * 7.2) + (5 * 6.8)) / 9,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 5,
    offerState: "partial",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 6,
      stake: 5,
      matchedBefore: 4
    }]
  };

  const editedAfterOldFill = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "edited",
    odds: 6.8,
    stake: 5,
    remaining: 5,
    // Nenhum valor casou no alvo novo (5 - 5 = 0). Este USD 1 só pode ter
    // casado na oferta antiga durante a janela do PUT.
    "matched-bets": [{ stake: 1, "decimal-odds": 7 }]
  };
  const states = worker.pendingLegStates(current, [editedAfterOldFill]);
  assert.equal(states[2].pendingReprice.valuesApplied, true);
  assert.equal(states[2].pendingReprice.ambiguous, true);
  assert.equal(states[2].snapshotConsistent, false);

  const decision = worker.reconcileUnknownReprice(current, states);
  assert.equal(decision.wait, true);
  assert.ok(current.pendingReprice);
  assert.equal(current.repriceConfirmationUnknown, true);
  assert.equal(item.stake, 9, "sem acumulado confiável, não grava o alvo incompleto como total real");
  assert.equal(item.matchedStake, 4);
});

test("delta novo sem acumulado não prova que nenhum fill antigo ocorreu durante o PUT", () => {
  const current = batch("put-hidden-old-fill-plus-new-delta", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 9,
    odds: ((4 * 7.2) + (5 * 6.8)) / 9,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 5,
    offerState: "partial",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 6,
      stake: 5,
      matchedBefore: 4
    }]
  };

  const indistinguishableDelta = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "partial",
    odds: 6.8,
    stake: 5,
    remaining: 4,
    // O snapshot mostra somente USD 1 novo @ 6,8. Ele não consegue revelar se
    // outro USD 1 já havia casado @ 7 antes da edição, portanto não é prova do
    // total acumulado.
    "matched-bets": [{ stake: 1, "decimal-odds": 6.8 }]
  };
  const states = worker.pendingLegStates(current, [indistinguishableDelta]);
  assert.equal(states[2].pendingReprice.valuesApplied, true);
  assert.equal(states[2].pendingReprice.ambiguous, true);

  const decision = worker.reconcileUnknownReprice(current, states);
  assert.equal(decision.wait, true);
  assert.ok(current.pendingReprice);
  assert.equal(current.repriceConfirmationUnknown, true);
  assert.equal(item.stake, 9);
  assert.equal(item.matchedStake, 4);
});

test("stake cumulativa sem odd média não pode precificar delta parcial do PUT", () => {
  const current = batch("put-cumulative-size-without-cumulative-odds", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 9,
    odds: ((4 * 7.2) + (5 * 6.8)) / 9,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 5,
    offerState: "partial",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 6,
      stake: 5,
      matchedBefore: 4
    }]
  };

  const missingAverage = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "partial",
    odds: 6.8,
    stake: 5,
    remaining: 4,
    "stake-matched": 6,
    // O acumulado cresceu USD 2, mas este fragmento informa preço de apenas
    // USD 1. Atribuir os USD 2 inteiros à odd atual produziria lucro incorreto.
    "matched-bets": [{ stake: 1, "decimal-odds": 6.8 }]
  };
  const states = worker.pendingLegStates(current, [missingAverage]);
  assert.equal(states[2].pendingReprice.valuesApplied, true);
  assert.equal(states[2].pendingReprice.ambiguous, true);

  const decision = worker.reconcileUnknownReprice(current, states);
  assert.equal(decision.wait, true);
  assert.ok(current.pendingReprice);
  assert.equal(current.repriceConfirmationUnknown, true);
  assert.equal(item.matchedStake, 4);
  assert.equal(item.matchedOdds, 7.2);
});

test("matched-bets cumulativo completo pode confirmar stake e odd do PUT", () => {
  const current = batch("put-full-cumulative-matched-bets", [true, true, false]);
  const item = current.legs[2];
  Object.assign(item, {
    stake: 9,
    odds: ((4 * 7.2) + (5 * 6.8)) / 9,
    matchedStake: 4,
    matchedOdds: 7.2,
    remainingStake: 5,
    offerState: "partial",
    matched: false
  });
  current.state = "safe-reprice-sent";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "safe",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 6.8,
      currentStake: 6,
      stake: 5,
      matchedBefore: 4
    }]
  };
  const actualMatchedOdds = ((4 * 7.2) + (1 * 7) + (1 * 6.8)) / 6;
  const fullCumulative = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "partial",
    odds: 6.8,
    stake: 5,
    remaining: 4,
    "stake-matched": 6,
    "matched-bets": [
      { stake: 4, "decimal-odds": 7.2 },
      { stake: 1, "decimal-odds": 7 },
      { stake: 1, "decimal-odds": 6.8 }
    ]
  };
  const states = worker.pendingLegStates(current, [fullCumulative]);
  assert.equal(states[2].pendingReprice.valuesApplied, true);
  assert.equal(states[2].pendingReprice.ambiguous, false);

  const decision = worker.reconcileUnknownReprice(current, states);
  assert.equal(decision.wait, false);
  assert.equal(current.pendingReprice, undefined);
  assert.equal(current.repriceConfirmationUnknown, undefined);
  assert.equal(item.stake, 10);
  assert.equal(item.matchedStake, 6);
  assert.ok(Math.abs(item.matchedOdds - actualMatchedOdds) < 1e-9);
  assert.ok(Math.abs(item.odds - 6.98) < 1e-9);
  assert.equal(item.remainingStake, 4);
});

test("PUT incerto na mesma odd sem prova de edição mantém o WAL e o acumulado", () => {
  const current = batch("ambiguous-same-odds-put");
  const item = current.legs[2];
  Object.assign(item, {
    stake: 10,
    odds: 7,
    matchedStake: 4,
    matchedOdds: 7,
    remainingStake: 6,
    offerState: "partial"
  });
  current.state = "reprice-confirmation-unknown";
  current.repriceConfirmationUnknown = true;
  current.pendingReprice = {
    at: Date.now(),
    mode: "force",
    offers: [{
      id: item.offerId,
      runnerId: item.runnerId,
      currentOdds: 7,
      odds: 7,
      currentStake: 6,
      stake: 1,
      matchedBefore: 4
    }]
  };
  const ambiguousOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "edited",
    odds: 7,
    remaining: 1
  };
  const states = worker.pendingLegStates(current, [ambiguousOffer]);
  assert.equal(states[2].pendingReprice.ambiguous, true);
  assert.equal(states[2].matchedStake, 4);
  assert.equal(states[2].snapshotConsistent, false);

  const result = worker.reconcileUnknownReprice(current, states);
  assert.equal(result.wait, true);
  assert.equal(current.repriceConfirmationUnknown, true);
  assert.ok(current.pendingReprice);
  assert.equal(item.stake, 10);
  assert.equal(item.matchedStake, 4);
});

test("odd do último fragmento é combinada com a média casada anterior", () => {
  const current = batch("delta-only-matched-odds");
  const item = current.legs[2];
  item.stake = 5;
  item.odds = 7;
  item.matchedStake = 4;
  item.matchedOdds = 7.2;
  item.remainingStake = 1;
  item.offerState = "partial";
  const finalOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: 7,
    stake: 5,
    remaining: 0,
    "matched-bets": [{ stake: 1, "decimal-odds": 7 }]
  };

  const state = worker.pendingLegStates(current, [finalOffer])[2];
  assert.equal(state.matchedStake, 5);
  assert.ok(Math.abs(state.matchedOdds - 7.16) < 1e-9);
  assert.equal(state.remaining, 0);
});

test("snapshot parcial regressivo não reduz a stake casada acumulada", () => {
  const current = batch("regressive-partial-snapshot");
  const item = current.legs[2];
  item.stake = 5;
  item.odds = 7;
  item.matchedStake = 4;
  item.matchedOdds = 7;
  item.remainingStake = 1;
  item.offerState = "partial";
  const staleOffer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "partial",
    odds: 7,
    stake: 5,
    remaining: 3,
    "matched-bets": [{ stake: 2, "decimal-odds": 7 }]
  };

  const state = worker.pendingLegStates(current, [staleOffer])[2];
  assert.equal(state.state, "partial");
  assert.equal(state.matchedStake, 4);
  assert.equal(state.matchedOdds, 7);
  assert.equal(state.remaining, 3, "remaining bruto é preservado para current-stake do PUT");
  assert.equal(state.accountingRemaining, 1);
  assert.equal(state.snapshotConsistent, false);
  assert.equal(worker.buildRepricePlans([state], {}, settings).ok, false);
  assert.equal(item.stake, 5);
});

test("oferta exata parcial nunca conclui por acumulado igual à stake", async () => {
  const current = batch("exact-partial-full-accumulator", [true, true, false]);
  const partial = {
    ...offerFor(current, 2, "partial", 10),
    status: "partial",
    remaining: 5,
    "matched-bets": [{ stake: 10, "decimal-odds": current.legs[2].odds }]
  };
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [offerFor(current, 0), offerFor(current, 1), partial],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  const pending = result.batches[current.id];
  assert.ok(pending);
  assert.equal(pending.matchedCount, 2);
  assert.equal(pending.legs[2].matched, false);
  assert.equal(pending.legs[2].offerState, "partial");
  assert.equal(pending.legs[2].remainingStake, 5);
  assert.equal(result.effects.some((effect) => effect.final), false);
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
  assert.equal(result.effects[0].entry.economicsBasis, "projected");
});

test("regra da 2.0.2: status matched com remaining positivo não conclui o lote", async () => {
  const current = batch("matched-text-with-positive-remaining", [true, true, false]);
  const contradictory = {
    ...offerFor(current, 2, "matched", 5),
    status: "matched",
    remaining: 5,
    "stake-matched": 5
  };
  assert.equal(worker.classifyOffer(contradictory), "partial");
  assert.equal(worker.reconciledLegMatched(contradictory, 0, 10, 10), false);

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [offerFor(current, 0), offerFor(current, 1), contradictory],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  const pending = result.batches[current.id];
  assert.ok(pending);
  assert.equal(pending.matchedCount, 2);
  assert.equal(pending.legs[2].matched, false);
  assert.equal(pending.legs[2].offerState, "partial");
  assert.equal(pending.legs[2].matchedStake, 5);
  assert.equal(pending.legs[2].remainingStake, 5);
  assert.equal(result.effects.some((effect) => effect.final), false);
});

test("oferta exata ausente nunca conclui por casamento persistido", async () => {
  const current = batch("exact-missing-stale-match", [true, true, false]);
  Object.assign(current.legs[2], {
    matched: true,
    matchedStake: current.legs[2].stake,
    remainingStake: 0,
    offerState: "matched"
  });
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [offerFor(current, 0), offerFor(current, 1)],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  const pending = result.batches[current.id];
  assert.ok(pending);
  assert.equal(pending.matchedCount, 2);
  assert.equal(pending.legs[2].matched, false);
  assert.equal(pending.legs[2].offerState, "unknown");
  assert.equal(result.effects.some((effect) => effect.final), false);
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
  assert.equal(result.effects[0].entry.economicsBasis, "projected");
});

test("ID esperado com customer-ref de outro lote nunca confirma a perna", async () => {
  const current = batch("foreign-customer-ref", [true, true, false]);
  const offers = current.legs.map((_leg, index) => offerFor(current, index));
  offers[2]["customer-ref"] = "outro-lote";
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  const pending = result.batches[current.id];
  assert.ok(pending);
  assert.equal(pending.matchedCount, 2);
  assert.equal(pending.legs[2].matched, false);
  assert.equal(pending.legs[2].offerState, "invalid");
  assert.equal(result.effects.some((effect) => effect.final), false);
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
});

test("snapshot legado aberto e oferta parcial não podem encerrar o lote", async () => {
  const openBase = batch("legacy-open-base");
  openBase.finalReview = {
    baseFills: openBase.legs.map((item) => ({
      ...item,
      matched: true,
      matchedStake: 0,
      remainingStake: undefined,
      offerState: "open"
    })),
    adjustments: []
  };
  assert.equal(worker.batchHasUnmatchedOriginalLeg(openBase), true);
  assert.equal(worker.countPendingOriginalBatches({ [openBase.id]: openBase }), 1);

  const current = batch("legacy-partial-bypass", [true, true, false]);
  Object.assign(current.legs[2], {
    matched: true,
    matchedStake: current.legs[2].stake,
    remainingStake: 0,
    offerState: "matched"
  });
  current.finalReview = {
    baseFills: current.legs.map((item) => ({
      ...item,
      matched: false,
      matchedStake: 0,
      remainingStake: item.stake,
      offerState: "open"
    })),
    adjustments: []
  };
  const partial = {
    ...offerFor(current, 2, "partial", 10),
    status: "partial",
    remaining: 5,
    "matched-bets": [{ stake: 10, "decimal-odds": current.legs[2].odds }]
  };
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    [offerFor(current, 0), offerFor(current, 1), partial],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.ok(result.batches[current.id]);
  assert.equal(result.batches[current.id].matchedCount, 2);
  assert.equal(result.batches[current.id].legs[2].matched, false);
  assert.equal(result.batches[current.id].legs[2].remainingStake, 5);
  assert.equal(result.effects.some((effect) => effect.final), false);
});

test("oferta cancelada com remaining zero não é confundida com casamento integral", async () => {
  const current = batch("cancelled-zero-remaining", [true, true, false]);
  const offers = [
    offerFor(current, 0),
    offerFor(current, 1),
    {
      ...offerFor(current, 2, "open", 0),
      status: "cancelled",
      remaining: 0
    }
  ];
  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [current.id]: current },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.ok(result.batches[current.id]);
  assert.equal(result.batches[current.id].matchedCount, 2);
  assert.equal(result.batches[current.id].legs[2].offerState, "cancelled");
  assert.equal(result.batches[current.id].legs[2].matched, false);
  assert.equal(result.batches[current.id].legs[2].matchedStake, 0);
  assert.equal(result.effects.some((effect) => effect.final), false);
});

test("matched-bets superdimensionado não substitui a odd média contábil", () => {
  const current = batch("oversized-matched-bets");
  const item = current.legs[2];
  item.stake = 10;
  item.odds = 3.2;
  item.matchedStake = 0;
  item.matchedOdds = 0;
  const offer = {
    id: item.offerId,
    "bet-id": item.betId,
    "customer-ref": item.ownerCustomerRef,
    "event-id": current.eventId,
    "market-id": current.marketId,
    "runner-id": item.runnerId,
    side: "back",
    status: "matched",
    odds: 3.2,
    stake: 10,
    remaining: 0,
    "matched-bets": [
      { stake: 10, "decimal-odds": 3 },
      { stake: 10, "decimal-odds": 4 }
    ]
  };

  const state = worker.pendingLegStates(current, [offer])[2];
  assert.equal(state.matchedStake, 10);
  assert.equal(state.matchedOdds, 3.2);
});

test("somente lote com perna original sem casar continua pendente", async () => {
  const complete = batch("same-market-complete");
  const incomplete = batch("same-market-incomplete");
  const offers = [
    ...complete.legs.map((_item, index) => offerFor(complete, index)),
    offerFor(incomplete, 0),
    offerFor(incomplete, 1),
    offerFor(incomplete, 2, "open", 0)
  ];

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [complete.id]: complete, [incomplete.id]: incomplete },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.equal(result.batches[complete.id], undefined);
  assert.ok(result.batches[incomplete.id]);
  assert.equal(result.batches[incomplete.id].matchedCount, 2);
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
  const incompleteEffect = result.effects.find((effect) => effect.batchId === incomplete.id);
  assert.equal(incompleteEffect.entry.economicsBasis, "projected");
});

test("contador pendente considera apenas pernas originais incompletas", () => {
  const complete = batch("counter-complete", [true, true, true]);
  const partial = batch("counter-partial", [true, true, false]);
  partial.legs[2].matchedStake = 4;
  partial.legs[2].remainingStake = 6;
  partial.legs[2].offerState = "partial";
  const unknown = batch("counter-unknown");
  unknown.state = "confirmation-unknown";
  complete.finalReview = { baseFills: complete.legs.map((item) => ({ ...item })), adjustments: [] };

  assert.equal(worker.batchHasUnmatchedOriginalLeg(complete), false);
  assert.equal(worker.batchHasUnmatchedOriginalLeg(partial), true);
  assert.equal(worker.batchHasUnmatchedOriginalLeg(unknown), true);
  assert.equal(worker.countPendingOriginalBatches({
    [complete.id]: complete,
    [partial.id]: partial,
    [unknown.id]: unknown
  }), 2);
});

test("finalReview legado sem ajuste é encerrado sem criar nova aposta", async () => {
  const legacy = batch("legacy-no-adjustment", [true, true, true]);
  legacy.finalReview = {
    baseFills: legacy.legs.map((item) => ({ ...item })),
    adjustments: []
  };

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [legacy.id]: legacy },
    [],
    {},
    "",
    new Map(),
    false
  );

  assert.equal(result.batches[legacy.id], undefined);
  assert.equal(result.effects[0].final, true);
  assert.equal(result.effects[0].entry.economicsBasis, "matched");
});

test("baseFills legado sem IDs próprios ou com IDs divergentes nunca prova 3/3", async () => {
  const withoutIds = batch("legacy-base-without-ids", [true, true, true]);
  withoutIds.finalReview = {
    baseFills: withoutIds.legs.map((item) => {
      const fill = { ...item };
      delete fill.offerId;
      delete fill.betId;
      return fill;
    }),
    adjustments: []
  };
  const divergent = batch("legacy-base-divergent-ids", [true, true, true]);
  divergent.finalReview = {
    baseFills: divergent.legs.map((item, index) => ({
      ...item,
      offerId: `foreign-offer-${index}`,
      betId: `foreign-bet-${index}`
    })),
    adjustments: []
  };

  assert.equal(worker.countPendingOriginalBatches({
    [withoutIds.id]: withoutIds,
    [divergent.id]: divergent
  }), 2);

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [withoutIds.id]: withoutIds, [divergent.id]: divergent },
    [],
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.ok(result.batches[withoutIds.id]);
  assert.ok(result.batches[divergent.id]);
  assert.equal(result.effects.some((effect) => effect.final), false);
  assert.equal(result.batches[withoutIds.id].finalReview, undefined);
  assert.equal(result.batches[divergent.id].finalReview, undefined);
});

test("reconcile detecta ajuste legado sem baseFills e encaminha WAL/dependências nas posições corretas", async () => {
  const legacy = batch("legacy-adjustment-without-base", [true, true, true]);
  legacy.finalReview = {
    adjustments: [{
      name: "Ajuste legado",
      runnerId: "home",
      side: "back",
      ownerCustomerRef: "legacy-without-base-ref",
      offerId: "legacy-without-base-offer",
      betId: "legacy-without-base-bet",
      odds: 2,
      stake: 5,
      matchedStake: 0,
      remainingStake: 5,
      offerState: "open",
      matched: false
    }]
  };
  let calls = 0;
  const dependencies = {
    retireLegacyFinalReview: async (...args) => {
      calls += 1;
      assert.equal(args[2], legacy);
      assert.equal(typeof args[5], "function");
      assert.equal(args[6], dependencies);
      return { terminal: false, changed: true, message: "limpeza em andamento" };
    }
  };

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [legacy.id]: legacy },
    [],
    {},
    "",
    new Map(),
    false,
    dependencies
  );

  assert.equal(calls, 1);
  assert.ok(result.batches[legacy.id]);
  assert.equal(result.effects[0].entry.status, "limpeza em andamento");
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
  assert.equal(result.effects[0].entry.economicsBasis, "projected");
});

test("snapshot legado malformado nunca remove acompanhamento de perna original aberta", async () => {
  const legacy = batch("legacy-malformed-original-open", [true, true, false]);
  legacy.finalReview = { adjustments: [] };
  const offers = [
    offerFor(legacy, 0),
    offerFor(legacy, 1),
    offerFor(legacy, 2, "open", 0)
  ];

  const result = await worker.reconcileBatches(
    { appName: "Teste" },
    settings,
    { [legacy.id]: legacy },
    offers,
    {},
    "",
    new Map(),
    false,
    {
      maybeCancelUnmatchedBrokenTriangle: async () => ({ cancelled: false }),
      maybeAcceptMovedOdd: async () => ({ changed: false })
    }
  );

  assert.ok(result.batches[legacy.id]);
  assert.equal(result.batches[legacy.id].finalReview, undefined);
  assert.equal(result.batches[legacy.id].matchedCount, 2);
  assert.equal(worker.countPendingOriginalBatches(result.batches), 1);
});

test("ajuste legado aberto é apenas cancelado; nenhum POST ou PUT é executado", async () => {
  const legacy = batch("legacy-open-adjustment", [true, true, true]);
  const adjustment = {
    name: "Ajuste legado",
    runnerId: "home",
    side: "back",
    ownerCustomerRef: "legacy-adjustment-ref",
    offerId: "legacy-adjustment-offer",
    betId: "legacy-adjustment-bet",
    odds: 2,
    stake: 5,
    matchedStake: 0,
    remainingStake: 5,
    offerState: "open",
    matched: false
  };
  legacy.finalReview = {
    baseFills: [{ runnerId: "snapshot-inválido" }],
    adjustments: [adjustment]
  };
  const openOffer = {
    id: adjustment.offerId,
    "bet-id": adjustment.betId,
    "customer-ref": adjustment.ownerCustomerRef,
    "event-id": legacy.eventId,
    "market-id": legacy.marketId,
    "runner-id": adjustment.runnerId,
    side: "back",
    status: "open",
    odds: adjustment.odds,
    stake: adjustment.stake,
    remaining: adjustment.stake,
    "stake-matched": 0
  };
  const cancelledOffer = { ...openOffer, status: "cancelled", remaining: 0 };
  let reads = 0;
  let deletes = 0;

  const retired = await worker.retireLegacyFinalReview(
    { api: "https://example.test" },
    settings,
    legacy,
    [openOffer],
    "",
    async (target, updater) => {
      Object.assign(target, updater({ ...target }));
      return { ok: true, batch: target };
    },
    {
      readSettings: async () => settings,
      withExchangeMutationLock: async (task) => task(),
      listOffersForBatches: async () => (++reads === 1 ? [openOffer] : [cancelledOffer]),
      deleteOffersOnce: async (_config, _token, ids) => {
        deletes += 1;
        assert.deepEqual(ids, [adjustment.offerId]);
        return { status: 200, body: {} };
      }
    }
  );

  assert.equal(retired.terminal, true);
  assert.equal(deletes, 1);
  assert.equal(adjustment.offerState, "cancelled");
});

test("DELETE legado aceito sem GET não é reenviado nem presumido como fill ausente", async () => {
  const legacy = batch("legacy-delete-get-failure", [true, true, true]);
  const adjustment = {
    ...leg("home", 20),
    ownerCustomerRef: "legacy-get-failure-ref",
    offerId: "legacy-get-failure-offer",
    betId: "legacy-get-failure-bet",
    odds: 2,
    stake: 5,
    remainingStake: 5,
    offerState: "open"
  };
  legacy.finalReview = {
    baseFills: legacy.legs.map((item) => ({ ...item })),
    adjustments: [adjustment]
  };
  const openOffer = {
    id: adjustment.offerId,
    "bet-id": adjustment.betId,
    "customer-ref": adjustment.ownerCustomerRef,
    "event-id": legacy.eventId,
    "market-id": legacy.marketId,
    "runner-id": adjustment.runnerId,
    side: "back",
    status: "open",
    odds: adjustment.odds,
    stake: adjustment.stake,
    remaining: adjustment.stake,
    "stake-matched": 0
  };
  let reads = 0;
  let deletes = 0;
  const deps = {
    readSettings: async () => settings,
    withExchangeMutationLock: async (task) => task(),
    listOffersForBatches: async () => {
      reads += 1;
      if (reads === 1) return [openOffer];
      throw new Error("GET indisponível após DELETE");
    },
    deleteOffersOnce: async () => {
      deletes += 1;
      return { status: 200, body: {} };
    }
  };
  const persist = async (target, updater) => {
    Object.assign(target, updater({ ...target }));
    return { ok: true, batch: target };
  };

  const first = await worker.retireLegacyFinalReview(
    { api: "https://example.test" }, settings, legacy, [openOffer], "", persist, deps
  );
  assert.equal(first.terminal, false);
  assert.equal(first.wait, true);
  assert.equal(legacy.legacyFinalCleanup.phase, "delete-accepted-awaiting-get");
  assert.equal(deletes, 1);

  legacy.legacyFinalCleanup.nextAttemptAt = 0;
  const second = await worker.retireLegacyFinalReview(
    { api: "https://example.test" }, settings, legacy, [], "", persist, deps
  );
  assert.equal(second.terminal, false);
  assert.equal(second.wait, true);
  assert.equal(adjustment.offerState, "open");
  assert.equal(deletes, 1);
});

test("relatório legado inclui somente a parcela realmente casada do ajuste", async () => {
  const legacy = batch("legacy-partial-report", [true, true, true]);
  legacy.finalReview = {
    baseFills: legacy.legs.map((item) => ({ ...item })),
    adjustments: [{
      ...leg("home", 30),
      name: "Ajuste legado parcial",
      ownerCustomerRef: "legacy-partial-ref",
      offerId: "legacy-partial-offer",
      betId: "legacy-partial-bet",
      odds: 2.4,
      stake: 5,
      matchedStake: 2,
      matchedOdds: 2.2,
      remainingStake: 0,
      offerState: "cancelled",
      matched: false
    }, {
      ...leg("away", 31),
      name: "Ajuste legado sem fill",
      ownerCustomerRef: "legacy-zero-ref",
      offerId: "legacy-zero-offer",
      betId: "legacy-zero-bet",
      odds: 4,
      stake: 3,
      matchedStake: 0,
      remainingStake: 0,
      offerState: "cancelled",
      matched: false
    }]
  };

  const result = await worker.reconcileBatches(
    { appName: "Teste" }, settings, { [legacy.id]: legacy }, [], {}, "", new Map(), false
  );
  const adjustmentLegs = result.effects[0].entry.legs.slice(3);
  assert.equal(adjustmentLegs.length, 1);
  assert.equal(adjustmentLegs[0].name, "Ajuste legado parcial");
  assert.equal(adjustmentLegs[0].stake, 2);
  assert.equal(adjustmentLegs[0].odds, 2.2);
  const report = worker.buildReportPayload({ product: "teste", venue: "Matchbook" }, result.effects[0].reportBatch);
  assert.equal(report.surebetLegs.length, 4);
  assert.equal(report.surebetLegs[3].stake, 2);
  assert.equal(report.surebetLegs[3].odds, 2.2);
});

test("WAL legado nunca troca o ajuste-alvo por outro durante a fila", async () => {
  const legacy = batch("legacy-two-adjustments", [true, true, true]);
  const adjustmentA = {
    ...leg("home", 10),
    ownerCustomerRef: "legacy-a-ref",
    offerId: "legacy-a-offer",
    betId: "legacy-a-bet",
    odds: 2,
    stake: 5,
    remainingStake: 5,
    offerState: "open"
  };
  const adjustmentB = {
    ...leg("away", 11),
    ownerCustomerRef: "legacy-b-ref",
    offerId: "legacy-b-offer",
    betId: "legacy-b-bet",
    odds: 2.2,
    stake: 4,
    remainingStake: 4,
    offerState: "open"
  };
  legacy.finalReview = {
    baseFills: legacy.legs.map((item) => ({ ...item })),
    adjustments: [adjustmentA, adjustmentB]
  };
  const openB = {
    id: adjustmentB.offerId,
    "bet-id": adjustmentB.betId,
    "customer-ref": adjustmentB.ownerCustomerRef,
    "event-id": legacy.eventId,
    "market-id": legacy.marketId,
    "runner-id": adjustmentB.runnerId,
    side: "back",
    status: "open",
    odds: adjustmentB.odds,
    stake: adjustmentB.stake,
    remaining: adjustmentB.stake,
    "stake-matched": 0
  };
  const cancelledB = { ...openB, status: "cancelled", remaining: 0 };
  let deletes = 0;

  const retired = await worker.retireLegacyFinalReview(
    { api: "https://example.test" },
    settings,
    legacy,
    [openB],
    "",
    async (target, updater) => {
      Object.assign(target, updater({ ...target }));
      return { ok: true, batch: target };
    },
    {
      readSettings: async () => settings,
      withExchangeMutationLock: async (task) => task(),
      listOffersForBatches: async () => [cancelledB],
      deleteOffersOnce: async () => {
        deletes += 1;
        return { status: 200, body: {} };
      }
    }
  );

  assert.equal(retired.terminal, false);
  assert.equal(retired.wait, false);
  assert.equal(deletes, 0);
  assert.equal(adjustmentA.offerState, "open");
  assert.equal(adjustmentB.offerState, "cancelled");
});
