const DEFAULTS = Object.freeze({ enabled: true });
const REQUEST_TIMEOUT_MS = 8_000;
const ENTRIES_LIMIT = 150;
const PENDING_MAX_AGE_MS = 30 * 60 * 60 * 1_000;
const EXECUTED_MAX_AGE_MS = 10 * 60 * 1_000;
const SESSION_RESULT_KEY = "lucroCertoSessionResult";
const EXECUTION_CONTEXT_PREFIX = "ctx:";
const STORAGE = Object.freeze({
  status: "lucroCertoStatus", entries: "lucroCertoEntries", total: "lucroCertoEntryTotal",
  pending: "lucroCertoPending", opportunities: "lucroCertoOpportunities", executed: "lucroCertoExecuted"
});

const MIN_STAKE = 1;
const HEADER_BALANCE_THROTTLE_MS = 6_000;
const INPLAY_INFO_URLS = Object.freeze([
  "https://betbra.bet.br/client/api/jumper/feedSports/inplay-info",
  "https://betbra.bet.br/client/api/jumper/feedSports/inplayInfo/eventsRadar"
]);

let running = false;
let timer = null;
let sessionQueue = Promise.resolve();
const ports = new Set();
let lastHeaderBalance = { at: 0, value: -1 };

function control() {
  if (!self.__LCB_CONTROL__) throw new Error("Controle remoto Lucro Certo não carregado");
  return self.__LCB_CONTROL__;
}

function installLucroCertoWorker(config) {
  const alarmName = "lucro-certo-betbra-fallback";
  const createAlarm = () => chrome.alarms.create(alarmName, { periodInMinutes: 0.5 });
  try { chrome.storage.local.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }); } catch { /* compatibilidade */ }

  chrome.runtime.onInstalled.addListener(async (details) => {
    createAlarm();
    await control().ensureDeviceId();
    if (details.reason === "install") await chrome.storage.sync.set(DEFAULTS);
    schedule(config, 100);
  });
  chrome.runtime.onStartup.addListener(() => {
    createAlarm();
    void control().ensureDeviceId();
    void control().flushAudit(config);
    schedule(config, 100);
  });
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) void scan(config, "alarme");
  });
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "lucro-certo-betbra-keepalive") return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    schedule(config);
  });
  chrome.action.onClicked.addListener(() => { void showOrInjectPanel(); });
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender?.id && sender.id !== chrome.runtime.id) return false;
    if (message?.type === "LCB_GET_STATE") {
      void Promise.all([
        chrome.storage.sync.get(DEFAULTS),
        chrome.storage.local.get({
          [STORAGE.status]: {}, [STORAGE.entries]: [], [STORAGE.total]: 0,
          [STORAGE.pending]: {}, [STORAGE.opportunities]: []
        }),
        readSessionResult()
      ]).then(async ([settings, local, sessionResult]) => {
        const rawEntries = Array.isArray(local[STORAGE.entries]) ? local[STORAGE.entries] : [];
        const entries = rawEntries.filter(shouldExposeEntry);
        if (entries.length !== rawEntries.length) {
          await chrome.storage.local.set({ [STORAGE.entries]: entries });
        }
        reply({
          ok: true, settings, status: local[STORAGE.status] || {}, control: control().displayState(),
          entries, entryTotal: Number(local[STORAGE.total] || 0),
          opportunities: local[STORAGE.opportunities] || [],
          pending: Object.keys(local[STORAGE.pending] || {}).length, sessionResult
        });
      });
      return true;
    }
    if (message?.type === "LCB_SET_SETTINGS") {
      void (async () => {
        if (typeof message?.patch?.enabled === "boolean") await chrome.storage.sync.set({ enabled: message.patch.enabled });
        schedule(config, 0);
        reply({ ok: true });
      })();
      return true;
    }
    if (message?.type === "LCB_SCAN_NOW") {
      void scanAfterCurrent(config, "manual").then((result) => reply({ ok: true, result }))
        .catch((error) => reply({ ok: false, error: errorMessage(error) }));
      return true;
    }
    return false;
  });
  schedule(config, 100);
}

async function scanAfterCurrent(config, reason) {
  while (running) await delay(40);
  return scan(config, reason);
}

function schedule(config, delayMs = null) {
  if (timer) clearTimeout(timer);
  const value = delayMs == null ? Number(config.scanIntervalMs || 750) : delayMs;
  timer = setTimeout(() => { timer = null; void scan(config, "contínuo"); }, Math.max(50, value));
}

async function scan(config, trigger) {
  if (running) return { skipped: true };
  running = true;
  const startedAt = Date.now();
  try {
    const settings = { ...DEFAULTS, ...(await chrome.storage.sync.get(DEFAULTS)) };
    const local = await chrome.storage.local.get({ [STORAGE.pending]: {} });
    let pending = normalizePending(local[STORAGE.pending]);
    let lease;
    try {
      lease = await control().acquireLease(config, {
        pendingCount: Object.keys(pending).length, running: true,
        localEnabled: settings.enabled
      });
    } catch (error) {
      await reconcilePending(config, pending).catch(() => undefined);
      await setStatus({
        scanning: false, message: "Controle remoto indisponível", lastError: errorMessage(error),
        durationMs: Date.now() - startedAt, lastScanAt: Date.now(), trigger,
        ...controlFields(control().displayState())
      });
      return { ok: false, error: errorMessage(error) };
    }

    pending = await reconcilePending(config, pending);
    const pendingCount = Object.keys(pending).length;
    const allowNew = settings.enabled === true && control().allowsNewEntries(lease);
    if (!allowNew) {
      await setStatus({
        scanning: false,
        message: settings.enabled ? (lease.reason || "Novas entradas bloqueadas pelo ADM") : "Execução automática desligada",
        lastError: "", lastRejection: "", events: 0, opportunities: 0, pending: pendingCount,
        durationMs: Date.now() - startedAt, lastScanAt: Date.now(), trigger, ...controlFields(lease)
      });
      return { ok: true, blocked: true };
    }

    await setStatus({ scanning: true, message: "Scanner dourado em alta velocidade", lastError: "", trigger, ...controlFields(lease) });
    const deviceId = await control().ensureDeviceId();
    const scanResult = await control().request(config, "lucro-certo/scan", { product: config.product, deviceId });
    const opportunities = Array.isArray(scanResult?.opportunities) ? scanResult.opportunities : [];
    await chrome.storage.local.set({ [STORAGE.opportunities]: opportunities.slice(0, 50) });

    const state = await chrome.storage.local.get({ [STORAGE.executed]: {} });
    const executionLocks = normalizeExecutionLocks(
      state[STORAGE.executed] && typeof state[STORAGE.executed] === "object" ? state[STORAGE.executed] : {},
      Date.now()
    );
    if (executionLocks.changed) await chrome.storage.local.set({ [STORAGE.executed]: executionLocks.executed });
    const pendingKeys = new Set(Object.values(pending).map((batch) => batch.key));
    const pendingContextKeys = new Set(
      Object.values(pending)
        .map((batch) => opportunityContextKey(batch))
        .filter(Boolean)
    );
    const candidate = opportunities.find((item) =>
      item?.key &&
      !executionLocks.byKey.has(item.key) &&
      !executionLocks.byContext.has(opportunityContextKey(item)) &&
      !pendingKeys.has(item.key) &&
      !pendingContextKeys.has(opportunityContextKey(item))
    );
    let placed = 0;
    let lastRejection = "";
    if (candidate) {
      try {
        const result = await executeOpportunity(config, candidate, pending, executionLocks.executed);
        pending = result.pending; placed = result.placed ? 1 : 0; lastRejection = result.reason || "";
      } catch (error) { lastRejection = errorMessage(error); }
    }
    await setStatus({
      scanning: false,
      message: placed ? "Lay enviado após confirmação BetBra + FotMob" : "Monitorando placares impossíveis",
      lastError: "", lastRejection, events: Number(scanResult?.events || 0),
      opportunities: opportunities.length, pending: Object.keys(pending).length,
      durationMs: Date.now() - startedAt, lastScanAt: Date.now(), trigger,
      balance: await readBalance().catch(() => -1), ...controlFields(control().displayState())
    });
    return { ok: true, opportunities: opportunities.length, placed };
  } catch (error) {
    await setStatus({
      scanning: false, message: "Scanner aguardando nova tentativa", lastError: errorMessage(error),
      durationMs: Date.now() - startedAt, lastScanAt: Date.now(), trigger,
      ...controlFields(control().displayState())
    });
    return { ok: false, error: errorMessage(error) };
  } finally {
    running = false;
    schedule(config);
  }
}

async function executeOpportunity(config, opportunity, pending, executed) {
  const deviceId = await control().ensureDeviceId();
  const balance = await readBalance(true);
  const exposure = marketExposureBudget(pending, opportunity.eventId, opportunity.marketId, balance);
  const eventBudget = exposure.budget;
  if (!(eventBudget >= 1)) {
    return { pending, placed: false, reason: "Saldo executável insuficiente para iniciar o evento" };
  }
  const requestedLiability = eventBudget;
  const operationId = `${opportunity.key}:${Date.now()}:${randomId()}`;
  const provisionalOdds = Number(opportunity.layOdds);
  const batch = {
    id: operationId, key: opportunity.key, eventId: String(opportunity.eventId),
    eventName: String(opportunity.eventName), home: String(opportunity.home), away: String(opportunity.away),
    start: String(opportunity.start || ""), marketId: String(opportunity.marketId),
    runnerId: String(opportunity.runnerId), targetScore: String(opportunity.targetScore),
    liveScore: String(opportunity.liveScore || ""), minute: Number(opportunity.minute), odds: provisionalOdds,
    stake: Math.floor((requestedLiability / (provisionalOdds - 1)) * 100) / 100,
    liability: requestedLiability, eventBudget, reusesMarketExposure: exposure.reuses, expectedProfit: 0,
    confirmation: null, state: "prepared", createdAt: Date.now(), updatedAt: Date.now(),
    offerId: "", betId: "", matchedStake: 0, remainingStake: 0, controlPermitId: ""
  };
  const fresh = await control().request(config, "lucro-certo/confirm", {
    product: config.product, deviceId, eventId: opportunity.eventId,
    home: opportunity.home, away: opportunity.away, start: opportunity.start,
    targetScore: opportunity.targetScore, marketId: opportunity.marketId, runnerId: opportunity.runnerId
  });
  const confirmation = fresh?.confirmation;
  if (!confirmation?.confirmedAt) return { pending, placed: false, reason: "Confirmação final ausente" };
  const confirmed = evaluateConfirmation(confirmation, opportunity);
  if (!confirmed.ok) return { pending, placed: false, reason: confirmed.reason };
  const localScore = await readLocalBetbraScore(opportunity);
  if (!localScore.ok) return { pending, placed: false, reason: localScore.reason };
  if (!scoresEqual(localScore.score, confirmed.live)) {
    return {
      pending,
      placed: false,
      reason: `Placar local BetBra ${formatScore(localScore.score)} diverge da confirmação ${formatScore(confirmed.live)}`
    };
  }
  if (!targetImpossible(localScore.score, confirmed.target)) {
    return {
      pending,
      placed: false,
      reason: `Placar local ${formatScore(localScore.score)} ainda permite Lay ${opportunity.targetScore}`
    };
  }
  const quote = await readFreshLayQuote(config, opportunity);
  if (!quote.ok) return { pending, placed: false, reason: quote.reason };
  const odds = Number(quote.odds);
  if (!(odds >= Number(config.minLayOdds)) || odds > Number(config.maxLayOdds)) {
    return { pending, placed: false, reason: "Odd fresca fora da faixa autorizada" };
  }
  const sized = stakeFromLiability(requestedLiability, odds);
  if (!sized.ok) return { pending, placed: false, reason: sized.reason };
  const stake = sized.stake;
  const liability = roundMoney(stake * (odds - 1));
  batch.liveScore = formatScore(confirmed.live);
  batch.minute = Number(confirmation.minute);
  batch.odds = odds;
  batch.stake = stake;
  batch.liability = liability;
  batch.remainingStake = stake;
  batch.expectedProfit = roundMoney(stake * (1 - Number(config.commission || 2.8) / 100));
  batch.confirmation = {
    betbra: formatScore(confirmed.betbra),
    fotmob: formatScore(confirmed.fotmob),
    local: formatScore(localScore.score),
    at: confirmation.confirmedAt
  };
  const latestSettings = await chrome.storage.sync.get(DEFAULTS);
  if (latestSettings.enabled !== true) {
    return { pending, placed: false, reason: "Execução desligada antes do envio" };
  }
  // A lease do ciclo já está em memória; o authorize revalida a política no
  // servidor sem gastar uma segunda renovação. Assim a confirmação fresca
  // fica o mais perto possível do commit e do POST.
  const decision = await control().authorize(config, "open_batch", operationFromBatch(batch, "Dupla confirmação concluída"), {
    pendingCount: Object.keys(pending).length, running: true, localEnabled: true,
    reuseCurrentLease: true
  });
  if (!decision.allowed || !decision.permit?.permitId) {
    return { pending, placed: false, reason: decision.reason || "Entrada bloqueada pelo ADM" };
  }
  batch.controlPermitId = decision.permit.permitId;
  await control().commitMutation(config, {
    permitId: batch.controlPermitId, action: "open_batch",
    operation: operationFromBatch(batch, "POST Lay autorizado e iniciado")
  });

  let response;
  try {
    response = await pageRequest(`${config.api}/offers`, {
      method: "POST",
      body: JSON.stringify({
        "odds-type": "DECIMAL", "exchange-type": "back-lay", "customer-ref": operationId,
        offers: [{ "event-id": batch.eventId, "market-id": batch.marketId, "runner-id": batch.runnerId,
          side: "lay", odds: batch.odds, stake: batch.stake, "keep-in-play": false }]
      })
    });
  } catch (error) {
    batch.state = error?.definite === false ? "confirmation-unknown" : "failed";
    batch.lastError = errorMessage(error);
    if (batch.state === "confirmation-unknown") {
      const lockAt = Date.now();
      pending[batch.id] = batch; executed[batch.key] = lockAt;
      const contextLock = `${EXECUTION_CONTEXT_PREFIX}${opportunityContextKey(batch)}`;
      executed[contextLock] = lockAt;
      await chrome.storage.local.set({ [STORAGE.pending]: pending, [STORAGE.executed]: executed });
    }
    await control().queueAudit(config, {
      permitId: batch.controlPermitId, action: "open_batch",
      status: batch.state === "confirmation-unknown" ? "confirmation-unknown" : "failed",
      operation: operationFromBatch(batch, batch.lastError)
    });
    if (batch.state === "failed") throw error;
    await upsertEntry(entryFromBatch(batch));
    return { pending, placed: false, reason: "Envio sem confirmação; aguardando GET" };
  }

  const created = firstOffer(response.body);
  batch.offerId = offerId(created); batch.betId = betId(created);
  batch.state = "accepted"; batch.updatedAt = Date.now();
  const lockAt = Date.now();
  pending[batch.id] = batch; executed[batch.key] = lockAt;
  const contextLock = `${EXECUTION_CONTEXT_PREFIX}${opportunityContextKey(batch)}`;
  executed[contextLock] = lockAt;
  await chrome.storage.local.set({ [STORAGE.pending]: pending, [STORAGE.executed]: executed });
  await control().queueAudit(config, {
    permitId: batch.controlPermitId, action: "open_batch", status: "accepted",
    operation: operationFromBatch(batch, "Lay aceito; aguardando casamento")
  });
  await upsertEntry(entryFromBatch(batch), true);
  const reconciled = await reconcilePending(config, pending);
  return { pending: reconciled, placed: true, reason: "" };
}

async function reconcilePending(config, initial) {
  const pending = normalizePending(initial);
  const ids = Object.keys(pending);
  if (!ids.length) return pending;
  let offers = [];
  try { offers = await listAllOffers(config); } catch { return pending; }
  let changed = false;
  for (const id of ids) {
    const batch = pending[id]; if (!batch) continue;
    const exact = findBatchOffer(offers, batch);
    let state = exact ? classifyOffer(exact) : "unknown";
    let matched = exact ? offerMatchedSize(exact) : Number(batch.matchedStake || 0);
    if (state === "matched" && matched < 0.01) matched = Number(batch.stake || 0);
    let remaining = exact && Number.isFinite(offerRemaining(exact))
      ? Math.max(0, offerRemaining(exact)) : Math.max(0, Number(batch.stake || 0) - matched);
    if (matched !== Number(batch.matchedStake || 0) || remaining !== Number(batch.remainingStake || 0)) changed = true;
    batch.matchedStake = roundMoney(matched); batch.remainingStake = roundMoney(remaining); batch.updatedAt = Date.now();
    if (exact) { batch.offerId = offerId(exact) || batch.offerId; batch.betId = betId(exact) || batch.betId; }
    if (exact && remaining >= 0.01 && (state === "open" || state === "partial")) {
      const cancellation = await cancelUnmatchedRemainder(config, batch, exact, ids.length);
      changed = true;
      if (!cancellation.cancelled) {
        await upsertEntry(entryFromBatch(batch)); pending[id] = batch;
        continue;
      }
      remaining = 0; batch.remainingStake = 0; batch.cancelledAt = Date.now();
      state = matched >= 0.01 ? "matched" : "cancelled";
    }
    if (state === "cancelled" && matched < 0.01) {
      batch.state = "failed"; batch.realizedProfit = 0; batch.lastError = "Oferta cancelada sem casamento";
      await control().queueAudit(config, {
        permitId: batch.controlPermitId || null, action: auditAction(batch), status: "failed",
        operation: operationFromBatch(batch, batch.lastError)
      });
      await upsertEntry(entryFromBatch(batch)); delete pending[id]; changed = true;
      continue;
    }
    if (matched >= 0.01 && batch.state !== "matched") {
      batch.state = "matched"; changed = true;
      await control().queueAudit(config, {
        permitId: batch.controlPermitId || null, action: auditAction(batch), status: "partial",
        operation: operationFromBatch(batch, "Lay casado; aguardando liquidação")
      });
      await upsertEntry(entryFromBatch(batch));
    }
    const ageExpired = Date.now() - Number(batch.createdAt || 0) > PENDING_MAX_AGE_MS;
    const settlement = await eventSettlementState(config, batch).catch(() => ({ state: "open", finalScore: "" }));
    const eventState = settlement.state;
    if (settlement.finalScore && settlement.finalScore !== batch.finalScore) {
      batch.finalScore = settlement.finalScore;
      changed = true;
    }
    if (eventState === "open") {
      if (ageExpired && batch.matchedStake < 0.01) {
        batch.state = "failed"; batch.realizedProfit = 0; batch.lastError = "Oferta não casada e prazo de acompanhamento encerrado";
        await control().queueAudit(config, { permitId: batch.controlPermitId || null, action: auditAction(batch), status: "failed", operation: operationFromBatch(batch, batch.lastError) });
        await upsertEntry(entryFromBatch(batch)); delete pending[id]; changed = true;
      }
      continue;
    }
    if (eventState === "void") {
      batch.state = "failed"; batch.realizedProfit = 0; batch.lastError = "Evento anulado, abandonado ou adiado";
      await control().queueAudit(config, { permitId: batch.controlPermitId || null, action: auditAction(batch), status: "failed", operation: operationFromBatch(batch, batch.lastError) });
      await upsertEntry(entryFromBatch(batch)); delete pending[id]; changed = true;
      continue;
    }
    if (batch.matchedStake >= 0.01) {
      batch.state = "completed";
      batch.realizedProfit = roundMoney(batch.matchedStake * (1 - Number(config.commission || 2.8) / 100));
      await control().queueAudit(config, {
        permitId: batch.controlPermitId || null, action: auditAction(batch), status: "completed",
        operation: operationFromBatch(batch, "Mercado encerrado; lucro confirmado")
      });
      await recordSessionResult(batch);
    } else {
      batch.state = "failed"; batch.realizedProfit = 0;
      await control().queueAudit(config, {
        permitId: batch.controlPermitId || null, action: auditAction(batch), status: "failed",
        operation: operationFromBatch(batch, "Mercado encerrado sem casamento")
      });
    }
    await upsertEntry(entryFromBatch(batch)); delete pending[id]; changed = true;
  }
  if (changed) await chrome.storage.local.set({ [STORAGE.pending]: pending });
  return pending;
}

async function cancelUnmatchedRemainder(config, batch, exact, pendingCount) {
  const id = offerId(exact) || betId(exact);
  if (!id) {
    batch.lastError = "Oferta aberta sem ID exato; cancelamento bloqueado";
    return { cancelled: false };
  }
  let decision;
  try {
    decision = await control().authorize(config, "protect_pending", operationFromBatch(batch, "Autorizando cancelamento do saldo não correspondido"), {
      pendingCount: Math.max(1, Number(pendingCount || 0)), running: true, localEnabled: true,
      reuseCurrentLease: true
    });
  } catch (error) {
    batch.lastError = `Cancelamento bloqueado pelo controle: ${errorMessage(error)}`;
    return { cancelled: false };
  }
  if (!decision.allowed || !decision.permit?.permitId) {
    batch.lastError = decision.reason || "Cancelamento bloqueado pelo ADM";
    return { cancelled: false };
  }
  batch.controlPermitId = decision.permit.permitId;
  batch.controlAction = "protect_pending";
  try {
    await control().commitMutation(config, {
      permitId: batch.controlPermitId, action: "protect_pending",
      operation: operationFromBatch(batch, "DELETE do saldo não correspondido autorizado")
    });
  } catch (error) {
    batch.lastError = `Cancelamento bloqueado no commit: ${errorMessage(error)}`;
    return { cancelled: false };
  }
  try {
    try {
      await pageRequest(`${config.api}/offers`, {
        method: "DELETE", body: JSON.stringify({ offers: [{ id }] })
      });
    } catch (error) {
      if (![400, 404, 405, 422].includes(Number(error?.status || 0))) throw error;
      await pageRequest(`${config.api}/offers/${encodeURIComponent(id)}`, { method: "DELETE" });
    }
    batch.lastError = "";
    return { cancelled: true };
  } catch (error) {
    batch.state = "cancel-confirmation-unknown";
    batch.lastError = `Cancelamento sem confirmação: ${errorMessage(error)}`;
    await control().queueAudit(config, {
      permitId: batch.controlPermitId, action: "protect_pending", status: "confirmation-unknown",
      operation: operationFromBatch(batch, batch.lastError)
    });
    return { cancelled: false };
  }
}

function auditAction(batch) {
  return batch?.controlAction === "protect_pending" ? "protect_pending" : "open_batch";
}

function operationFromBatch(batch, message = "") {
  return {
    operationId: batch.id, eventId: batch.eventId, eventName: batch.eventName,
    marketId: batch.marketId, marketName: `Resultado Correto · Lay ${batch.targetScore}`,
    minute: Number.isFinite(Number(batch.minute)) ? Number(batch.minute) : null,
    totalStake: Number(batch.stake || 0), expectedProfit: Number(batch.expectedProfit || 0),
    realizedProfit: batch.state === "completed" ? Number(batch.realizedProfit || 0) : null,
    legs: [{ runnerId: batch.runnerId, selection: `Lay ${batch.targetScore}`, odds: Number(batch.odds || 0),
      stake: Number(batch.stake || 0), matchedStake: Number(batch.matchedStake || 0),
      remainingStake: Number(batch.remainingStake || 0) }],
    message: `${message} · placar ${batch.liveScore || "?"} · responsabilidade R$ ${money(batch.liability || 0)}` +
      (batch.reusesMarketExposure ? " · exposição do mesmo mercado reutilizada" : " · primeira ordem usa o saldo executável")
  };
}

function entryFromBatch(batch) {
  return {
    id: batch.id, offerId: batch.offerId || "", betId: batch.betId || "", eventName: batch.eventName,
    targetScore: batch.targetScore, liveScore: batch.liveScore,
    minute: batch.minute, odds: batch.odds, stake: batch.stake, liability: batch.liability,
    eventBudget: batch.eventBudget, reusesMarketExposure: batch.reusesMarketExposure === true,
    expectedProfit: batch.expectedProfit, realizedProfit: batch.realizedProfit ?? null,
    finalScore: batch.finalScore || "",
    matchedStake: batch.matchedStake, remainingStake: batch.remainingStake, state: batch.state,
    status: entryStatus(batch), submittedAt: batch.createdAt, lastError: batch.lastError || ""
  };
}
function entryStatus(batch) {
  if (batch.state === "completed") return `Lucro confirmado · R$ ${money(batch.realizedProfit || 0)}`;
  if (batch.state === "matched") return "Lay casado · aguardando liquidação";
  if (batch.state === "cancel-confirmation-unknown") return batch.lastError || "Cancelamento sem confirmação · conferindo";
  if (batch.state === "failed") return batch.lastError || "Encerrado sem casamento";
  if (batch.state === "confirmation-unknown") return "Envio sem confirmação · conferindo";
  return "Lay enviado · aguardando casamento";
}

async function upsertEntry(entry, increment = false) {
  const local = await chrome.storage.local.get({ [STORAGE.entries]: [], [STORAGE.total]: 0 });
  const entries = Array.isArray(local[STORAGE.entries]) ? [...local[STORAGE.entries]] : [];
  const index = entries.findIndex((item) => item?.id === entry.id);

  if (!shouldPersistEntry(entry)) {
    if (index < 0) return;
    entries.splice(index, 1);
    await chrome.storage.local.set({
      [STORAGE.entries]: entries.slice(0, ENTRIES_LIMIT),
      [STORAGE.total]: Number(local[STORAGE.total] || 0)
    });
    return;
  }

  if (index >= 0) entries[index] = { ...entries[index], ...entry };
  else entries.unshift(entry);

  await chrome.storage.local.set({
    [STORAGE.entries]: entries.slice(0, ENTRIES_LIMIT),
    [STORAGE.total]: increment && index < 0 ? Number(local[STORAGE.total] || 0) + 1 : Number(local[STORAGE.total] || 0)
  });
}

function shouldExposeEntry(entry) {
  return shouldPersistEntry(entry);
}

function shouldPersistEntry(entry) {
  const state = String(entry?.state || "");
  const hasIdentity = Boolean(String(entry?.offerId || "").trim() || String(entry?.betId || "").trim());
  if (state === "confirmation-unknown" || state === "cancel-confirmation-unknown") return false;
  return hasIdentity;
}

async function readSessionResult() {
  const fallback = { total: 0, confirmedCount: 0, confirmedIds: [], startedAt: Date.now(), updatedAt: Date.now() };
  try {
    if (!chrome.storage.session) return fallback;
    const stored = await chrome.storage.session.get({ [SESSION_RESULT_KEY]: fallback });
    return stored[SESSION_RESULT_KEY] || fallback;
  } catch { return fallback; }
}
function recordSessionResult(batch) {
  const next = sessionQueue.catch(() => undefined).then(async () => {
    const current = await readSessionResult();
    const ids = new Set(Array.isArray(current.confirmedIds) ? current.confirmedIds : []);
    if (ids.has(batch.id)) return current;
    ids.add(batch.id);
    const result = { total: roundMoney(Number(current.total || 0) + Number(batch.realizedProfit || 0)),
      confirmedCount: Number(current.confirmedCount || 0) + 1, confirmedIds: [...ids],
      startedAt: current.startedAt || Date.now(), updatedAt: Date.now() };
    try { await chrome.storage.session?.set({ [SESSION_RESULT_KEY]: result }); } catch { /* sessão volátil */ }
    return result;
  });
  sessionQueue = next.catch(() => undefined); return next;
}

async function setStatus(patch) {
  const local = await chrome.storage.local.get({ [STORAGE.status]: {} });
  const status = { ...(local[STORAGE.status] || {}), ...patch };
  await chrome.storage.local.set({ [STORAGE.status]: status });
  for (const tab of await betbraTabs()) {
    try { await chrome.tabs.sendMessage(tab.id, { type: "LCB_STATUS", status }); } catch { /* painel ausente */ }
  }
}
function controlFields(lease) {
  return { remoteMode: String(lease?.mode || "blocked"), remoteReason: String(lease?.reason || ""),
    remoteAvailable: lease?.available === true, remoteExpiresAt: String(lease?.expiresAt || "") };
}

async function betbraTabs() {
  const tabs = await chrome.tabs.query({ url: ["https://betbra.bet.br/*", "https://www.betbra.bet.br/*", "https://mexchange.betbra.bet.br/*"] });
  return tabs.filter((tab) => Number.isInteger(tab.id));
}
async function showOrInjectPanel() {
  for (const tab of await betbraTabs()) {
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "LCB_SHOW_PANEL" });
      return true;
    } catch {
      try {
        await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content/inject.css"] });
        await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/panel.js"] });
        return true;
      } catch { /* tenta a próxima aba BetBra */ }
    }
  }
  return false;
}
class ApiError extends Error {
  constructor(message, status = 0, definite = true) { super(message); this.status = status; this.definite = definite; }
}
async function pageRequest(url, options = {}) {
  const method = options.method || "GET"; const mutation = !/^(GET|HEAD)$/i.test(method);
  for (const tab of await betbraTabs()) {
    try {
      const probes = await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, world: "MAIN", func: () => location.href });
      const frame = probes.find((item) => /^https:\/\/mexchange\.betbra\.bet\.br\//i.test(String(item.result || "")));
      if (!Number.isInteger(frame?.frameId)) continue;
      const result = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frame.frameId] }, world: "MAIN",
        func: async (requestUrl, requestMethod, rawBody, timeoutMs) => {
          const controller = new AbortController(); const timeout = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const response = await fetch(requestUrl, { method: requestMethod, credentials: "include", cache: "no-store",
              headers: { Accept: "application/json", ...(rawBody ? { "Content-Type": "application/json" } : {}) },
              body: rawBody || undefined, signal: controller.signal });
            const text = await response.text(); let body = {};
            try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
            return { reached: true, ok: response.ok, status: response.status, body };
          } catch (error) { return { reached: false, error: String(error?.message || error) }; }
          finally { clearTimeout(timeout); }
        }, args: [url, method, options.body || "", REQUEST_TIMEOUT_MS]
      });
      const response = result[0]?.result;
      if (!response?.reached) throw new ApiError(`Falha no frame BetBra: ${response?.error || "sem resposta"}`, 0, false);
      if (!response.ok) throw new ApiError(apiError(response.body, response.status), response.status, true);
      return response;
    } catch (error) {
      if (mutation) throw error instanceof ApiError ? error : new ApiError(errorMessage(error), 0, false);
    }
  }
  throw new ApiError("Abra a Exchange BetBra neste navegador", 0, false);
}

async function pageFetch(url) {
  for (const tab of await betbraTabs()) {
    try {
      const probes = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => location.href
      });
      const frames = (probes || []).filter((item) => (
        Number.isInteger(item?.frameId) &&
        /^https:\/\/((www|mexchange)\.)?betbra\.bet\.br\//i.test(String(item.result || ""))
      ));
      frames.sort((left, right) => {
        const leftMain = /^https:\/\/(www\.)?betbra\.bet\.br\//i.test(String(left.result || ""));
        const rightMain = /^https:\/\/(www\.)?betbra\.bet\.br\//i.test(String(right.result || ""));
        return Number(rightMain) - Number(leftMain);
      });
      for (const frame of frames) {
        const result = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [frame.frameId] },
          world: "MAIN",
          func: async (requestUrl, timeoutMs) => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);
            try {
              const response = await fetch(requestUrl, {
                method: "GET",
                credentials: "include",
                cache: "no-store",
                headers: { Accept: "application/json" },
                signal: controller.signal
              });
              const text = await response.text();
              let body = {};
              try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
              return { reached: true, ok: response.ok, status: response.status, body };
            } catch (error) {
              return { reached: false, error: String(error?.message || error) };
            } finally {
              clearTimeout(timeout);
            }
          },
          args: [url, REQUEST_TIMEOUT_MS]
        });
        const response = result[0]?.result;
        if (response?.reached && response.ok) return response;
      }
    } catch { /* tenta a próxima aba */ }
  }
  return null;
}

function inplayItems(body) {
  if (Array.isArray(body)) return body;
  for (const value of [body?.data, body?.events, body?.items, body?.results, body?.data?.events]) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

async function readLocalBetbraScore(opportunity) {
  const names = { home: String(opportunity?.home || ""), away: String(opportunity?.away || "") };
  if (!names.home || !names.away) {
    return { ok: false, reason: "Times da oportunidade ausentes para orientar o placar local" };
  }
  const rows = [];
  for (const url of INPLAY_INFO_URLS) {
    const response = await pageFetch(url);
    if (!response) continue;
    rows.push(...inplayItems(response.body));
  }
  const item = rows.find((row) => String(row?.eventId || row?.event_id || row?.id || "") === String(opportunity.eventId));
  if (!item) return { ok: false, reason: "Placar local da BetBra indisponível no inplay" };
  const direct = readDirectScore(names, item.score);
  if (!direct.ok) {
    return {
      ok: false,
      reason: direct.reason === "inverted"
        ? "Inplay da BetBra veio com casa/visitante invertidos"
        : "Inplay da BetBra sem ordem direta casa/visitante"
    };
  }
  return { ok: true, score: direct.score };
}

async function listAllOffers(config) {
  const output = []; const seen = new Set(); let offset = 0;
  for (let pageNo = 0; pageNo < 10; pageNo++) {
    const response = await pageRequest(`${config.api}/offers?offset=${offset}&per-page=200`);
    const page = offerItems(response.body); if (!page.length) break;
    const fingerprint = page.map((item) => `${offerId(item)}:${betId(item)}`).join("|");
    if (!fingerprint || seen.has(fingerprint)) break;
    seen.add(fingerprint); output.push(...page); if (page.length < 200) break; offset += page.length;
  }
  return output;
}
function findBatchOffer(offers, batch) {
  const expected = [batch.offerId, batch.betId].filter(Boolean);
  const exact = offers.find((offer) => expected.some((id) => [offerId(offer), betId(offer)].includes(id)) &&
    eventIdOf(offer) === batch.eventId && marketIdOf(offer) === batch.marketId && runnerIdOf(offer) === batch.runnerId &&
    /lay/i.test(String(offer?.side || offer?.type || "")));
  if (exact) return exact; if (expected.length) return null;
  const candidates = offers.filter((offer) => eventIdOf(offer) === batch.eventId && marketIdOf(offer) === batch.marketId &&
    runnerIdOf(offer) === batch.runnerId && /lay/i.test(String(offer?.side || offer?.type || "")) &&
    Math.abs(offerOdds(offer) - Number(batch.odds)) < 0.009 && Math.abs(offerStake(offer) - Number(batch.stake)) < 0.011);
  return candidates.length === 1 ? candidates[0] : null;
}
async function eventSettlementState(config, batch) {
  const eventId = String(batch?.eventId || "");
  const response = await pageRequest(`${config.api}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=1`);
  const event = response.body?.event || response.body?.data?.event || response.body?.data || response.body || {};
  const directState = classifyEventSettlement(event);
  if (directState !== "missing") return { state: directState, finalScore: "" };

  // A BetBra remove o evento liquidado e responde HTTP 200 com corpo vazio.
  // Corpo vazio não é "aberto": confirmamos o fim na FotMob antes de creditar.
  const deviceId = await control().ensureDeviceId();
  const remote = await control().request(config, "lucro-certo/settlement", {
    product: config.product,
    deviceId,
    eventId,
    home: String(batch?.home || ""),
    away: String(batch?.away || ""),
    start: String(batch?.start || ""),
  });
  const state = ["finished", "void", "open"].includes(String(remote?.state))
    ? String(remote.state)
    : "open";
  return { state, finalScore: String(remote?.finalScore || "") };
}

function classifyEventSettlement(event) {
  if (!event || typeof event !== "object" || !Object.keys(event).length) return "missing";
  const state = String(
    event.status || event["match-status"] || event["event-status"] || event.state || "",
  ).toLowerCase();
  if (/cancel|abandon|postpon|void|anulad|adiad/.test(state)) return "void";
  if (/finished|full.?time|closed|settled|ended|encerr|termin|finaliz/.test(state)) return "finished";
  return "open";
}
async function readBalance(force = false) {
  const now = Date.now();
  if (!force && lastHeaderBalance.value >= 0 && now - lastHeaderBalance.at < HEADER_BALANCE_THROTTLE_MS) {
    return lastHeaderBalance.value;
  }
  for (const tab of await betbraTabs()) {
    const result = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => {
        const parse = (raw) => {
          const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
          const formats = [
            [/R\$\s*([\d.]+),(\d{2})(?=$|[^\d.,])/i, /\./g],
            [/(?:^|\s)([\d.]+),(\d{2})\s*R\$/i, /\./g],
            [/R\$\s*([\d,]+)\.(\d{2})(?=$|[^\d.,])/i, /,/g],
            [/(?:^|\s)([\d,]+)\.(\d{2})\s*R\$/i, /,/g]
          ];
          for (const [pattern, thousands] of formats) {
            const match = text.match(pattern);
            if (!match) continue;
            const value = Number(match[1].replace(thousands, "") + "." + match[2]);
            if (Number.isFinite(value)) return value;
          }
          return null;
        };
        const moneyPattern = /(?:R\$\s*[\d.,]+|[\d.,]+\s*R\$)/i;
        const candidates = [];
        const parseFromRoot = (root) => {
          if (!root) return;
          for (const element of root.querySelectorAll("*")) {
            if (element.closest?.("#lucro-certo-betbra-root-host")) continue;
            const ownText = String(element.textContent || "");
            const childText = Array.from(element.children || [])
              .map((child) => String(child.textContent || ""))
              .join(" ");
            const siblingText = [
              element.previousElementSibling?.textContent || "",
              ownText,
              element.nextElementSibling?.textContent || ""
            ].join(" ");
            const texts = [childText, siblingText, ownText]
              .map((value) => value.replace(/\s+/g, " ").trim())
              .filter((value, index, all) => value && all.indexOf(value) === index);
            let balance = null;
            for (const candidateText of texts) {
              if (candidateText.length > 80 || !moneyPattern.test(candidateText)) continue;
              const parsed = parse(candidateText);
              if (!Number.isFinite(parsed)) continue;
              balance = parsed;
              break;
            }
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            if (
              !Number.isFinite(balance) || rect.width <= 0 || rect.height <= 0 ||
              rect.top < 0 || rect.top > 140 ||
              style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0
            ) continue;
            candidates.push({ balance, top: rect.top, right: innerWidth - rect.right });
          }
        };
        document.querySelectorAll(
          "header, nav, [class*='header' i], [class*='Header'], [class*='balance' i], [class*='wallet' i], [class*='saldo' i], [class*='toolbar' i], [class*='topbar' i], [class*='TopBar']"
        ).forEach(parseFromRoot);
        if (!candidates.length) {
          const seen = new Set();
          for (let x = 12; x < innerWidth; x += 56) {
            for (const node of document.elementsFromPoint(x, 22)) {
              if (seen.has(node) || node.id === "lucro-certo-betbra-root-host") continue;
              seen.add(node);
              parseFromRoot(node);
            }
          }
        }
        candidates.sort((a, b) => a.top - b.top || a.right - b.right);
        return candidates[0]?.balance ?? null;
      }
    });
    const value = Number(result[0]?.result);
    if (Number.isFinite(value) && value >= 0) {
      const rounded = roundMoney(value);
      lastHeaderBalance = { at: Date.now(), value: rounded };
      return rounded;
    }
  }
  return lastHeaderBalance.value >= 0 ? lastHeaderBalance.value : -1;
}

function parseDisplayedBrl(raw) {
  const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  const formats = [
    [/R\$\s*([\d.]+),(\d{2})(?=$|[^\d.,])/i, /\./g],
    [/(?:^|\s)([\d.]+),(\d{2})\s*R\$/i, /\./g],
    [/R\$\s*([\d,]+)\.(\d{2})(?=$|[^\d.,])/i, /,/g],
    [/(?:^|\s)([\d,]+)\.(\d{2})\s*R\$/i, /,/g]
  ];
  for (const [pattern, thousands] of formats) {
    const match = text.match(pattern);
    if (!match) continue;
    const value = Number(match[1].replace(thousands, "") + "." + match[2]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

function offerItems(body) { if (Array.isArray(body)) return body; for (const value of [body?.offers, body?.items, body?.results, body?.data, body?.data?.offers, body?.data?.items]) if (Array.isArray(value)) return value; return []; }
function firstOffer(body) { return offerItems(body)[0] || body?.offer || body?.data?.offer || {}; }
function textId(value) { return value == null ? "" : String(value).trim(); }
function offerId(o) { return textId(o?.id || o?.["offer-id"] || o?.offerId); }
function betId(o) { return textId(o?.["bet-id"] || o?.betId || o?.["order-id"] || offerId(o)); }
function eventIdOf(o) { return textId(o?.["event-id"] || o?.eventId || o?.event_id); }
function marketIdOf(o) { return textId(o?.["market-id"] || o?.marketId || o?.market_id); }
function runnerIdOf(o) { return textId(o?.["runner-id"] || o?.runnerId || o?.runner_id); }
function offerMatchedSize(o) { for (const key of ["stake-matched", "stakeMatched", "size-matched", "sizeMatched", "matched-size", "matchedSize", "matched-stake", "matchedStake"]) { const value = Number(o?.[key]); if (Number.isFinite(value) && value > 0) return value; } return 0; }
function offerRemaining(o) { for (const key of ["size-remaining", "sizeRemaining", "remaining-stake", "remainingStake", "remaining"]) { if (Object.prototype.hasOwnProperty.call(o || {}, key)) { const value = Number(o[key]); if (Number.isFinite(value)) return value; } } return Number.NaN; }
function offerOdds(o) { for (const key of ["decimal-odds", "odds", "price"]) { const value = Number(o?.[key]); if (value > 1.01) return value; } return NaN; }
function offerStake(o) { for (const key of ["stake", "size", "original-stake", "originalStake"]) { const value = Number(o?.[key]); if (value > 0) return value; } return 0; }
function classifyOffer(o) { const status = String(o?.status || o?.state || "").toLowerCase(), remaining = offerRemaining(o), matched = offerMatchedSize(o);
  if (/cancel|void|fail|laps|withdraw|expir/.test(status)) return "cancelled";
  if (Number.isFinite(remaining) && remaining >= 0.01) return matched >= 0.01 ? "partial" : "open";
  if (matched >= 0.01 && (!Number.isFinite(remaining) || remaining < 0.01)) return "matched";
  if (/matched|filled|executed|settled|complete/.test(status)) return "matched"; return "unknown"; }
function normalizePending(value) { return !value || typeof value !== "object" || Array.isArray(value) ? {} : Object.fromEntries(Object.entries(value).filter(([id, batch]) => id && batch && typeof batch === "object")); }
function stakeFromLiability(liabilityBudget, odds) {
  const price = Number(odds);
  const budget = Number(liabilityBudget);
  if (!(price > 1.01) || !(budget >= MIN_STAKE)) {
    return { ok: false, reason: "Stake abaixo do mínimo da BetBra" };
  }
  const stake = Math.floor((budget / (price - 1)) * 100) / 100;
  if (!(stake >= MIN_STAKE)) return { ok: false, reason: "Stake abaixo do mínimo da BetBra" };
  return { ok: true, stake };
}
function priceAmount(price) {
  for (const key of ["available-amount", "availableAmount", "available_amount", "size", "available"]) {
    const value = Number(price?.[key]);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return 0;
}
function bestLayPrice(prices) {
  const lays = (Array.isArray(prices) ? prices : []).filter((price) => /lay/i.test(String(price?.side || "")));
  if (!lays.length) return null;
  return lays.reduce((best, price) => Number(price?.odds ?? price?.["decimal-odds"]) < Number(best?.odds ?? best?.["decimal-odds"]) ? price : best);
}
function extractEventPayload(body) {
  return body?.event || body?.data?.event || body?.data || body || {};
}
async function readFreshLayQuote(config, opportunity) {
  const marketId = textId(opportunity?.marketId);
  const runnerId = textId(opportunity?.runnerId);
  const eventId = textId(opportunity?.eventId);
  if (!eventId || !marketId || !runnerId) {
    return { ok: false, reason: "Identidade do mercado ausente para reler a L1" };
  }
  const response = await pageRequest(
    `${config.api}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=1&market-ids=${encodeURIComponent(marketId)}`
  );
  const event = extractEventPayload(response.body);
  const markets = Array.isArray(event.markets) ? event.markets : [];
  const market = markets.find((item) => textId(item?.id || item?.["market-id"]) === marketId);
  const runners = Array.isArray(market?.runners) ? market.runners : [];
  const runner = runners.find((item) => textId(item?.id || item?.["runner-id"]) === runnerId);
  if (!runner) return { ok: false, reason: "Seleção ausente no book fresco" };
  const lay = bestLayPrice(runner.prices);
  const odds = Number(lay?.odds ?? lay?.["decimal-odds"] ?? lay?.price);
  const liquidity = priceAmount(lay);
  if (!(odds > 1.01)) return { ok: false, reason: "Odd Lay fresca indisponível no book" };
  return { ok: true, odds, liquidity };
}
function marketExposureBudget(pending, eventId, marketId, executableBalance) {
  const existing = Object.values(normalizePending(pending)).filter((batch) =>
    String(batch?.eventId || "") === String(eventId || "") &&
    String(batch?.marketId || "") === String(marketId || "") &&
    batch?.state !== "failed"
  ).reduce((largest, batch) => Math.max(
    largest,
    Number(batch?.eventBudget || batch?.liability || 0)
  ), 0);
  return existing > 0
    ? { budget: roundMoney(existing), reuses: true }
    : { budget: roundMoney(executableBalance), reuses: false };
}
function apiError(body, status) { return String(body?.message || body?.error || body?.detail || `BetBra HTTP ${status}`); }
function errorMessage(error) { return String(error?.message || error || "Erro desconhecido"); }
function roundMoney(value) { return Math.round((Number(value) + Number.EPSILON) * 100) / 100; }
function money(value) { return roundMoney(value).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function randomId() { try { return crypto.randomUUID(); } catch { return Math.random().toString(36).slice(2); } }
function opportunityContextKey(opportunity) {
  return `${textId(opportunity?.eventId || "")}#${textId(opportunity?.marketId || "")}#${textId(opportunity?.runnerId || "")}`;
}
function scorePair(label) {
  const match = String(label || "").replace(/\s+/g, "").match(/^(\d+)[-–:](\d+)$/);
  if (!match) return null;
  return { home: Number(match[1]), away: Number(match[2]) };
}
function formatScore(score) {
  return `${Number(score?.home)}-${Number(score?.away)}`;
}
function scoresEqual(left, right) {
  return Number(left?.home) === Number(right?.home) && Number(left?.away) === Number(right?.away);
}
function scoresSwapped(left, right) {
  return Number(left?.home) === Number(right?.away) &&
    Number(left?.away) === Number(right?.home) &&
    Number(left?.home) !== Number(left?.away);
}
function targetImpossible(current, target) {
  return !(current.home === target.home && current.away === target.away) &&
    (current.home > target.home || current.away > target.away);
}
function normalizeTeam(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\b(fc|cf|sc|ac|afc|fk|sk|bk|if|ff|club|de|da|do|the)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
function sameTeam(left, right) {
  const a = normalizeTeam(left);
  const b = normalizeTeam(right);
  return Boolean(a && b && a === b);
}
function readDirectScore(canonical, source) {
  const home = Number(source?.home?.score);
  const away = Number(source?.away?.score);
  if (!Number.isInteger(home) || !Number.isInteger(away) || home < 0 || away < 0) {
    return { ok: false, reason: "missing" };
  }
  if (!source?.home?.name || !source?.away?.name) return { ok: false, reason: "missing" };
  const direct = sameTeam(canonical.home, source.home.name) && sameTeam(canonical.away, source.away.name);
  if (direct) return { ok: true, score: { home, away } };
  const inverted = sameTeam(canonical.home, source.away.name) && sameTeam(canonical.away, source.home.name);
  return { ok: false, reason: inverted ? "inverted" : "mismatch" };
}
function evaluateConfirmation(confirmation, opportunity) {
  const target = scorePair(opportunity?.targetScore || confirmation?.targetScore);
  const live = scorePair(confirmation?.liveScore);
  if (!target) return { ok: false, reason: "Placar-alvo inválido na confirmação" };
  if (!live) return { ok: false, reason: "Placar ao vivo inválido na confirmação" };
  if (!targetImpossible(live, target)) {
    return { ok: false, reason: `Placar ${formatScore(live)} ainda permite Lay ${formatScore(target)}` };
  }
  const sources = Array.isArray(confirmation?.sources) ? confirmation.sources.map(String) : [];
  if (!sources.some((item) => /betbra/i.test(item)) || !sources.some((item) => /fotmob/i.test(item))) {
    return { ok: false, reason: "Confirmação sem as duas APIs (BetBra e FotMob)" };
  }
  const betbra = scorePair(confirmation.betbraScore);
  const fotmob = scorePair(confirmation.fotmobScore);
  if (!betbra || !fotmob) {
    return { ok: false, reason: "Confirmação sem placar separado de BetBra e FotMob" };
  }
  if (scoresSwapped(betbra, fotmob)) {
    return {
      ok: false,
      reason: `Lado casa/visitante invertido entre APIs (${formatScore(betbra)} × ${formatScore(fotmob)})`
    };
  }
  if (!scoresEqual(betbra, fotmob) || !scoresEqual(betbra, live) || !scoresEqual(fotmob, live)) {
    return {
      ok: false,
      reason: `Placares divergentes: BetBra ${formatScore(betbra)} · FotMob ${formatScore(fotmob)} · live ${formatScore(live)}`
    };
  }
  return { ok: true, live, betbra, fotmob, target };
}
function normalizeExecutionLocks(raw, now = Date.now()) {
  const threshold = now - EXECUTED_MAX_AGE_MS;
  const executed = {};
  const byKey = new Set();
  const byContext = new Set();
  let changed = false;
  const entries = (raw && typeof raw === "object" && !Array.isArray(raw)) ? raw : {};
  for (const [key, rawValue] of Object.entries(entries)) {
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value < threshold) {
      changed = true;
      continue;
    }
    executed[String(key)] = value;
    if (String(key).startsWith(EXECUTION_CONTEXT_PREFIX)) {
      byContext.add(String(key).slice(EXECUTION_CONTEXT_PREFIX.length));
    } else {
      byKey.add(String(key));
    }
  }
  return { executed, byKey, byContext, changed };
}

self.installLucroCertoWorker = installLucroCertoWorker;
self.__LCB_TEST__ = Object.freeze({
  operationFromBatch, entryFromBatch, classifyOffer, classifyEventSettlement, findBatchOffer,
  offerMatchedSize, offerRemaining, marketExposureBudget, parseDisplayedBrl, roundMoney,
  opportunityContextKey, normalizeExecutionLocks, shouldPersistEntry, shouldExposeEntry,
  scorePair, formatScore, scoresEqual, scoresSwapped, targetImpossible, readDirectScore,
  evaluateConfirmation, stakeFromLiability, bestLayPrice, priceAmount
});
