const MIN_STAKE = 1; // USD
const BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const ENTRY_CUTOFF_LEAD_MS = 2 * 60 * 1_000;
const PENDING_ENTRY_DEADLINE_LEAD_MS = 1 * 60 * 1_000;
const CATALOG_HORIZON_MS = 48 * 60 * 60 * 1_000;
const ENTRY_DISCOVERY_PRICE_DEPTH = 1;
const ENTRY_EXECUTION_PRICE_DEPTH = 1;
const ENTRY_CONFIRMATION_PRICE_DEPTH = 1;
const PROTECTION_PRICE_DEPTH = 1;
const MAX_BOOK_PRICE_DEPTH = 1;
const CATALOG_REFRESH_INTERVAL_MS = 30_000;
const INPLAY_REFRESH_INTERVAL_MS = 12_000;
const ACCOUNT_REFRESH_INTERVAL_MS = 30_000;
const BALANCE_REFRESH_INTERVAL_MS = 1_500;
const HEADER_BALANCE_MIN_INTERVAL_MS = 6_000;
const QUOTE_REUSE_MAX_AGE_MS = 500;
const SNAPSHOT_REUSE_MAX_AGE_MS = 2_000;
const FAST_RECONCILE_INITIAL_DELAY_MS = 200;
const FAST_RECONCILE_INTERVAL_MS = 500;
const INITIAL_AUXILIARY_SLOTS = 3;
const HOT_SCAN_MIN_INTERVAL_MS = 100;
const HOT_SCAN_MAX_INTERVAL_MS = 250;
const HOT_QUEUE_MAX_EVENTS = 18;
const HOT_BOOK_CONCURRENCY = 6;
const RATE_LIMIT_BOOK_CONCURRENCY = 2;
const RATE_LIMIT_MIN_DELAY_MS = 2_000;
const GET_JSON_ATTEMPTS = 2;
const GET_JSON_429_ATTEMPTS = 3;
const GET_JSON_RETRY_MS = 250;
const GET_JSON_429_BACKOFF_MS = 1_000;
const GET_JSON_429_MAX_WAIT_MS = 30_000;
const INITIAL_BOOK_BATCH_SIZE = 6;
const INITIAL_SCAN_INTERVAL_MS = 1_000;
const SLOW_BOOK_BATCH_SIZE = 6;
const MEDIUM_LIQUIDITY_SCAN_INTERVAL_MS = 2_000;
const SLOW_LIQUIDITY_SCAN_INTERVAL_MS = 12_000;
const NEAR_SUREBET_GAP_PCT = 1;
const BASE_SCAN_INTERVAL_MS = 5_000;
const OFFER_EDIT_MIN_INTERVAL_MS = 750;
const UNMATCHED_CANCEL_MIN_AGE_MS = 2_000;
const REQUEST_TIMEOUT_MS = 12_000;
const REPORT_TIMEOUT_MS = 5_000;
const DEFAULT_COMMISSION_PCT = 2;
const SHARED_ORDER_LOCK_NAME = "tips3x3-matchbook-new-entry";
const SHARED_ORDER_LOCK_TTL_MS = 30_000;
const EXCHANGE_MUTATION_PRIORITY = Object.freeze({ entry: 0, protection: 100 });
const BATCH_CENT_SEQUENCE_RETENTION_MS = 7 * 24 * 60 * 60 * 1_000;
const BATCH_CENT_SEQUENCE_LIMIT = 1_000;
const BATCH_STAKE_SIGNATURE_LIMIT = 1_000;
const BATCH_CENT_SIGNATURE_SEARCH_LIMIT = 1_000;
const BATCH_REJECTED_OFFER_ID_LIMIT = 50;
const BATCH_ABORTED_RESERVATION_LIMIT = 50;

const FIXED_OPERATIONAL_SETTINGS = Object.freeze({
  preliveBankPct: 100,
  commission: DEFAULT_COMMISSION_PCT,
  minRoi: 0
});

const DEFAULTS = Object.freeze({
  enabled: false,
  prelive: true,
  soundAlerts: true,
  ...FIXED_OPERATIONAL_SETTINGS
});

let running = false;
let correctionRunning = false;
let lastBalanceVia = "";
let continuousTimer = null;
let correctionTimer = null;
let balanceRefreshPromise = null;
let lastBalancePublishAt = 0;
let reportFlushPromise = null;
let reconciliationEffectFlushPromise = null;
let reportOutboxQueue = Promise.resolve();
let currentCommissionPct = DEFAULT_COMMISSION_PCT;
let catalogCache = { events: [], pages: 0, refreshedAt: 0 };
let inplayCache = { map: new Map(), refreshedAt: 0 };
let accountCache = { value: null, refreshedAt: 0 };
let balanceCache = { value: -1, refreshedAt: 0 };
const liquidityQueueState = new Map();
const liquidityQueueSchedules = new WeakMap();
let nextContinuousDelayMs = BASE_SCAN_INTERVAL_MS;
const keepalivePorts = new Set();
let preferredJsonChannel = "";
let settingsCache = { raw: { ...DEFAULTS }, at: 0 };
const forceLiquidityRereadKeys = new Set();
const entryMutationBatchIds = new Set();
let batchStorageQueue = Promise.resolve();
let entryStorageQueue = Promise.resolve();
let statusStorageQueue = Promise.resolve();
let reconciliationQueue = Promise.resolve();
let exchangeMutationRunning = false;
let exchangeMutationSequence = 0;
const exchangeMutationWaiters = [];
let pendingBatchHint = false;
let correctionBootstrapped = false;
let correctionWakeRequested = false;
let executionFrameCache = null;
let ticklayRateLimitActive = false;
let ticklayRateLimitUntil = 0;

function installSurebetWorker(config) {
  const alarmName = `surebet-${config.venue}-fallback`;

  const createAlarm = () => {
    try {
      chrome.alarms.create(alarmName, { periodInMinutes: 0.5 });
    } catch {
      // O keepalive da aba continua sendo o fluxo principal.
    }
  };

  chrome.runtime.onInstalled.addListener(async (details) => {
    createAlarm();
    await chrome.storage.sync.set(
      details.reason === "install" ? DEFAULTS : FIXED_OPERATIONAL_SETTINGS
    );
    await chrome.storage.sync.remove(["live", "liveBankPct", "testMode", "testMaxNegativeRoi"]);
    const local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    const valid = Object.fromEntries(
      Object.entries(local.surebetBatches || {}).filter(([, batch]) => validBatch(batch))
    );
    // Remove os guards legados da v2.0.4. A prevenção atual usa um GET fresco
    // das ofertas exatas imediatamente antes de cada novo POST.
    await chrome.storage.local.set({ surebetBatches: valid, surebetBookGuards: {} });
    await chrome.storage.local.remove(["executed", "lastError", "status"]);
  });

  chrome.runtime.onStartup.addListener(createAlarm);

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) {
      void runFallbackAlarmCycle(config).catch(() => undefined);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === "SMB_GET_STATE") {
      void Promise.all([
        chrome.storage.sync.get(DEFAULTS),
        chrome.storage.local.get({
          surebetStatus: {},
          surebetEntries: [],
          surebetEntryTotal: 0,
          surebetOpportunities: [],
          surebetBatches: {},
          surebetBookGuards: {}
        })
      ]).then(([settings, local]) => reply({
        ok: true,
        settings,
        status: {
          ...(local.surebetStatus || {}),
          pending: countPendingOriginalBatches(local.surebetBatches)
        },
        entries: local.surebetEntries || [],
        entryTotal: normalizedEntryTotal(local.surebetEntries, local.surebetEntryTotal),
        opportunities: local.surebetOpportunities || [],
        pending: countPendingOriginalBatches(local.surebetBatches)
      }));
      return true;
    }
    if (message?.type === "SMB_SET_SETTINGS") {
      void (async () => {
        const patch = message.patch || {};
        rememberSettingsPatch(patch);
        await chrome.storage.sync.set(patch);
        if (message.scanAfter || message.startScan) {
          const result = await scanAfterCurrent(
            config,
            message.scanAfter ? "botão salvar" : "ativação"
          );
          reply({ ok: true, result });
          return;
        }
        if (patch.enabled === false) {
          await setStatus({
            message: "Execução automática desligada",
            lastError: "",
            lastRejection: ""
          });
        }
        reply({ ok: true });
      })();
      return true;
    }
    if (
      message?.type === "SMB_SCAN_NOW" ||
      message?.type === "SUREBET_SCAN_NOW" ||
      message?.type === "SCAN_NOW"
    ) {
      scan(config, "manual")
        .then((result) => reply({ ok: true, result }))
        .catch((error) => reply({ ok: false, error: errorMessage(error) }));
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "surebet-ticklay-keepalive") return;
    keepalivePorts.add(port);
    const tick = () => {
      void (async () => {
        const settings = await readSettings();
        if (!running && settings.enabled) scheduleContinuous(config, 0);
        if (settings.enabled) void publishFreshHeaderBalance(config);
        if (!correctionBootstrapped) {
          correctionBootstrapped = true;
          const local = await chrome.storage.local.get({ surebetBatches: {} });
          pendingBatchHint = Object.keys(local.surebetBatches || {}).length > 0;
          if (pendingBatchHint) scheduleCorrection(config, 0);
        }
        void flushReportOutbox(config);
        await drainReconciliationEffectsAndInvalidate(config);
      })();
    };
    port.onMessage.addListener(tick);
    port.onDisconnect.addListener(() => {
      keepalivePorts.delete(port);
      if (!keepalivePorts.size && continuousTimer) {
        clearTimeout(continuousTimer);
        continuousTimer = null;
      }
      if (!keepalivePorts.size && correctionTimer) {
        clearTimeout(correctionTimer);
        correctionTimer = null;
      }
      if (!keepalivePorts.size) correctionBootstrapped = false;
      void chrome.runtime.lastError;
    });
    tick();
  });

  // Mesmo padrão da extensão funcional: enquanto a porta da página mantém o
  // worker acordado, o próprio background garante que não exista intervalo
  // ocioso entre dois ciclos completos.
  setInterval(() => {
    if (keepalivePorts.size && !running && !continuousTimer) {
      scheduleContinuous(config, 0);
    }
    if (keepalivePorts.size && pendingBatchHint && !correctionRunning && !correctionTimer) {
      scheduleCorrection(config, 0);
    }
  }, 1_000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "sync") {
      const patch = {};
      for (const [key, change] of Object.entries(changes)) patch[key] = change.newValue;
      rememberSettingsPatch(patch);
      return;
    }
    if (area === "local" && changes.surebetBatches) {
      const pendingIds = Object.keys(changes.surebetBatches.newValue || {});
      pendingBatchHint = pendingIds.length > 0;
      const hasReconciliationCandidate = pendingIds.some((batchId) => !entryMutationBatchIds.has(batchId));
      if (hasReconciliationCandidate && keepalivePorts.size) {
        scheduleCorrection(config, FAST_RECONCILE_INITIAL_DELAY_MS);
      }
    }
  });

  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab?.id || !/ticklay\.com/i.test(tab.url || "")) {
      await chrome.tabs.create({ url: config.web });
      return;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "SMB_SHOW_PANEL" });
    } catch {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id, allFrames: true },
          files: ["content/session-ack.js"]
        });
      } catch {
        // O painel principal ainda deve abrir se algum frame de terceiros negar injeção.
      }
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content/inject.css"] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/panel.js"] });
    }
  });
}

function rememberSettingsPatch(patch) {
  settingsCache = {
    raw: { ...DEFAULTS, ...settingsCache.raw, ...patch },
    at: Date.now()
  };
}

async function readSettings(force = false) {
  if (!force && settingsCache.at && Date.now() - settingsCache.at < 5_000) {
    return sanitizeSettings(settingsCache.raw);
  }
  const raw = await chrome.storage.sync.get(DEFAULTS);
  settingsCache = { raw: { ...DEFAULTS, ...raw }, at: Date.now() };
  return sanitizeSettings(settingsCache.raw);
}

function scheduleContinuous(config, delayMs = 250) {
  if (!keepalivePorts.size || running || continuousTimer) return;
  continuousTimer = setTimeout(async () => {
    continuousTimer = null;
    const settings = await readSettings();
    if (!settings.enabled || running || !keepalivePorts.size) return;
    await scan(config, "contínuo");
  }, Math.max(0, delayMs));
}

function scheduleCorrection(config, delayMs = FAST_RECONCILE_INTERVAL_MS) {
  if (!keepalivePorts.size || correctionRunning || correctionTimer || !pendingBatchHint) return;
  correctionTimer = setTimeout(async () => {
    correctionTimer = null;
    await runCorrectionEngine(config, "confirmação rápida");
  }, Math.max(0, delayMs));
}

async function runFallbackAlarmCycle(config, deps = {}) {
  const correct = deps.runCorrectionEngine || runCorrectionEngine;
  const flushEffects = deps.drainReconciliationEffectsAndInvalidate ||
    ((targetConfig) => drainReconciliationEffectsAndInvalidate(targetConfig, deps));
  const discover = deps.scan || scan;
  // Em um service worker recém-acordado, descoberta e saldo podem consumir
  // vários segundos. Resolve primeiro os lotes pendentes que estejam em T-1.
  await correct(config, "alarme prioritário");
  // A outbox não disputa storage/rede com a proteção urgente e não bloqueia o
  // retorno ao scan normal depois que a reconciliação terminou.
  void Promise.resolve(flushEffects(config)).catch(() => undefined);
  return discover(config, "alarme");
}

function withBatchStorageLock(task) {
  const next = batchStorageQueue.catch(() => undefined).then(task);
  batchStorageQueue = next.catch(() => undefined);
  return next;
}

function withEntryStorageLock(task) {
  const next = entryStorageQueue.catch(() => undefined).then(task);
  entryStorageQueue = next.catch(() => undefined);
  return next;
}

function withStatusStorageLock(task) {
  const next = statusStorageQueue.catch(() => undefined).then(task);
  statusStorageQueue = next.catch(() => undefined);
  return next;
}

function withReconciliationLock(task) {
  const next = reconciliationQueue.catch(() => undefined).then(task);
  reconciliationQueue = next.catch(() => undefined);
  return next;
}

function drainExchangeMutationQueue() {
  if (exchangeMutationRunning || !exchangeMutationWaiters.length) return;
  exchangeMutationWaiters.sort((left, right) =>
    right.priority - left.priority || left.sequence - right.sequence
  );
  const next = exchangeMutationWaiters.shift();
  exchangeMutationRunning = true;
  Promise.resolve()
    .then(next.task)
    .then(next.resolve, next.reject)
    .finally(() => {
      exchangeMutationRunning = false;
      queueMicrotask(drainExchangeMutationQueue);
    });
}

function withExchangeMutationLock(task, kind = "entry") {
  if (typeof task !== "function") return Promise.reject(new TypeError("Mutação inválida"));
  const priority = Number(EXCHANGE_MUTATION_PRIORITY[kind] ?? EXCHANGE_MUTATION_PRIORITY.entry);
  return new Promise((resolve, reject) => {
    exchangeMutationWaiters.push({
      task,
      priority,
      sequence: exchangeMutationSequence++,
      resolve,
      reject
    });
    queueMicrotask(drainExchangeMutationQueue);
  });
}

function batchRevision(batch) {
  return Math.max(0, Number(batch?.revision || 0));
}

function snapshotBatchRevisions(batches) {
  return Object.fromEntries(
    Object.entries(batches || {}).map(([batchId, batch]) => [batchId, batchRevision(batch)])
  );
}

function replaceBatchContents(target, source) {
  for (const key of Object.keys(target || {})) delete target[key];
  Object.assign(target, source || {});
  return target;
}

function mergePersistedBatchState(target, source) {
  const legs = target?.legs;
  replaceBatchContents(target, source);
  // Planos de PUT guardam referências para as pernas calculadas neste ciclo.
  // Preserva esse array ao atualizar somente a revisão/WAL retornados do storage.
  if (Array.isArray(legs)) target.legs = legs;
  return target;
}

async function mutateTradingState(mutator) {
  return withBatchStorageLock(async () => {
    const local = await chrome.storage.local.get({
      surebetBatches: {},
      surebetBookGuards: {},
      surebetReconciliationEffects: {},
      surebetBatchCentSequences: {},
      surebetEntries: []
    });
    const state = {
      batches: normalizeBatches(local.surebetBatches),
      bookGuards: normalizeBookGuards(local.surebetBookGuards),
      reconciliationEffects: local.surebetReconciliationEffects &&
        typeof local.surebetReconciliationEffects === "object"
        ? { ...local.surebetReconciliationEffects }
        : {},
      batchCentSequences: normalizeBatchCentSequences(local.surebetBatchCentSequences),
      entries: Array.isArray(local.surebetEntries) ? local.surebetEntries : []
    };
    const outcome = mutator(state) || {};
    if (outcome.changed) {
      await chrome.storage.local.set({
        surebetBatches: state.batches,
        surebetBookGuards: state.bookGuards,
        surebetReconciliationEffects: state.reconciliationEffects,
        surebetBatchCentSequences: state.batchCentSequences,
        ...(outcome.extra || {})
      });
    }
    pendingBatchHint = Object.keys(state.batches).length > 0;
    return outcome.value;
  });
}

function normalizeBatchCentSequences(raw, nowMs = Date.now()) {
  const rows = Object.entries(raw && typeof raw === "object" ? raw : {})
    .map(([key, value]) => {
      const record = value && typeof value === "object"
        ? { ...value }
        : { lastSequence: Number(value || 0) };
      const lastSequence = Math.max(0, Math.floor(Number(record.lastSequence || 0)));
      const updatedAt = Math.max(0, Number(record.updatedAt || 0));
      const eventStartAt = Math.max(0, Number(record.eventStartAt || 0));
      const keepUntil = Math.max(
        updatedAt + BATCH_CENT_SEQUENCE_RETENTION_MS,
        eventStartAt > 0 ? eventStartAt + 24 * 60 * 60 * 1_000 : 0
      );
      if (!key || !lastSequence || (keepUntil > 0 && keepUntil < Number(nowMs))) return null;
      const stakesByRunner = {};
      for (const [runnerId, values] of Object.entries(record.stakesByRunner || {})) {
        const cents = [...new Set((Array.isArray(values) ? values : [])
          .map((value) => Math.floor(Number(value)))
          .filter((value) => Number.isFinite(value) && value >= 0))]
          .slice(-BATCH_STAKE_SIGNATURE_LIMIT);
        if (runnerId && cents.length) stakesByRunner[runnerId] = cents;
      }
      const minimumStakeCentsByRunner = {};
      for (const [runnerId, value] of Object.entries(record.minimumStakeCentsByRunner || {})) {
        const cents = Math.floor(Number(value));
        if (runnerId && Number.isFinite(cents) && cents >= 0) {
          minimumStakeCentsByRunner[runnerId] = cents;
        }
      }
      // Preserva a menor stake como metadado legado para rollback compatível.
      // A escolha da nova assinatura usa as stakes exatas, nunca esse valor como teto.
      for (const [runnerId, values] of Object.entries(stakesByRunner)) {
        const derived = Math.min(...values);
        minimumStakeCentsByRunner[runnerId] = Math.min(
          minimumStakeCentsByRunner[runnerId] ?? derived,
          derived
        );
      }
      return [key, {
        ...record,
        lastSequence,
        updatedAt,
        eventStartAt,
        stakesByRunner,
        minimumStakeCentsByRunner
      }];
    })
    .filter(Boolean)
    .sort((left, right) => Number(right[1].updatedAt || 0) - Number(left[1].updatedAt || 0))
    .slice(0, BATCH_CENT_SEQUENCE_LIMIT);
  return Object.fromEntries(rows);
}

function batchSequenceRecords(state) {
  const entries = (Array.isArray(state?.entries) ? state.entries : []).filter((entry) =>
    String(entry?.state || "") !== "entry-not-sent"
  );
  return [...Object.values(state?.batches || {}), ...entries];
}

function batchSequenceFloor(state, batch) {
  const stateKey = batchStateKey(batch);
  const stored = state?.batchCentSequences?.[stateKey];
  let highest = Math.max(0, Math.floor(Number(stored?.lastSequence ?? stored ?? 0)));
  const ids = new Set();
  for (const record of batchSequenceRecords(state)) {
    if (batchStateKey(record) !== stateKey) continue;
    const id = textId(record?.id);
    if (id) ids.add(id);
    highest = Math.max(highest, Math.floor(Number(record?.batchSequence || 0)));
  }
  return Math.max(highest, ids.size);
}

function entryRequiresFinalBookReread(_sequence) {
  // Toda entrada, inclusive a primeira, confirma o mercado com uma nova
  // leitura na API pública imediatamente antes do POST.
  return true;
}

async function readNextBatchSequence(batch) {
  return mutateTradingState((state) => ({
    changed: false,
    value: batchSequenceFloor(state, batch) + 1
  }));
}

function usedStakeCentsByRunner(state, batch) {
  const stateKey = batchStateKey(batch);
  const used = new Map();
  const add = (runnerId, stake) => {
    const id = textId(runnerId);
    const cents = Math.round(Number(stake) * 100);
    if (!id || !Number.isFinite(cents) || cents < 0) return;
    if (!used.has(id)) used.set(id, new Set());
    used.get(id).add(cents);
  };
  const stored = state?.batchCentSequences?.[stateKey];
  for (const [runnerId, values] of Object.entries(stored?.stakesByRunner || {})) {
    for (const cents of Array.isArray(values) ? values : []) {
      if (!used.has(textId(runnerId))) used.set(textId(runnerId), new Set());
      used.get(textId(runnerId)).add(Math.floor(Number(cents)));
    }
  }
  const seen = new Set();
  for (const record of batchSequenceRecords(state)) {
    if (batchStateKey(record) !== stateKey) continue;
    const recordId = textId(record?.id);
    if (recordId && seen.has(recordId)) continue;
    if (recordId) seen.add(recordId);
    for (const leg of Array.isArray(record?.legs) ? record.legs : []) {
      add(leg?.runnerId, leg?.entryStake ?? leg?.stake);
    }
  }
  return used;
}

function batchCentSignaturePatterns(magnitudeCents) {
  const magnitude = Math.max(0, Math.floor(Number(magnitudeCents || 0)));
  if (!magnitude) return [[0, 0, 0]];
  return [
    [2 * magnitude, -magnitude, -magnitude],
    [-magnitude, 2 * magnitude, -magnitude],
    [-magnitude, -magnitude, 2 * magnitude],
    [-2 * magnitude, magnitude, magnitude],
    [magnitude, -2 * magnitude, magnitude],
    [magnitude, magnitude, -2 * magnitude]
  ];
}

function batchCentSignatureCandidates(batch, sequence, settings, magnitudeCents) {
  const batchSequence = Math.max(1, Math.floor(Number(sequence || 1)));
  const signatureCents = Math.max(
    0,
    Math.floor(Number(magnitudeCents === null || magnitudeCents === undefined
      ? (batchSequence === 1 ? 0 : 1)
      : magnitudeCents))
  );
  const sourceLegs = Array.isArray(batch?.legs) ? batch.legs : [];
  if (sourceLegs.length !== 3) return [];
  const candidates = [];
  for (const deltas of batchCentSignaturePatterns(signatureCents)) {
    const legs = sourceLegs.map((leg, index) => {
      const baseStakeCents = Math.round(Number(leg?.centSignatureBaseStake ?? leg?.stake) * 100);
      const signedStakeCents = baseStakeCents + deltas[index];
      return {
        ...leg,
        centSignatureBaseStake: baseStakeCents / 100,
        centSignatureCents: signatureCents,
        centSignatureDeltaCents: deltas[index],
        entryStake: signedStakeCents / 100,
        entryOdds: Number(leg?.entryOdds ?? leg?.odds),
        stake: signedStakeCents / 100
      };
    });
    if (legs.some((leg) => !(Number(leg.stake) >= MIN_STAKE))) continue;
    const exceedsL1 = legs.some((leg) => {
      const cap = Number(leg?.usableLiquidity ?? leg?.liquidity);
      return Number.isFinite(cap) && cap > 0 && Number(leg.stake) > floorMoney(cap) + 0.009;
    });
    if (exceedsL1) continue;
    const economics = fixedOrderEconomics(legs, settings?.commission ?? DEFAULT_COMMISSION_PCT);
    if (!economics || !roiMeetsEntryFloor(economics.roiRaw, settings)) continue;
    candidates.push({
      ok: true,
      batch: {
        ...batch,
        legs,
        batchSequence,
        stakeSignatureCents: signatureCents,
        totalStake: economics.totalStake,
        grossProfit: economics.grossProfit,
        netProfit: economics.netProfit,
        roiRaw: economics.roiRaw,
        roi: economics.roi
      }
    });
  }
  return candidates.sort((left, right) =>
    Number(right.batch.netProfit) - Number(left.batch.netProfit) ||
    Number(right.batch.grossProfit) - Number(left.batch.grossProfit)
  );
}

function applyBatchCentSignature(batch, sequence, settings, offsetCents = null) {
  const batchSequence = Math.max(1, Math.floor(Number(sequence || 1)));
  const signatureCents = Math.max(
    0,
    Math.floor(Number(offsetCents === null ? (batchSequence === 1 ? 0 : 1) : offsetCents))
  );
  const candidates = batchCentSignatureCandidates(
    batch,
    batchSequence,
    settings,
    signatureCents
  );
  if (candidates.length) return candidates[0];
  const sourceLegs = Array.isArray(batch?.legs) ? batch.legs : [];
  const minimumStakeCents = Math.round(MIN_STAKE * 100);
  const belowMinimum = sourceLegs.length !== 3 || sourceLegs.some((leg) =>
    Math.round(Number(leg?.centSignatureBaseStake ?? leg?.stake) * 100) - 2 * signatureCents < minimumStakeCents
  );
  return {
    ok: false,
    reason: belowMinimum
      ? "assinatura de centavos deixaria uma stake abaixo do mínimo do Ticklay"
      : "não existe redistribuição de centavos que preserve lote máximo, L1 e lucro líquido acima de zero"
  };
}

function findBatchCentSignature(batch, sequence, settings, usedByRunner = new Map(), minimumOffset = null) {
  if (!Array.isArray(batch?.legs) || batch.legs.length !== 3) {
    return { ok: false, reason: "lote sem três pernas para assinatura de centavos" };
  }
  const batchSequence = Math.max(1, Math.floor(Number(sequence || 1)));
  const start = Math.max(
    batchSequence === 1 ? 0 : 1,
    Number.isFinite(Number(minimumOffset)) ? Number(minimumOffset) : 0
  );
  const baseStakeCents = (batch?.legs || []).map((leg) => Math.round(Number(leg?.stake) * 100));
  if (baseStakeCents.some((cents) => !Number.isFinite(cents))) {
    return { ok: false, reason: "stake inválida para assinatura de centavos" };
  }
  const maxOffset = Math.floor(start) + BATCH_CENT_SIGNATURE_SEARCH_LIMIT - 1;
  let lastReason = "não existe assinatura de centavos segura para este lote";
  for (let offset = Math.floor(start); offset <= maxOffset; offset++) {
    const candidates = batchCentSignatureCandidates(batch, sequence, settings, offset);
    if (!candidates.length) {
      lastReason = applyBatchCentSignature(batch, sequence, settings, offset).reason;
      continue;
    }
    for (const signed of candidates) {
      const collision = signed.batch.legs.some((leg) =>
        usedByRunner.get(textId(leg.runnerId))?.has(Math.round(Number(leg.stake) * 100))
      );
      if (!collision) return signed;
    }
    lastReason = "assinatura de centavos repetiria uma stake anterior deste mercado";
  }
  return { ok: false, reason: lastReason };
}

function buildEntryPayload(batch) {
  if (self.SUREBET_TICKLAY_CONFIG) {
    return {
      "customer-ref": batch.id,
      offers: (batch.legs || []).map((leg) => ({
        eventId: batch.eventId,
        marketId: batch.marketId,
        runnerId: leg.runnerId,
        side: "back",
        odds: leg.odds,
        stake: leg.stake,
        keepInPlay: false
      }))
    };
  }
  return {
    "odds-type": "DECIMAL",
    "exchange-type": "back-lay",
    "customer-ref": batch.id,
    offers: (batch.legs || []).map((leg) => ({
      "runner-id": leg.runnerId,
      "event-id": batch.eventId,
      "market-id": batch.marketId,
      side: "back",
      odds: leg.odds,
      stake: leg.stake,
      "keep-in-play": false
    }))
  };
}

function entryPayloadProof(payload) {
  return {
    customerRef: textId(payload?.["customer-ref"]),
    offers: (payload?.offers || []).map((offer) => ({
      runnerId: offer.runnerId || offer["runner-id"],
      odds: offer.odds,
      stake: offer.stake
    }))
  };
}

function batchCentSequenceSnapshot(record) {
  if (!record || !(Number(record.lastSequence) > 0)) return null;
  const abortedReservationSnapshots = Object.fromEntries(
    Object.entries(record.abortedReservationSnapshots || {}).map(([batchId, snapshot]) => [
      batchId,
      batchCentSequenceSnapshot(snapshot)
    ])
  );
  return {
    ...record,
    stakesByRunner: Object.fromEntries(
      Object.entries(record.stakesByRunner || {}).map(([runnerId, values]) => [
        runnerId,
        Array.isArray(values) ? [...values] : []
      ])
    ),
    minimumStakeCentsByRunner: { ...(record.minimumStakeCentsByRunner || {}) },
    ...(Object.keys(abortedReservationSnapshots).length ? { abortedReservationSnapshots } : {})
  };
}

function rollbackBatchCentReservation(state, batch) {
  const reservation = batch?.mutation?.centReservation;
  const stateKey = textId(reservation?.stateKey || batchStateKey(batch));
  const current = state?.batchCentSequences?.[stateKey];
  if (!stateKey || !current) return false;
  const latest = textId(current.lastBatchId) === textId(batch?.id) &&
    Number(current.lastSequence) === Number(reservation?.sequence || batch?.batchSequence);
  if (!latest) {
    // Outra reserva foi criada depois desta. Registra o snapshot anterior para
    // que, se as reservas mais novas também abortarem, o unwind possa pular a
    // reserva já removida sem restaurar um lote fantasma.
    const aborted = {
      ...(current.abortedReservationSnapshots || {}),
      [textId(batch?.id)]: batchCentSequenceSnapshot(reservation?.previousRecord)
    };
    current.abortedReservationSnapshots = Object.fromEntries(
      Object.entries(aborted).slice(-BATCH_ABORTED_RESERVATION_LIMIT)
    );
    return true;
  }

  let previous = batchCentSequenceSnapshot(reservation?.previousRecord);
  let aborted = {
    ...(previous?.abortedReservationSnapshots || {}),
    ...(current.abortedReservationSnapshots || {})
  };
  const visited = new Set();
  while (previous) {
    const previousBatchId = textId(previous.lastBatchId);
    if (!previousBatchId || visited.has(previousBatchId) ||
        !Object.prototype.hasOwnProperty.call(aborted, previousBatchId)) break;
    visited.add(previousBatchId);
    const replacement = aborted[previousBatchId];
    delete aborted[previousBatchId];
    previous = batchCentSequenceSnapshot(replacement);
    aborted = {
      ...(previous?.abortedReservationSnapshots || {}),
      ...aborted
    };
  }
  if (previous) {
    const retainedAborted = Object.fromEntries(
      Object.entries(aborted).slice(-BATCH_ABORTED_RESERVATION_LIMIT)
    );
    if (Object.keys(retainedAborted).length) previous.abortedReservationSnapshots = retainedAborted;
    else delete previous.abortedReservationSnapshots;
    state.batchCentSequences[stateKey] = previous;
  } else {
    delete state.batchCentSequences[stateKey];
  }
  return true;
}

async function reserveBatch(batch, settings = FIXED_OPERATIONAL_SETTINGS) {
  return mutateTradingState((state) => {
    if (!batch?.id || state.batches[batch.id]) {
      return { changed: false, value: { ok: false, reason: "identificador de lote duplicado" } };
    }
    const stateKey = batchStateKey(batch);
    const currentRecord = state.batchCentSequences[stateKey] || {};
    const sequence = batchSequenceFloor(state, batch) + 1;
    const hasEntrySequenceMetadata = batch?.entrySequence !== undefined;
    if (hasEntrySequenceMetadata) {
      const plannedSequence = Number(batch?.entrySequence);
      if (!Number.isInteger(plannedSequence) || plannedSequence < 1 || plannedSequence !== sequence) {
        return {
          changed: false,
          value: { ok: false, reason: "sequência da entrada mudou antes da reserva; é necessário recalcular o lote" }
        };
      }
    }
    const usedByRunner = usedStakeCentsByRunner(state, batch);
    const signatureHistoryFull = (batch.legs || []).some((leg) =>
      (usedByRunner.get(textId(leg?.runnerId))?.size || 0) >= BATCH_STAKE_SIGNATURE_LIMIT
    );
    if (signatureHistoryFull) {
      return {
        changed: false,
        value: { ok: false, reason: "histórico de assinaturas deste mercado atingiu o limite seguro" }
      };
    }
    const batchForSequence = hasEntrySequenceMetadata
      ? { ...batch, entrySequence: sequence }
      : batch;
    const signed = findBatchCentSignature(
      batchForSequence,
      sequence,
      settings,
      usedByRunner
    );
    if (!signed.ok) {
      return { changed: false, value: { ok: false, reason: signed.reason } };
    }
    const payload = buildEntryPayload(signed.batch);
    const stored = {
      ...signed.batch,
      mutation: {
        ...signed.batch.mutation,
        payloadProof: entryPayloadProof(payload),
        centReservation: {
          stateKey,
          sequence,
          previousRecord: batchCentSequenceSnapshot(currentRecord)
        }
      },
      revision: 1
    };
    state.batches[stored.id] = stored;
    const stakesByRunner = { ...(currentRecord.stakesByRunner || {}) };
    const minimumStakeCentsByRunner = { ...(currentRecord.minimumStakeCentsByRunner || {}) };
    for (const leg of stored.legs) {
      const runnerId = textId(leg.runnerId);
      const cents = Math.round(Number(leg.stake) * 100);
      stakesByRunner[runnerId] = [...new Set([
        ...(Array.isArray(stakesByRunner[runnerId]) ? stakesByRunner[runnerId] : []),
        cents
      ])].slice(-BATCH_STAKE_SIGNATURE_LIMIT);
      minimumStakeCentsByRunner[runnerId] = Math.min(
        minimumStakeCentsByRunner[runnerId] ?? cents,
        cents
      );
    }
    state.batchCentSequences[stateKey] = {
      lastSequence: sequence,
      lastOffsetCents: stored.stakeSignatureCents,
      updatedAt: Date.now(),
      eventStartAt: Number(stored.eventStartAt || 0),
      lastBatchId: stored.id,
      stakesByRunner,
      minimumStakeCentsByRunner
    };
    return { changed: true, value: { ok: true, batch: stored } };
  });
}

async function patchPersistedBatch(batchId, updater, expectedRevision = null, extra = null) {
  return mutateTradingState((state) => {
    const current = state.batches[batchId];
    if (!current) return { changed: false, value: { ok: false, reason: "lote ausente" } };
    if (expectedRevision !== null && batchRevision(current) !== Number(expectedRevision)) {
      return { changed: false, value: { ok: false, reason: "revisão do lote mudou", batch: current } };
    }
    const updated = updater({ ...current });
    if (!updated) {
      delete state.batches[batchId];
      return { changed: true, extra: extra || undefined, value: { ok: true, removed: true } };
    }
    const stored = { ...updated, revision: batchRevision(current) + 1 };
    state.batches[batchId] = stored;
    return { changed: true, extra: extra || undefined, value: { ok: true, batch: stored } };
  });
}

async function removePersistedBatch(batchId, expectedRevision = null) {
  return mutateTradingState((state) => {
    const current = state.batches[batchId];
    if (!current) return { changed: false, value: { ok: false, reason: "lote ausente" } };
    if (expectedRevision !== null && batchRevision(current) !== Number(expectedRevision)) {
      return { changed: false, value: { ok: false, reason: "revisão do lote mudou", batch: current } };
    }
    rollbackBatchCentReservation(state, current);
    delete state.batches[batchId];
    return { changed: true, value: { ok: true, removed: true } };
  });
}

function sameJson(left, right) {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function reconciliationEffectId(effect) {
  return textId(effect?.effectId) || `final:${textId(effect?.batchId)}`;
}

async function mergeReconciliationResult(originalRevisions, originalGuards, result) {
  return mutateTradingState((state) => {
    let changed = false;
    const committed = [];
    for (const [batchId, originalRevision] of Object.entries(originalRevisions || {})) {
      const current = state.batches[batchId];
      if (!current || batchRevision(current) !== Number(originalRevision)) continue;
      const next = result.batches[batchId];
      if (next) {
        state.batches[batchId] = { ...next, revision: batchRevision(current) + 1 };
      } else {
        // Uma reserva recuperada ainda em `prepared` nunca alcançou o POST.
        // Devolve sua sequência/assinatura somente se ela ainda for a reserva
        // mais recente; uma reserva posterior impede rollback inseguro.
        if (current?.mutation?.phase === "prepared") {
          rollbackBatchCentReservation(state, current);
        }
        delete state.batches[batchId];
      }
      committed.push(batchId);
      changed = true;
    }
    const committedSet = new Set(committed);
    for (const effect of result.effects || []) {
      if (!effect?.final || !committedSet.has(effect.batchId)) continue;
      const effectId = reconciliationEffectId(effect);
      state.reconciliationEffects[effectId] = {
        ...effect,
        effectId,
        createdAt: Number(effect.createdAt || Date.now())
      };
      changed = true;
    }
    const guardKeys = new Set([
      ...Object.keys(originalGuards || {}),
      ...Object.keys(result.bookGuards || {})
    ]);
    for (const key of guardKeys) {
      const before = originalGuards?.[key];
      const after = result.bookGuards?.[key];
      if (sameJson(before, after)) continue;
      const ownerBatchId = result.guardOwners?.[key];
      if (ownerBatchId && !committedSet.has(ownerBatchId)) continue;
      if (after) state.bookGuards[key] = after;
      else if (sameJson(state.bookGuards[key], before)) delete state.bookGuards[key];
      changed = true;
    }
    return { changed, value: { committed, pending: countPendingOriginalBatches(state.batches) } };
  });
}

async function applyReconciliationEffects(config, effects, committedBatchIds, deps = {}) {
  const writeEntry = deps.upsertEntry || upsertEntry;
  const sendReport = deps.report || report;
  const sendNotification = deps.notify || notify;
  const committed = new Set(committedBatchIds || []);
  for (const effect of effects || []) {
    if (effect?.final || !committed.has(effect.batchId)) continue;
    if (effect.entry) await writeEntry(effect.entry);
    if (effect.reportBatch) void sendReport(config, effect.reportBatch);
    if (effect.notification) {
      void sendNotification(
        effect.notification.title,
        effect.notification.message,
        effect.notification.kind
      );
    }
  }
}

async function removeReconciliationEffect(effectId) {
  return withBatchStorageLock(async () => {
    const local = await chrome.storage.local.get({ surebetReconciliationEffects: {} });
    const outbox = local.surebetReconciliationEffects &&
      typeof local.surebetReconciliationEffects === "object"
      ? { ...local.surebetReconciliationEffects }
      : {};
    if (!outbox[effectId]) return false;
    delete outbox[effectId];
    await chrome.storage.local.set({ surebetReconciliationEffects: outbox });
    return true;
  });
}

async function drainReconciliationEffectOutbox(config, deps = {}) {
  if (reconciliationEffectFlushPromise) return reconciliationEffectFlushPromise;
  const writeEntry = deps.upsertEntry || upsertEntry;
  const enqueueReport = deps.report || enqueueReportOutbox;
  const sendNotification = deps.notify || notify;
  reconciliationEffectFlushPromise = (async () => {
    const local = await chrome.storage.local.get({ surebetReconciliationEffects: {} });
    const outbox = local.surebetReconciliationEffects &&
      typeof local.surebetReconciliationEffects === "object"
      ? local.surebetReconciliationEffects
      : {};
    const due = Object.values(outbox)
      .sort((left, right) => Number(left?.createdAt || 0) - Number(right?.createdAt || 0))
      .slice(0, 10);
    let completed = 0;
    let reportQueued = false;
    for (const effect of due) {
      const effectId = reconciliationEffectId(effect);
      if (!effectId || !effect?.batchId) continue;
      try {
        if (effect.entry) await writeEntry(effect.entry);
        // `report` persiste sua própria outbox antes de tentar a rede. Quando
        // retorna, este efeito já pode ser removido sem perder o relatório.
        if (effect.reportBatch) {
          await enqueueReport(config, effect.reportBatch);
          reportQueued = true;
        }
        if (effect.notification) {
          await sendNotification(
            effect.notification.title,
            effect.notification.message,
            effect.notification.kind
          );
        }
        await removeReconciliationEffect(effectId);
        completed += 1;
      } catch {
        // Mantém o efeito para o próximo keepalive/alarme.
      }
    }
    if (reportQueued && !deps.report) void flushReportOutbox(config);
    return { completed, pending: Math.max(0, Object.keys(outbox).length - completed) };
  })().finally(() => {
    reconciliationEffectFlushPromise = null;
  });
  return reconciliationEffectFlushPromise;
}

async function drainReconciliationEffectsAndInvalidate(config, deps = {}) {
  const drain = deps.drainReconciliationEffectOutbox || drainReconciliationEffectOutbox;
  const publishStatus = deps.setStatus || setStatus;
  const readBatches = deps.readBatches || (async () => {
    const local = await chrome.storage.local.get({ surebetBatches: {} });
    return local.surebetBatches;
  });
  const now = deps.now || Date.now;
  const result = await drain(config);
  if (Number(result?.completed || 0) <= 0) return result;
  const batches = normalizeBatches(await readBatches());
  await publishStatus({
    pending: countPendingOriginalBatches(batches),
    operationsUpdatedAt: now()
  });
  return result;
}

async function reconcileStoredBatches(config, settings, offers, token, inplay = new Map()) {
  return withReconciliationLock(async () => {
    const local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    const allBatches = normalizeBatches(local.surebetBatches);
    const batches = Object.fromEntries(Object.entries(allBatches).filter(([batchId, batch]) =>
      !entryMutationBatchIds.has(batchId) && batchReconciliationDue(batch)
    ));
    const originalGuards = normalizeBookGuards(local.surebetBookGuards);
    if (!Object.keys(batches).length) {
      pendingBatchHint = Object.keys(allBatches).length > 0;
      return {
        batches: allBatches,
        bookGuards: originalGuards,
        pending: countPendingOriginalBatches(allBatches)
      };
    }
    // A fila pode ter ficado aguardando outro reconciliador. Busca o estado da
    // exchange somente depois de adquirir a fila, para nunca carimbar como novo
    // um snapshot obtido antes da espera.
    const [freshOffers, freshInplay] = await Promise.all([
      listOffersForBatches(config, token, batches),
      inplayForReconciliation(config, token, inplay)
    ]);
    // `reconcileBatches` atualiza e remove itens do próprio objeto recebido.
    // Guarda as revisões antes da chamada para que lotes concluídos/cancelados
    // ainda sejam removidos do storage no commit transacional.
    const originalRevisions = snapshotBatchRevisions(batches);
    const result = await reconcileBatches(
      config,
      settings,
      batches,
      freshOffers,
      { ...originalGuards },
      token,
      freshInplay,
      false
    );
    const merged = await mergeReconciliationResult(
      result.commitRevisions || originalRevisions,
      originalGuards,
      result
    );
    await applyReconciliationEffects(config, result.effects, merged?.committed || []);
    await drainReconciliationEffectOutbox(config);
    const fresh = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    const freshBatches = normalizeBatches(fresh.surebetBatches);
    pendingBatchHint = Object.keys(freshBatches).length > 0;
    return {
      batches: freshBatches,
      bookGuards: normalizeBookGuards(fresh.surebetBookGuards),
      pending: merged?.pending ?? countPendingOriginalBatches(freshBatches)
    };
  });
}

async function inplayForReconciliation(config, token, fallback = new Map()) {
  const now = Date.now();
  if (inplayCache.refreshedAt && now - inplayCache.refreshedAt < INPLAY_REFRESH_INTERVAL_MS) {
    return inplayCache.map;
  }
  try {
    const map = await fetchInplayInfo(config, token);
    inplayCache = { map, refreshedAt: Date.now() };
    return map;
  } catch {
    return fallback instanceof Map ? fallback : new Map();
  }
}

async function runCorrectionEngine(config, trigger = "confirmação rápida") {
  if (correctionRunning) return { skipped: true, reason: "confirmação em andamento" };
  correctionRunning = true;
  let nextDelayMs = FAST_RECONCILE_INTERVAL_MS;
  try {
    const local = await chrome.storage.local.get({ surebetBatches: {} });
    const pending = normalizeBatches(local.surebetBatches);
    const eligible = Object.fromEntries(Object.entries(pending).filter(([batchId, batch]) =>
      !entryMutationBatchIds.has(batchId) && batchReconciliationDue(batch)
    ));
    pendingBatchHint = Object.keys(pending).length > 0;
    nextDelayMs = nextBatchReconciliationDelay(pending);
    if (!Object.keys(eligible).length) return { pending: countPendingOriginalBatches(pending) };

    const token = "";
    // Não bloqueia uma proteção T-1 em uma consulta de conta após o service
    // worker acordar. A comissão operacional já está em `settings`; aproveita
    // a conta somente quando ela já estiver no cache deste processo.
    const settings = await readSettings(true);
    const account = accountCache.value;
    if (account) {
      // Comissão operacional definida para esta adaptação: 2%.
      // A conta ainda é consultada para validar a sessão, mas não sobrescreve
      // a taxa usada no cálculo da estratégia.
      currentCommissionPct = DEFAULT_COMMISSION_PCT;
      settings.commission = currentCommissionPct;
    }
    const result = await reconcileStoredBatches(config, settings, null, token, new Map());
    nextDelayMs = nextBatchReconciliationDelay(result.batches);
    await setStatus({
      pending: countPendingOriginalBatches(result.batches),
      operationsUpdatedAt: Date.now()
    });
    return { pending: result.pending, trigger };
  } catch (error) {
    return { error: errorMessage(error), trigger };
  } finally {
    correctionRunning = false;
    const wakeNow = correctionWakeRequested;
    correctionWakeRequested = false;
    if (pendingBatchHint) scheduleCorrection(config, wakeNow ? 0 : nextDelayMs);
  }
}

async function scanAfterCurrent(config, trigger) {
  const deadline = Date.now() + 120_000;
  while (running && Date.now() < deadline) await delay(100);
  if (running) return { skipped: true, reason: "ciclo anterior não terminou" };
  return scan(config, trigger);
}

async function discoverySnapshot(config, token, nowMs = Date.now()) {
  const catalogInterval = Number(config.catalogRefreshIntervalMs) || CATALOG_REFRESH_INTERVAL_MS;
  const inplayInterval = Number(config.inplayRefreshIntervalMs) || INPLAY_REFRESH_INTERVAL_MS;
  const jobs = [];

  if (!catalogCache.events.length || nowMs - catalogCache.refreshedAt >= catalogInterval) {
    jobs.push(listAllEvents(config, token)
      .then((catalog) => {
        catalogCache = { ...catalog, refreshedAt: Date.now() };
      })
      .catch((error) => {
        // Uma falha transitória de catálogo não deve congelar a leitura do
        // book já descoberto. Mantém o último snapshot válido e tenta atualizar
        // novamente no próximo ciclo; sem snapshot inicial, preserva o erro.
        if (!catalogCache.events.length) throw error;
      }));
  }
  if (!inplayCache.refreshedAt || nowMs - inplayCache.refreshedAt >= inplayInterval) {
    jobs.push(fetchInplayInfo(config, token).then((map) => {
      inplayCache = { map, refreshedAt: Date.now() };
    }));
  }
  if (jobs.length) await Promise.all(jobs);
  return { catalog: catalogCache, inplay: inplayCache.map };
}

async function cachedAccount(config, force = false) {
  const now = Date.now();
  if (!force && accountCache.value && now - accountCache.refreshedAt < ACCOUNT_REFRESH_INTERVAL_MS) {
    return accountCache.value;
  }
  const value = await readMatchbookAccount(config);
  accountCache = { value, refreshedAt: Date.now() };
  return value;
}

async function cachedBalance(config, token, force = false) {
  const now = Date.now();
  if (!force && balanceCache.value >= 0 && now - balanceCache.refreshedAt < BALANCE_REFRESH_INTERVAL_MS) {
    return balanceCache.value;
  }
  const value = await fetchBalance(config, token);
  if (value >= 0) balanceCache = { value, refreshedAt: Date.now() };
  return value;
}

function marketIdHintForEvent(event, kind) {
  const market = collectionValues(event?.markets)
    .find((candidate) => marketKind(candidate) === kind);
  return textId(market?.id);
}

function classifyKnownEvents(events, inplay, nowMs = Date.now()) {
  const eligible = [];
  for (const event of events || []) {
    const eventId = textId(event?.id);
    if (!eventId || !eventInCatalogWindow(event, nowMs)) continue;
    const phase = eventPhase(event, inplay.get(eventId));
    const prelive = evaluatePreliveEligibility(event, inplay.get(eventId), nowMs);
    if (!prelive.ok || phase.kind !== "prelive") continue;
    phase.startAt = prelive.startAt;
    phase.leadMs = prelive.leadMs;
    const item = { event, phase, marketIdHint: marketIdHintForEvent(event, "match-odds") };
    eligible.push(item);
  }
  // O horário serve apenas para desempatar a PRIMEIRA amostra. Depois dela,
  // a prioridade é calculada pela perna limitante e pela proximidade de surebet.
  eligible.sort((left, right) => left.phase.leadMs - right.phase.leadMs);
  return { eligible };
}

function liquidityQueueKey(item) {
  const eventId = textId(item?.event?.id);
  const marketId = textId(item?.marketIdHint) || "match-odds";
  return `${eventId}:${marketId}`;
}

function visibleL1Liquidity(liquidity) {
  const visible = Number(liquidity);
  if (!(visible > 0)) return 0;
  return floorMoney(visible);
}

function calculateLiquidityQueueMetrics(
  quote,
  settings = FIXED_OPERATIONAL_SETTINGS,
  balance = -1,
  nearSurebetGapPct = NEAR_SUREBET_GAP_PCT,
  entrySequence = 1
) {
  const legs = quoteLegs(quote);
  if (legs.length !== 3) {
    return {
      tier: "slow",
      sampled: true,
      isOpportunity: false,
      viable: false,
      reason: "book sem as três pernas",
      executableCapacity: 0,
      priority: -Infinity
    };
  }

  const odds = legs.map((leg) => Number(leg?.odds));
  const visibleLiquidity = legs.map((leg) => visibleL1Liquidity(leg?.liquidity));
  const numericEntrySequence = Number(entrySequence);
  const normalizedEntrySequence = Number.isInteger(numericEntrySequence) && numericEntrySequence >= 1
    ? numericEntrySequence
    : 2;
  if (
    odds.some((odd) => !(odd >= 1.01)) ||
    visibleLiquidity.some((amount) => !(amount > 0))
  ) {
    return {
      tier: "slow",
      sampled: true,
      isOpportunity: false,
      viable: false,
      reason: "primeira camada incompleta",
      executableCapacity: 0,
      priority: -Infinity
    };
  }

  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  const grossRoi = (1 / divisor - 1) * 100;
  const commission = Number(settings?.commission ?? DEFAULT_COMMISSION_PCT);
  const netRoi = grossRoi > 0 ? grossRoi * (1 - commission / 100) : grossRoi;
  const capacities = visibleLiquidity.map((amount, index) => amount * odds[index] * divisor);
  const limitingIndex = capacities.reduce(
    (best, capacity, index) => capacity < capacities[best] ? index : best,
    0
  );
  const executableCapacity = floorMoney(capacities[limitingIndex]);
  const minimumExecutableBudget = Math.max(
    legs.length * MIN_STAKE,
    ...odds.map((odd) => odd * divisor * MIN_STAKE)
  );
  const minRoi = minimumAllowedRoi(settings);
  const roiGap = Math.max(0, minRoi - netRoi);
  const proximityScore = Math.max(0, 1 - roiGap / Math.max(0.01, Number(nearSurebetGapPct) || 0.01));
  const nearSurebet = roiGap <= Number(nearSurebetGapPct) + 1e-9;
  const requestedBudgetRaw = Number(balance) >= 0
    ? floorMoney(Number(balance) * Number(settings?.preliveBankPct || 100) / 100)
    : minimumExecutableBudget;
  const requestedBudget = Math.max(0, requestedBudgetRaw || 0);
  const plannedBudget = floorMoney(Math.min(requestedBudget, executableCapacity));
  const hasMinimumLiquidity = visibleLiquidity.every((amount) => amount >= MIN_STAKE) &&
    executableCapacity + 1e-9 >= minimumExecutableBudget &&
    plannedBudget + 1e-9 >= minimumExecutableBudget;
  const capacityRatio = requestedBudget > 0
    ? Math.max(0, Math.min(1, executableCapacity / requestedBudget))
    : 0;
  const isOpportunity = hasMinimumLiquidity && roiMeetsEntryFloor(netRoi, settings);
  const viable = hasMinimumLiquidity;
  const tier = isOpportunity || (viable && nearSurebet)
    ? "fast"
    : viable
      ? "medium"
      : "slow";

  // A soma bruta das três pernas não participa do ranking. Uma perna enorme
  // não mascara outra rasa: a capacidade é sempre o mínimo das três alocações
  // proporcionais necessárias para fechar o mesmo retorno.
  const priority =
    (isOpportunity ? 3_000_000 : nearSurebet && viable ? 2_000_000 : viable ? 1_000_000 : 0) +
    proximityScore * 10_000 +
    capacityRatio * 1_000 +
    Math.min(999, executableCapacity);

  return {
    tier,
    sampled: true,
    isOpportunity,
    viable,
    reason: !hasMinimumLiquidity
      ? "uma das L1 não comporta as três stakes proporcionais"
      : !nearSurebet
        ? "liquidez executável, odds ainda distantes da surebet"
        : "mercado executável próximo da surebet",
    divisor,
    grossRoi,
    netRoi,
    roiGap,
    nearSurebet,
    proximityScore,
    requestedBudget,
    minimumExecutableBudget,
    executableCapacity,
    capacityRatio,
    limitingRunnerId: textId(legs[limitingIndex]?.runnerId),
    limitingLiquidity: visibleLiquidity[limitingIndex],
    entrySequence: normalizedEntrySequence,
    priority
  };
}

function syncLiquidityQueueState(items, stateMap = liquidityQueueState, nowMs = Date.now()) {
  const active = new Set();
  for (const item of items || []) {
    const key = liquidityQueueKey(item);
    if (!key || key.startsWith(":")) continue;
    active.add(key);
    const previous = stateMap.get(key);
    stateMap.set(key, previous
      ? { ...previous, lastSeenAt: nowMs }
      : {
          key,
          sampled: false,
          tier: "initial",
          isOpportunity: false,
          priority: -Infinity,
          nextReadAt: 0,
          lastReadAt: 0,
          lastSeenAt: nowMs
        });
  }
  for (const key of stateMap.keys()) {
    if (!active.has(key)) stateMap.delete(key);
  }
  return stateMap;
}

function liquidityQueueSchedule(stateMap = liquidityQueueState) {
  let schedule = liquidityQueueSchedules.get(stateMap);
  if (!schedule) {
    schedule = { nextInitialReadAt: 0 };
    liquidityQueueSchedules.set(stateMap, schedule);
  }
  return schedule;
}

function summarizeLiquidityQueue(items, stateMap = liquidityQueueState, nowMs = Date.now()) {
  syncLiquidityQueueState(items, stateMap, nowMs);
  const states = (items || [])
    .map((item) => stateMap.get(liquidityQueueKey(item)))
    .filter(Boolean);
  return {
    fastCount: states.filter((state) => state.sampled && state.tier === "fast").length,
    mediumCount: states.filter((state) => state.sampled && state.tier === "medium").length,
    slowCount: states.filter((state) => state.sampled && state.tier === "slow").length,
    initialCount: states.filter((state) => !state.sampled).length
  };
}

function recordLiquidityQueueSample(
  item,
  quote,
  settings,
  balance,
  config = {},
  stateMap = liquidityQueueState,
  nowMs = Date.now(),
  readError = "",
  readErrorTransient = false,
  priceDepth = ENTRY_DISCOVERY_PRICE_DEPTH,
  entrySequence = 1
) {
  const key = liquidityQueueKey(item);
  const previous = stateMap.get(key) || {};
  const metrics = calculateLiquidityQueueMetrics(
    readError ? null : quote,
    settings,
    balance,
    Number(config.nearSurebetGapPct) || NEAR_SUREBET_GAP_PCT,
    entrySequence
  );
  const confirmedDepth = Math.max(0, Number(priceDepth) || 0);
  const minFastMs = Number(config.hotScanMinIntervalMs) || HOT_SCAN_MIN_INTERVAL_MS;
  const maxFastMs = Number(config.hotScanMaxIntervalMs) || HOT_SCAN_MAX_INTERVAL_MS;
  const mediumMs = Number(config.mediumLiquidityScanIntervalMs) || MEDIUM_LIQUIDITY_SCAN_INTERVAL_MS;
  const slowMs = Number(config.slowLiquidityScanIntervalMs) || SLOW_LIQUIDITY_SCAN_INTERVAL_MS;
  const fastIntervalMs = metrics.isOpportunity
    ? minFastMs
    : Math.round(maxFastMs - metrics.proximityScore * (maxFastMs - minFastMs));
  const intervalMs = readError && readErrorTransient
    ? mediumMs
    : metrics.tier === "fast"
      ? Math.max(minFastMs, Math.min(maxFastMs, fastIntervalMs))
      : metrics.tier === "medium"
        ? mediumMs
        : slowMs;
  const next = {
    ...previous,
    ...metrics,
    key,
    sampled: true,
    marketId: textId(quote?.marketId) || textId(item?.marketIdHint),
    lastReadAt: nowMs,
    lastSeenAt: nowMs,
    nextReadAt: nowMs + intervalMs,
    intervalMs,
    confirmedPriceDepth: confirmedDepth,
    lastReadError: readError,
    readErrorTransient: Boolean(readError && readErrorTransient),
    consecutiveReadErrors: readError ? Number(previous.consecutiveReadErrors || 0) + 1 : 0
  };
  stateMap.set(key, next);
  return next;
}

function planLiquidityQueueReads(
  items,
  config = {},
  stateMap = liquidityQueueState,
  nowMs = Date.now()
) {
  syncLiquidityQueueState(items, stateMap, nowMs);
  const rows = (items || []).map((item) => ({ item, state: stateMap.get(liquidityQueueKey(item)) }));
  const initial = rows
    .filter((row) => !row.state?.sampled)
    .sort((left, right) => left.item.phase.leadMs - right.item.phase.leadMs);
  const fast = rows.filter((row) => row.state?.sampled && row.state.tier === "fast");
  const medium = rows.filter((row) => row.state?.sampled && row.state.tier === "medium");
  const slow = rows.filter((row) => row.state?.sampled && row.state.tier === "slow");
  const fastDue = fast
    .filter((row) => Number(row.state.nextReadAt || 0) <= nowMs)
    .sort((left, right) =>
      Number(Boolean(right.state.isOpportunity)) - Number(Boolean(left.state.isOpportunity)) ||
      Number(left.state.nextReadAt || 0) - Number(right.state.nextReadAt || 0) ||
      Number(right.state.priority || 0) - Number(left.state.priority || 0)
    );
  const byOldestDue = (left, right) =>
    Number(left.state.nextReadAt || 0) - Number(right.state.nextReadAt || 0) ||
    Number(right.state.priority || 0) - Number(left.state.priority || 0);
  const mediumDue = medium
    .filter((row) => Number(row.state.nextReadAt || 0) <= nowMs)
    .sort(byOldestDue);
  const slowDue = slow
    .filter((row) => Number(row.state.nextReadAt || 0) <= nowMs)
    .sort(byOldestDue);

  const fastLimit = Number(config.hotQueueMaxEvents) || HOT_QUEUE_MAX_EVENTS;
  const initialLimit = Number(config.initialBookBatchSize) || INITIAL_BOOK_BATCH_SIZE;
  const slowLimit = Number(config.slowBookBatchSize) || SLOW_BOOK_BATCH_SIZE;
  const initialIntervalMs = Number(config.initialScanIntervalMs) || INITIAL_SCAN_INTERVAL_MS;
  const fairnessSlots = Math.min(
    fastLimit,
    Number(config.fastQueueFairnessSlots) || 2
  );
  const priorityRows = fastDue.slice(0, Math.max(0, fastLimit - fairnessSlots));
  const priorityKeys = new Set(priorityRows.map((row) => liquidityQueueKey(row.item)));
  const fairnessRows = fastDue
    .filter((row) => !priorityKeys.has(liquidityQueueKey(row.item)))
    .sort((left, right) =>
      Number(left.state.nextReadAt || 0) - Number(right.state.nextReadAt || 0) ||
      Number(right.state.priority || 0) - Number(left.state.priority || 0)
    )
    .slice(0, fairnessSlots);
  const fastItems = [...priorityRows, ...fairnessRows].map((row) => row.item);
  const schedule = liquidityQueueSchedule(stateMap);
  const initialItems = initial.length && Number(schedule.nextInitialReadAt || 0) <= nowMs
    ? initial.slice(0, initialLimit).map((row) => row.item)
    : [];
  if (initialItems.length) schedule.nextInitialReadAt = nowMs + initialIntervalMs;
  // Primeiro todos os eventos ganham ao menos uma amostra. Mesmo com backlog
  // inicial, algumas vagas auxiliares continuam para medium/slow não morrerem.
  const auxiliaryRows = [];
  const auxiliaryBuckets = [mediumDue.slice(), slowDue.slice()];
  while (auxiliaryBuckets.some((bucket) => bucket.length)) {
    for (const bucket of auxiliaryBuckets) {
      if (bucket.length) auxiliaryRows.push(bucket.shift());
    }
  }
  const auxiliaryLimit = initialItems.length
    ? Math.min(INITIAL_AUXILIARY_SLOTS, slowLimit)
    : slowLimit;
  const dueAuxiliary = auxiliaryRows.slice(0, auxiliaryLimit);
  const mediumItems = dueAuxiliary
    .filter((row) => row.state.tier === "medium")
    .map((row) => row.item);
  const slowItems = dueAuxiliary
    .filter((row) => row.state.tier === "slow")
    .map((row) => row.item);
  const selected = [];
  const selectedKeys = new Set();
  for (const item of [...fastItems, ...initialItems, ...mediumItems, ...slowItems]) {
    const key = liquidityQueueKey(item);
    if (selectedKeys.has(key)) continue;
    selectedKeys.add(key);
    selected.push(item);
  }

  return {
    selected,
    fastItems,
    initialItems,
    mediumItems,
    slowItems,
    fastCount: fast.length,
    mediumCount: medium.length,
    slowCount: slow.length,
    initialCount: initial.length,
    dueFastCount: fastDue.length,
    dueMediumCount: mediumDue.length,
    dueSlowCount: slowDue.length
  };
}

function nextLiquidityQueueDelay(items, config = {}, stateMap = liquidityQueueState, nowMs = Date.now()) {
  syncLiquidityQueueState(items, stateMap, nowMs);
  const states = (items || [])
    .map((item) => stateMap.get(liquidityQueueKey(item)))
    .filter(Boolean);
  const minFastMs = Number(config.hotScanMinIntervalMs) || HOT_SCAN_MIN_INTERVAL_MS;
  const maxFastMs = Number(config.hotScanMaxIntervalMs) || HOT_SCAN_MAX_INTERVAL_MS;
  const fast = states.filter((state) => state.sampled && state.tier === "fast");
  if (fast.length) {
    const nextDueAt = Math.min(...fast.map((state) => Number(state.nextReadAt || nowMs)));
    return Math.max(minFastMs, Math.min(maxFastMs, nextDueAt - nowMs));
  }
  if (states.some((state) => !state.sampled)) {
    const initialIntervalMs = Number(config.initialScanIntervalMs) || INITIAL_SCAN_INTERVAL_MS;
    const schedule = liquidityQueueSchedule(stateMap);
    const nextDueAt = Number(schedule.nextInitialReadAt || nowMs);
    return Math.max(100, Math.min(initialIntervalMs, nextDueAt - nowMs));
  }
  const baseMs = Number(config.scanIntervalMs) || BASE_SCAN_INTERVAL_MS;
  const nonFast = states.filter((state) => state.sampled);
  if (!nonFast.length) return baseMs;
  const nextDueAt = Math.min(...nonFast.map((state) => Number(state.nextReadAt || nowMs)));
  if (nextDueAt <= nowMs) {
    return Math.min(baseMs, Number(config.initialScanIntervalMs) || INITIAL_SCAN_INTERVAL_MS);
  }
  return Math.max(100, Math.min(baseMs, nextDueAt - nowMs));
}

async function mapConcurrent(items, concurrency, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return results;
}

function transientBookReadError(error) {
  const status = Number(error?.status || 0);
  return status === 0 || status === 408 || status === 425 || status === 429 || status >= 500;
}

function parseRetryAfterMs(value, nowMs = Date.now()) {
  const raw = String(value ?? "").trim();
  if (!raw) return 0;
  if (/^\d+(\.\d+)?$/.test(raw)) return Math.max(0, Math.round(Number(raw) * 1_000));
  const at = Date.parse(raw);
  if (!Number.isFinite(at)) return 0;
  return Math.max(0, at - Number(nowMs));
}

function retryWaitMsForError(error, attempt = 0, nowMs = Date.now()) {
  if (Number(error?.status) !== 429) return GET_JSON_RETRY_MS;
  const hinted = Number(error?.retryAfterMs) > 0
    ? Number(error.retryAfterMs)
    : parseRetryAfterMs(error?.retryAfter, nowMs);
  const backoff = GET_JSON_429_BACKOFF_MS * (2 ** Math.max(0, Number(attempt) || 0));
  return Math.min(GET_JSON_429_MAX_WAIT_MS, Math.max(hinted, backoff));
}

function resetTicklayRateLimit() {
  ticklayRateLimitActive = false;
  ticklayRateLimitUntil = 0;
}

function noteTicklayRateLimit(error, nowMs = Date.now()) {
  if (Number(error?.status) !== 429) return;
  const waitMs = retryWaitMsForError(error, 0, nowMs);
  ticklayRateLimitActive = true;
  ticklayRateLimitUntil = Math.max(ticklayRateLimitUntil, Number(nowMs) + waitMs);
}

function ticklayRateLimitActiveNow(nowMs = Date.now()) {
  if (!ticklayRateLimitActive) return false;
  if (Number(nowMs) >= ticklayRateLimitUntil) {
    ticklayRateLimitActive = false;
    ticklayRateLimitUntil = 0;
    return false;
  }
  return true;
}

function noteCycleRateLimit(http429Count, nowMs = Date.now()) {
  if (Number(http429Count) > 0) {
    ticklayRateLimitActive = true;
    ticklayRateLimitUntil = Math.max(ticklayRateLimitUntil, Number(nowMs) + RATE_LIMIT_MIN_DELAY_MS);
    return true;
  }
  return ticklayRateLimitActiveNow(nowMs);
}

function currentBookConcurrency(nowMs = Date.now()) {
  return ticklayRateLimitActiveNow(nowMs) ? RATE_LIMIT_BOOK_CONCURRENCY : HOT_BOOK_CONCURRENCY;
}

function rateLimitedScanDelay(baseDelayMs, nowMs = Date.now()) {
  const base = Math.max(0, Number(baseDelayMs) || 0);
  if (!ticklayRateLimitActiveNow(nowMs)) return base;
  return Math.max(base, RATE_LIMIT_MIN_DELAY_MS, ticklayRateLimitUntil - Number(nowMs));
}

function summarizeBookReads(bookReads) {
  let booksFailed = 0;
  let http429 = 0;
  for (const item of bookReads || []) {
    if (!item?.quote) booksFailed += 1;
    if (/\bHTTP 429\b/.test(String(item?.readError || ""))) http429 += 1;
  }
  return { booksFailed, http429 };
}

function successScanLastError(http429) {
  return Number(http429) > 0 ? `Ticklay HTTP 429 em ${Number(http429)} leitura(s)` : "";
}

async function readSelectedBooks(
  config,
  token,
  selected,
  kind,
  dependencies = {}
) {
  if (!selected.length) return [];
  const readFreshMarketQuote = dependencies.getFreshMarketQuote || getFreshMarketQuote;
  const readNow = dependencies.now || Date.now;
  const concurrency = Number(dependencies.concurrency) > 0
    ? Number(dependencies.concurrency)
    : currentBookConcurrency();
  return mapConcurrent(selected, concurrency, async (item) => {
    const eventId = textId(item.event?.id);
    const priceDepth = ENTRY_DISCOVERY_PRICE_DEPTH;
    let fresh = null;
    let quoteReadAt = 0;
    let readError = "";
    let readErrorTransient = false;
    try {
      fresh = await readFreshMarketQuote(
        config,
        token,
        eventId,
        kind,
        null,
        false,
        item.marketIdHint,
        priceDepth
      );
      quoteReadAt = readNow();
    } catch (error) {
      readError = errorMessage(error);
      readErrorTransient = transientBookReadError(error);
    }
    if (!fresh?.quote) {
      return {
        sourceItem: item,
        event: item.event,
        phase: item.phase,
        quote: null,
        quoteReadAt,
        priceDepth,
        readError,
        readErrorTransient
      };
    }
    const prelive = evaluatePreliveEligibility(fresh.event, inplayCache.map.get(eventId), quoteReadAt);
    if (!prelive.ok) {
      return {
        sourceItem: item,
        event: fresh.event,
        phase: item.phase,
        quote: null,
        quoteReadAt,
        priceDepth,
        readError: "",
        readErrorTransient: false
      };
    }
    return {
      sourceItem: item,
      event: fresh.event,
      phase: { ...item.phase, startAt: prelive.startAt, leadMs: prelive.leadMs },
      quote: fresh.quote,
      quoteReadAt,
      priceDepth,
      readError: "",
      readErrorTransient: false
    };
  });
}

async function scan(config, trigger) {
  if (running) return { skipped: true, reason: "ciclo em andamento" };
  running = true;
  const startedAt = Date.now();
  let lastRejection = "";
  let observedBalance = -1;
  let cycleSucceeded = false;

  try {
    const settings = await readSettings(true);
    if (!settings.enabled && (trigger === "keepalive" || trigger === "alarme")) {
      await setStatus({
        message: "Execução automática desligada",
        lastError: "",
        lastRejection: "",
        trigger,
        pending: countPendingOriginalBatches(
          (await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches
        )
      });
      return { skipped: true, reason: "execução desligada" };
    }
    await setStatus({
      message: "Escaneando todos os jogos agora…",
      scanning: true,
      scanStartedAt: startedAt,
      trigger,
      lastError: ""
    });
    // O Ticklay autentica as chamadas pelo cookie same-origin do próprio
    // frame. O endpoint /account é opcional para a leitura: em alguns ciclos
    // ele responde page_only/403 mesmo quando eventos e books estão normais.
    // Como a comissão operacional é fixa e a ordem é validada novamente no
    // POST, não deixe uma falha informativa de /account derrubar o scan inteiro.
    const session = { token: "", via: "frame Ticklay" };
    // Mantém a pesquisa e a execução com a taxa operacional configurada.
    currentCommissionPct = DEFAULT_COMMISSION_PCT;
    Object.assign(settings, await readSettings());

    const [{ catalog, inplay }, scannedBalance] = await Promise.all([
      discoverySnapshot(config, session.token),
      cachedBalance(config, session.token)
    ]);
    observedBalance = scannedBalance;

    const known = settings.prelive
      ? classifyKnownEvents(catalog.events, inplay, Date.now())
      : { eligible: [] };
    const queuePlan = planLiquidityQueueReads(
      known.eligible,
      config,
      liquidityQueueState,
      Date.now()
    );
    const bookReads = await readSelectedBooks(
      config,
      session.token,
      queuePlan.selected,
      "match-odds"
    );
    const sizingLocal = await chrome.storage.local.get({
      surebetBatches: {},
      surebetBatchCentSequences: {},
      surebetEntries: []
    });
    const sizingState = {
      batches: normalizeBatches(sizingLocal.surebetBatches),
      batchCentSequences: normalizeBatchCentSequences(sizingLocal.surebetBatchCentSequences),
      entries: Array.isArray(sizingLocal.surebetEntries) ? sizingLocal.surebetEntries : []
    };

    const opportunities = [];
    let markets = 0;
    const seenOpportunityKeys = new Set();

    for (const item of bookReads) {
      const quote = item.quote;
      const entrySequence = quote
        ? batchSequenceFloor(sizingState, {
            stateKey: opportunityStateKey(item.event?.id, "match-odds", quote)
          }) + 1
        : 1;
      const queueMetrics = recordLiquidityQueueSample(
        item.sourceItem,
        quote,
        settings,
        observedBalance,
        config,
        liquidityQueueState,
        Date.now(),
        item.readError,
        item.readErrorTransient,
        item.priceDepth,
        entrySequence
      );
      if (!quote) continue;
      markets++;
      const opportunity = makeOpportunity(item.event, item.phase, "match-odds", quote, settings);
      if (opportunity && queueMetrics.isOpportunity && !seenOpportunityKeys.has(opportunity.key)) {
        seenOpportunityKeys.add(opportunity.key);
        opportunity.queuePriority = Number(queueMetrics.priority || 0);
        opportunity.executableCapacity = Number(queueMetrics.executableCapacity || 0);
        opportunity.limitingRunnerId = queueMetrics.limitingRunnerId || "";
        opportunity.event = item.event;
        opportunity.liquidityQueueItem = item.sourceItem;
        opportunity.quoteDepth = Number(item.priceDepth || ENTRY_DISCOVERY_PRICE_DEPTH);
        opportunity.quoteReadAt = Number(item.quoteReadAt || 0);
        opportunity.scannedAt = Date.now();
        opportunities.push(opportunity);
      }
    }
    opportunities.sort((left, right) =>
      Number(right.queuePriority || 0) - Number(left.queuePriority || 0) ||
      Number(right.executableCapacity || 0) - Number(left.executableCapacity || 0) ||
      Number(left.phase?.leadMs || 0) - Number(right.phase?.leadMs || 0)
    );

    const serializedOpportunities = opportunities.slice(0, 100).map(serializeOpportunity);

    const local = await chrome.storage.local.get({ surebetBatches: {} });
    let batches = normalizeBatches(local.surebetBatches);
    let balance = observedBalance;
    const cycleReferenceBalance = observedBalance;
    let committedThisCycle = 0;
    let placedCount = 0;

    Object.assign(settings, await readSettings());

    if (settings.enabled && opportunities.length) {
      if (!(balance >= 0)) throw new Error("Saldo executável indisponível no Ticklay");
    }

    for (const candidate of opportunities) {
      Object.assign(settings, await readSettings());
      if (!settings.enabled) break;
      let sharedOrderLock = await acquireSharedMatchbookOrderLock(config);
      if (!sharedOrderLock) {
        lastRejection = `${candidate.eventName}: abra o Ticklay neste navegador; sem a aba autenticada o POST não sai`;
        continue;
      }

      let sharedOrderLockReleased = false;
      try {
      const lockAcquiredAt = Number(sharedOrderLock.acquiredAt || Date.now());
      const rereadLiquidity = shouldRereadLiquidityOnEntry(candidate.stateKey);
      // Cada tentativa de entrada usa uma nova leitura no cálculo. O book da
      // descoberta pode ter menos de 500 ms, mas não é reutilizado: isso evita
      // que dois ciclos quentes calculem lotes a partir da mesma liquidez.
      const quotePromise = getFreshMarketQuote(
        config,
        session.token,
        candidate.eventId,
        "match-odds",
        null,
        false,
        candidate.quote.marketId,
        ENTRY_CONFIRMATION_PRICE_DEPTH
      ).then((value) => value ? { ...value, quoteReadAt: Date.now(), reused: false } : null)
        .catch(() => null);
      let [latestExternalBalance, fresh] = await Promise.all([
        cachedBalance(config, session.token, true).catch(() => -1),
        quotePromise
      ]);
      if (latestExternalBalance >= 0) {
        observedBalance = latestExternalBalance;
        balance = executableBalanceForCycle(
          cycleReferenceBalance,
          latestExternalBalance,
          committedThisCycle
        );
      }

      let freshReadAt = Number(fresh?.quoteReadAt || 0);
      if (fresh?.quote && (!(freshReadAt > 0) || Date.now() - freshReadAt > QUOTE_REUSE_MAX_AGE_MS)) {
        fresh = await getFreshMarketQuote(
          config,
          session.token,
          candidate.eventId,
          "match-odds",
          null,
          false,
          candidate.quote.marketId,
          ENTRY_CONFIRMATION_PRICE_DEPTH
        ).then((value) => value ? { ...value, quoteReadAt: Date.now(), reused: false } : null)
          .catch(() => null);
        freshReadAt = Number(fresh?.quoteReadAt || 0);
      }
      const freshQuote = fresh?.quote;
      if (freshQuote && rereadLiquidity) consumeLiquidityReread(candidate.stateKey);
      if (!freshQuote) {
        lastRejection = `${candidate.eventName}: mercado sem todas as cotações Back atuais`;
        continue;
      }
      const freshPrelive = evaluatePreliveEligibility(
        fresh.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      if (!freshPrelive.ok) {
        lastRejection = `${candidate.eventName}: ${freshPrelive.reason}`;
        continue;
      }

      const freshKey = opportunityKey(candidate.eventId, candidate.kind, freshQuote);
      const freshStateKey = opportunityStateKey(candidate.eventId, candidate.kind, freshQuote);
      const plannedBatchSequence = await readNextBatchSequence({ stateKey: freshStateKey });

      recordLiquidityQueueSample(
        candidate.liquidityQueueItem || {
          event: { id: candidate.eventId },
          phase: candidate.phase,
          marketIdHint: freshQuote.marketId
        },
        freshQuote,
        settings,
        balance,
        config,
        liquidityQueueState,
        freshReadAt || Date.now(),
        "",
        false,
        ENTRY_CONFIRMATION_PRICE_DEPTH,
        plannedBatchSequence
      );

      // Usa o maior lote equalizado que caiba simultaneamente no saldo e na L1
      // integral das três seleções. Nenhuma perna recebe um redutor especial.
      const calculation = calculateOrder(
        freshQuote,
        balance,
        candidate.phase.kind,
        settings,
        plannedBatchSequence
      );
      if (!calculation.ok) {
        lastRejection = `${candidate.eventName}: ${calculation.reason}`;
        continue;
      }

      const marketId = freshQuote.marketId;
      // A confirmação deste lote é sempre feita pelos IDs/customer-ref próprios.
      // Não consulta ofertas de outros lotes no caminho crítico de uma entrada.
      const baseline = calculation.legs.map(() => 0);
      calculation.legs.forEach((leg, index) => {
        leg.matchedBaseline = baseline[index];
      });

      const batchId = `${freshKey}:${Date.now()}:${crypto.randomUUID?.() || Math.random()}`;
      calculation.legs.forEach((leg) => { leg.ownerCustomerRef = batchId; });
      let batch = {
        id: batchId,
        key: freshKey,
        stateKey: freshStateKey,
        product: config.product,
        venue: config.venue,
        eventId: candidate.eventId,
        eventName: candidate.eventName,
        competition: eventCompetitionName(fresh.event) || candidate.competition || "",
        marketId,
        kind: candidate.kind,
        line: candidate.line,
        phase: candidate.phase.kind,
        minute: candidate.phase.minute,
        eventStartAt: freshPrelive.startAt,
        entrySequence: calculation.entrySequence,
        limitingRunnerId: calculation.limitingRunnerId,
        legs: calculation.legs,
        totalStake: calculation.totalStake,
        netProfit: calculation.netProfit,
        roi: calculation.roi,
        bookFingerprint: quoteBookFingerprint(freshQuote),
        bookVersion: quoteBookVersion(freshQuote),
        quoteReadAt: Number(fresh.quoteReadAt || 0),
        lockAcquiredAt,
        submittedAt: Date.now(),
        requiresExactConfirmation: true,
        state: "sending",
        mutation: {
          kind: "entry-post",
          phase: "prepared",
          preparedAt: Date.now()
        }
      };

      entryMutationBatchIds.add(batchId);
      try {
      const reservation = await reserveBatch(batch, settings);
      if (!reservation?.ok) {
        entryMutationBatchIds.delete(batchId);
        lastRejection = `${candidate.eventName}: ${reservation?.reason || "não foi possível reservar o lote"}`;
        continue;
      }
      batch = reservation.batch;
      batches[batchId] = batch;
      const payload = buildEntryPayload(batch);

      // O armazenamento local acima protege contra outro ciclo concorrente.
      // Antes da mutação real, confirma novamente que ainda estamos fora dos
      // dois minutos finais; se a rede/cálculo cruzou a borda, desfaz o lock.
      const submitPrelive = evaluatePreliveEligibility(
        fresh.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      const submitSettings = await readSettings();
      if (!submitSettings.enabled || !submitSettings.prelive || !submitPrelive.ok) {
        delete batches[batchId];
        entryMutationBatchIds.delete(batchId);
        await removePersistedBatch(batchId, batch.revision);
        const reason = !submitSettings.enabled
          ? "execução automática desligada antes do envio"
          : !submitSettings.prelive
            ? "filtro pré-live desligado antes do envio"
            : submitPrelive.reason;
        lastRejection = `${candidate.eventName}: ${reason}`;
        continue;
      }

      const lockHasValidationWindow = Date.now() - Number(sharedOrderLock.acquiredAt || 0) <
        SHARED_ORDER_LOCK_TTL_MS - (2 * REQUEST_TIMEOUT_MS) - 1_000;
      const dispatchLockHeld = lockHasValidationWindow &&
        await sharedMatchbookOrderLockHeld(sharedOrderLock);
      if (!dispatchLockHeld) {
        delete batches[batchId];
        await removePersistedBatch(batchId, batch.revision);
        lastRejection = `${candidate.eventName}: trava sem janela para validar o book e enviar`;
        continue;
      }

      let placed;
      try {
        // Toda entrada confirma o mercado com uma nova leitura na API pública
        // imediatamente antes do POST. Esse GET não ocupa a fila de mutações,
        // portanto a proteção de lotes expostos continua livre enquanto ele
        // aguarda a rede. Cotação e liquidez não são relidas no site.
        const requiresFinalBookReread = entryRequiresFinalBookReread(batch.batchSequence);
        const dispatchBook = requiresFinalBookReread
          ? await readFinalEntryBookOnce(
              config,
              sharedOrderLock,
              candidate.eventId,
              candidate.kind,
              marketId
            )
          : {
              event: fresh.event,
              quote: freshQuote,
              quoteReadAt: freshReadAt || Number(fresh.quoteReadAt || 0)
            };
        const dispatchBookValidation = validateFinalEntryBook(
          dispatchBook.quote,
          marketId,
          batch.legs
        );
        if (!dispatchBookValidation.ok) {
          throw new ApiError(`Validação da L1 recusou a entrada: ${dispatchBookValidation.reason}`, 0, true);
        }

        placed = await withExchangeMutationLock(async () => {
          // Proteções já enfileiradas têm prioridade. Se essa espera envelhecer
          // o book, aborta sem POST e o próximo ciclo fará uma nova confirmação.
          const [finalSettings, finalLockHeld] = await Promise.all([
            readSettings(true),
            sharedMatchbookOrderLockHeld(sharedOrderLock)
          ]);
          let entryGate;
          try {
            entryGate = await readEntryBatchGate(
              config,
              session.token,
              {
                ...batch,
                bookFingerprint: quoteBookFingerprint(dispatchBook.quote),
                bookVersion: quoteBookVersion(dispatchBook.quote)
              }
            );
          } catch (error) {
            throw new ApiError(
              `Não foi possível reler as ordens anteriores antes do POST: ${errorMessage(error)}`,
              0,
              true
            );
          }
          if (!entryGate.ok) {
            throw new ApiError(`Novo lote bloqueado: ${entryGate.reason}`, 0, true);
          }
          const finalLockWindowOk = Date.now() - Number(sharedOrderLock.acquiredAt || 0) <
            SHARED_ORDER_LOCK_TTL_MS - REQUEST_TIMEOUT_MS - 1_000;
          const finalQuoteFresh = Number(dispatchBook.quoteReadAt || 0) > 0 &&
            Date.now() - Number(dispatchBook.quoteReadAt) <= QUOTE_REUSE_MAX_AGE_MS;
          const finalPrelive = evaluatePreliveEligibility(
            dispatchBook.event,
            inplay.get(candidate.eventId),
            Date.now()
          );
          if (
            !finalSettings.enabled || !finalSettings.prelive || !finalLockHeld ||
            !finalLockWindowOk || !finalQuoteFresh || !finalPrelive.ok
          ) {
            throw new ApiError(
              !finalLockHeld || !finalLockWindowOk
                ? "Trava compartilhada expirou após a validação da L1"
                : !finalQuoteFresh
                  ? "Leitura da L1 envelheceu enquanto a proteção tinha prioridade"
                : !finalPrelive.ok
                  ? finalPrelive.reason
                  : "Execução automática desligada após a validação da L1",
              0,
              true
            );
          }

          const dispatching = await patchPersistedBatch(
            batchId,
            (current) => ({
              ...current,
              bookFingerprint: quoteBookFingerprint(dispatchBook.quote),
              bookVersion: quoteBookVersion(dispatchBook.quote),
              quoteReadAt: dispatchBook.quoteReadAt,
              eventStartAt: finalPrelive.startAt,
              postStartedAt: Date.now(),
              mutation: { ...current.mutation, phase: "dispatching", sentAt: Date.now() }
            }),
            batch.revision
          );
          if (!dispatching?.ok) throw new ApiError("Lote mudou antes do POST", 0, true);
          batch = dispatching.batch;
          batches[batchId] = batch;

          // O WAL acima pode ter aguardado o storage. Revalida a trava e a
          // idade do book no último ponto em que ainda é certo que nada saiu.
          const [postSettings, postLockHeld, postInplay] = await Promise.all([
            readSettings(true),
            sharedMatchbookOrderLockHeld(sharedOrderLock),
            fetchInplayInfoStrict(config, session.token).catch(() => null)
          ]);
          const postLockWindowOk = Date.now() - Number(sharedOrderLock.acquiredAt || 0) <
            SHARED_ORDER_LOCK_TTL_MS - REQUEST_TIMEOUT_MS - 1_000;
          const postQuoteFresh = Date.now() - Number(dispatchBook.quoteReadAt || 0) <= QUOTE_REUSE_MAX_AGE_MS;
          const postPrelive = postInplay instanceof Map
            ? evaluatePreliveEligibility(
                dispatchBook.event,
                postInplay.get(textId(candidate.eventId)) || inplay.get(textId(candidate.eventId)),
                Date.now()
              )
            : { ok: false, reason: "Status in-play indisponível antes do POST" };
          if (
            !postSettings.enabled || !postSettings.prelive || !postLockHeld ||
            !postLockWindowOk || !postQuoteFresh || !postPrelive.ok
          ) {
            throw new ApiError(
              !postLockHeld || !postLockWindowOk
                ? "Trava compartilhada expirou antes do POST"
                : !postQuoteFresh
                  ? "Leitura da L1 expirou antes do POST"
                : !(postInplay instanceof Map)
                  ? "Status in-play indisponível antes do POST"
                  : !postPrelive.ok
                    ? postPrelive.reason
                    : "Execução automática desligada antes do POST",
              0,
              true
            );
          }
          return postOffersOnce(
            config,
            session.token,
            payload,
            sharedOrderLock,
            { notAfter: postPrelive.startAt - ENTRY_CUTOFF_LEAD_MS }
          );
        }, "entry");
      } catch (error) {
        if (error?.definite !== false) {
          delete batches[batchId];
          await removePersistedBatch(batchId, batch.revision);
        } else {
          const unknown = await patchPersistedBatch(
            batchId,
            (current) => ({
              ...current,
              state: "confirmation-unknown",
              lastError: errorMessage(error),
              mutation: { ...current.mutation, phase: "confirmation-unknown", failedAt: Date.now() }
            }),
            batch.revision
          );
          if (unknown?.batch) {
            batch = unknown.batch;
            batches[batchId] = batch;
            await upsertEntry(entryFromBatch(batch, "Envio sem confirmação"));
          }
        }
        entryMutationBatchIds.delete(batchId);
        if (error?.definite === false) scheduleCorrection(config, FAST_RECONCILE_INITIAL_DELAY_MS);
        lastRejection = `${candidate.eventName}: ${errorMessage(error)}`;
        continue;
      }

      const attachedOfferIds = attachCreatedOfferIds(batch.legs, placed.body);
      batch.state = attachedOfferIds === batch.legs.length ? "accepted" : "confirmation-unknown";
      if (attachedOfferIds !== batch.legs.length) {
        batch.lastError = "A exchange aceitou o lote sem identificar todas as ofertas; acompanhamento mantido até conferência manual";
      }
      batch.acceptedAt = Date.now();
      batch.mutation = {
        ...batch.mutation,
        phase: attachedOfferIds === batch.legs.length ? "accepted" : "confirmation-unknown",
        acceptedAt: batch.acceptedAt
      };
      const accepted = await patchPersistedBatch(
        batchId,
        () => batch,
        batch.revision,
        { lastOrder: `${candidate.eventName} · ${marketLabel(candidate.kind, candidate.line)} · USD ${money(batch.totalStake)}` }
      );
      if (accepted?.batch) batch = accepted.batch;
      batches[batchId] = batch;
      entryMutationBatchIds.delete(batchId);
      await releaseSharedMatchbookOrderLock(sharedOrderLock);
      sharedOrderLockReleased = true;
      scheduleCorrection(config, FAST_RECONCILE_INITIAL_DELAY_MS);
      await upsertEntry(entryFromBatch(batch, `Aguardando ${batch.legs.length} backs`));

      committedThisCycle = roundMoney(committedThisCycle + batch.totalStake);
      balance = executableBalanceForCycle(
        cycleReferenceBalance,
        observedBalance,
        committedThisCycle
      );
      placedCount++;

      void notify(
        `${config.appName} · entrada enviada`,
        `${candidate.eventName} · ${marketLabel(candidate.kind, candidate.line)} · USD ${money(batch.totalStake)} · lucro líquido USD ${money(batch.netProfit)}`,
        "sent"
      );
      } finally {
        entryMutationBatchIds.delete(batchId);
      }
      } finally {
        if (!sharedOrderLockReleased) await releaseSharedMatchbookOrderLock(sharedOrderLock);
      }
    }

    if (placedCount > 0) await delay(400);
    const closingBalance = placedCount > 0
      ? await cachedBalance(config, session.token, true).catch(() => -1)
      : observedBalance;
    if (closingBalance >= 0) observedBalance = closingBalance;
    await chrome.storage.local.set({ surebetOpportunities: serializedOpportunities });
    const durationMs = Date.now() - startedAt;
    const queueAfterRead = summarizeLiquidityQueue(
      known.eligible,
      liquidityQueueState,
      Date.now()
    );
    const pendingAfterCycle = (await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches;
    const readStats = summarizeBookReads(bookReads);
    noteCycleRateLimit(readStats.http429);
    const message = settings.enabled
      ? `${config.label} ativa · fila e confirmação somente L1`
      : "Auto desligado · monitoramento sem notificações";
    await setStatus({
      message,
      lastError: successScanLastError(readStats.http429),
      lastRejection,
      lastScanAt: Date.now(),
      trigger,
      durationMs,
      events: catalog.events.length,
      pages: catalog.pages,
      catalogAgeMs: Date.now() - catalog.refreshedAt,
      hotEvents: queueAfterRead.fastCount,
      hotEventsRead: queuePlan.fastItems.length,
      coldEventsRead: queuePlan.initialItems.length + queuePlan.mediumItems.length + queuePlan.slowItems.length,
      preliveEvents: known.eligible.length,
      booksRead: bookReads.length,
      booksFailed: readStats.booksFailed,
      http429: readStats.http429,
      quoteSource: "exchange-api",
      liquidityFastEvents: queueAfterRead.fastCount,
      liquidityFastRead: queuePlan.fastItems.length,
      liquidityMediumEvents: queueAfterRead.mediumCount,
      liquidityMediumRead: queuePlan.mediumItems.length,
      liquiditySlowEvents: queueAfterRead.slowCount,
      liquiditySlowRead: queuePlan.slowItems.length,
      liquidityInitialPending: queueAfterRead.initialCount,
      liquidityInitialRead: queuePlan.initialItems.length,
      markets,
      opportunities: opportunities.length,
      placed: placedCount,
      pending: countPendingOriginalBatches(pendingAfterCycle),
      balance: observedBalance,
      balanceVia: lastBalanceVia,
      balanceReadAt: observedBalance >= 0 ? Date.now() : 0,
      scanning: false
    });
    nextContinuousDelayMs = rateLimitedScanDelay(nextLiquidityQueueDelay(
      known.eligible,
      config,
      liquidityQueueState,
      Date.now()
    ));
    cycleSucceeded = true;
    return { events: catalog.events.length, markets, opportunities: opportunities.length, placedCount };
  } catch (error) {
    const header = await readCurrentMatchbookHeaderBalance();
    if (header?.ok) {
      observedBalance = header.balance;
      lastBalanceVia = header.via;
    }
    await setStatus({
      message: "Falha no ciclo",
      lastError: errorMessage(error),
      lastRejection,
      lastScanAt: Date.now(),
      trigger,
      durationMs: Date.now() - startedAt,
      balance: observedBalance,
      balanceVia: lastBalanceVia,
      balanceReadAt: observedBalance >= 0 ? Date.now() : 0,
      scanning: false
    });
    return { error: errorMessage(error) };
  } finally {
    running = false;
    scheduleContinuous(config, cycleSucceeded ? nextContinuousDelayMs : config.scanIntervalMs);
  }
}

function sanitizeSettings(raw) {
  return {
    enabled: Boolean(raw.enabled),
    prelive: true,
    soundAlerts: raw.soundAlerts !== false,
    ...FIXED_OPERATIONAL_SETTINGS,
    minRoi: 0,
    commission: currentCommissionPct
  };
}

function minimumAllowedRoi() {
  // O piso é sempre ROI líquido estritamente positivo. Valor antigo de
  // modo de teste ou minRoi negativo no storage não altera o motor.
  return 0;
}

function roiMeetsEntryFloor(roi) {
  return Number(roi) > 0;
}

async function setStatus(next) {
  return withStatusStorageLock(async () => {
    const current = await chrome.storage.local.get({ surebetStatus: {} });
    const status = { ...current.surebetStatus, ...next };
    await chrome.storage.local.set({ surebetStatus: status });
    for (const tab of await matchbookTabs()) {
      try { await chrome.tabs.sendMessage(tab.id, { type: "SMB_STATUS", status }); } catch { /* painel pode estar ausente */ }
    }
    return status;
  });
}

async function publishFreshHeaderBalance(config, force = false) {
  const now = Date.now();
  if (!force && now - lastBalancePublishAt < HEADER_BALANCE_MIN_INTERVAL_MS) return balanceRefreshPromise;
  if (balanceRefreshPromise) return balanceRefreshPromise;
  lastBalancePublishAt = now;
  balanceRefreshPromise = (async () => {
    const header = await readCurrentMatchbookHeaderBalance();
    if (!header?.ok) return null;
    const readAt = Date.now();
    lastBalanceVia = header.via;
    await chrome.storage.local.set({
      matchbookBalance: header.balance,
      matchbookBalanceAt: readAt,
      matchbookBalanceVia: header.via
    });
    await setStatus({
      balance: header.balance,
      balanceVia: header.via,
      balanceReadAt: readAt
    });
    return header.balance;
  })().catch(() => null).finally(() => {
    balanceRefreshPromise = null;
  });
  return balanceRefreshPromise;
}

function executableBalanceForCycle(referenceBalance, currentBalance, committed) {
  const reference = Number(referenceBalance);
  const current = Number(currentBalance);
  const reserved = Math.max(0, Number(committed) || 0);
  if (!(current >= 0)) return -1;
  if (!(reference >= 0) || reserved <= 0) return roundMoney(current);
  const reflected = Math.min(reserved, Math.max(0, reference - current));
  return Math.max(0, roundMoney(current - (reserved - reflected)));
}

function validBatch(batch) {
  return Boolean(
    batch && batch.key && batch.eventId && batch.marketId &&
    Array.isArray(batch.legs) && [2, 3].includes(batch.legs.length)
  );
}

function normalizeBatches(raw) {
  const normalized = {};
  for (const [id, batch] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    if (!validBatch(batch)) continue;
    normalized[id] = { ...batch, stateKey: batchStateKey(batch) };
  }
  return normalized;
}

function originalLegFullyMatched(leg) {
  if (!leg) return false;
  const remaining = Number(leg.remainingStake);
  if (Number.isFinite(remaining) && remaining > 0.009) return false;
  const offerState = String(leg.offerState || "");
  if (offerState === "matched") return true;
  // Depois que uma oferta exata foi observada, somente `matched` encerra a
  // perna. Estados abertos, parciais, cancelados ou desconhecidos continuam
  // pendentes mesmo que um acumulado persistido tenha alcançado a stake.
  if (offerState) return false;
  if (leg.matched === true) return true;
  const requested = Number(leg.stake || 0);
  const matched = Number(leg.matchedStake || 0);
  return requested > 0 && matched + 0.009 >= requested;
}

function batchHasUnmatchedOriginalLeg(batch) {
  const legs = Array.isArray(batch?.legs) ? batch.legs : [];
  if (validFinalBaseFills(batch)) return false;
  // Um finalReview legado sem as identidades das três ofertas próprias não é
  // prova de 3/3. Mantém o lote pendente até o GET exato reconstruir o estado.
  if (hasLegacyFinalReview(batch)) return true;
  return legs.length > 0 && legs.some((leg) => !originalLegFullyMatched(leg));
}

function countPendingOriginalBatches(raw) {
  return Object.values(normalizeBatches(raw)).filter(batchHasUnmatchedOriginalLeg).length;
}

function batchReconciliationDue(batch, nowMs = Date.now()) {
  if (!batch) return false;
  const legacyRetryAt = Number(batch?.legacyFinalCleanup?.nextAttemptAt || 0);
  if (hasLegacyFinalReview(batch) && legacyRetryAt > Number(nowMs)) return false;
  return true;
}

function nextBatchReconciliationDelay(batches, nowMs = Date.now()) {
  const values = Object.values(batches || {});
  if (!values.length) return FAST_RECONCILE_INTERVAL_MS;
  let delay = 30_000;
  for (const batch of values) {
    if (batchReconciliationDue(batch, nowMs)) return FAST_RECONCILE_INTERVAL_MS;
    const dueAt = Number(batch?.legacyFinalCleanup?.nextAttemptAt || nowMs + delay);
    if (dueAt > nowMs) delay = Math.min(delay, Math.max(1_000, dueAt - nowMs));
  }
  return Math.max(1_000, delay);
}

function batchStateKey(batch) {
  if (batch?.stateKey) return String(batch.stateKey);
  const rawLine = batch?.line;
  const line = rawLine !== null && rawLine !== undefined && rawLine !== "" && Number.isFinite(Number(rawLine))
    ? Number(rawLine).toFixed(2)
    : "";
  return `${textId(batch?.eventId)}:${textId(batch?.marketId)}:${String(batch?.kind || "match-odds")}:${line}`;
}

function normalizeBookGuards(_raw) {
  // Compatibilidade de storage: versões antigas gravavam guards por mercado.
  // Desde a v2.0.5, ignora e remove todos eles para nunca bloquear uma nova entrada.
  return {};
}

async function matchbookTabs() {
  try {
    // Alguns perfis Chromium/Anty não aplicam corretamente o filtro `url`
    // em chrome.tabs.query para extensões carregadas sem compactação. Consulta
    // ampla + validação do hostname mantém a descoberta determinística.
    const tabs = await chrome.tabs.query({});
    return tabs.filter((tab) => {
      if (!Number.isInteger(tab.id)) return false;
      try {
        return /(^|\.)ticklay\.com$/i.test(new URL(tab.url || "").hostname);
      } catch {
        return false;
      }
    });
  } catch {
    return [];
  }
}

class ApiError extends Error {
  constructor(message, status = 0, definite = true) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.definite = definite;
  }
}

function mutationHttpFailureIsDefinite(status) {
  const code = Number(status || 0);
  // Timeout/rate-limit e falhas do servidor podem chegar depois de a exchange
  // ter aceitado a mutação. Nesses casos o único caminho seguro é reconciliar
  // por GET usando o mesmo WAL/customer-ref, nunca repetir automaticamente.
  return code > 0 && code < 500 && ![408, 409, 425, 429].includes(code);
}

async function readMatchbookSessionToken(_config) {
  // Ticklay autentica pelo cookie same-origin mantido pelo próprio site.
  // Não copia nem persiste credenciais; as requisições usam credentials: include.
  return "";
}

async function directRequest(url, token, options = {}) {
  const sessionToken = token || "";
  const method = options.method || "GET";
  const headers = {
    Accept: "application/json",
    "Cache-Control": "no-cache",
    Origin: "https://ticklay.com",
    Referer: "https://ticklay.com/",
    ...(options.headers || {}),
    ...(options.body ? { "Content-Type": "application/json" } : {})
  };
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      method,
      headers,
      body: options.body,
      credentials: "include",
      cache: "no-store",
      signal: controller.signal
    });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
    const publicExchangeRead = /(?:^|\.)exchange-api\.ticklay\.com\b/i.test(url);
    if (response.status === 401 && self.SUREBET_TICKLAY_CONFIG && !options._authRetried && !publicExchangeRead) {
      try {
        const refresh = await fetch("https://ticklay.com/api/ticklay/auth/refresh", {
          method: "POST",
          headers: { Accept: "application/json", Origin: "https://ticklay.com", Referer: "https://ticklay.com/" },
          credentials: "include",
          cache: "no-store"
        });
        if (refresh.ok) return directRequest(url, token, { ...options, _authRetried: true });
      } catch {
        // Preserva o erro real da chamada original.
      }
    }
    if (!response.ok) {
      const httpError = new ApiError(
        apiError(body, response.status),
        response.status,
        /^(GET|HEAD)$/i.test(method) ? true : mutationHttpFailureIsDefinite(response.status)
      );
      httpError.retryAfter = response.headers?.get?.("Retry-After") || "";
      httpError.retryAfterMs = parseRetryAfterMs(httpError.retryAfter);
      throw httpError;
    }
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const reason = error?.name === "AbortError" ? "tempo limite de rede" : errorMessage(error);
    throw new ApiError(`Falha de rede: ${reason}`, 0, false);
  } finally {
    clearTimeout(timeout);
  }
}

async function executePageRequestInFrame(frame, url, method, rawBody = "", dispatchWindow = null, extraHeaders = null) {
  const notBefore = Number(dispatchWindow?.notBefore || 0);
  const notAfter = Number(dispatchWindow?.notAfter || 0);
  const results = await chrome.scripting.executeScript({
    target: { tabId: frame.tabId, frameIds: [frame.frameId] },
    world: "MAIN",
    func: async (requestUrl, requestMethod, requestBody, timeoutMs, earliestDispatchAt, latestDispatchAt, requestHeaders) => {
      // Este é o ponto imediatamente anterior ao fetch real. Assim, atrasos na
      // fila do worker/injeção não conseguem atravessar silenciosamente T-2,
      // T-1 ou o início da partida depois que o último gate foi aprovado.
      const dispatchAt = Date.now();
      if (earliestDispatchAt > 0 && dispatchAt < earliestDispatchAt) {
        return {
          reached: true,
          blocked: true,
          error: "Mutação bloqueada antes da janela operacional"
        };
      }
      if (latestDispatchAt > 0 && dispatchAt >= latestDispatchAt) {
        return {
          reached: true,
          blocked: true,
          error: "Mutação bloqueada após o limite operacional"
        };
      }
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(requestUrl, {
          method: requestMethod,
          credentials: "include",
          cache: "no-store",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...(requestBody ? { "Content-Type": "application/json" } : {}),
            ...(requestHeaders && typeof requestHeaders === "object" ? requestHeaders : {})
          },
          body: requestBody || undefined,
          signal: controller.signal
        });
        const text = await response.text();
        let body = null;
        try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
        return {
          reached: true,
          ok: response.ok,
          status: response.status,
          body,
          retryAfter: response.headers?.get?.("Retry-After") || ""
        };
      } catch (error) {
        return { reached: false, error: String(error?.message || error) };
      } finally {
        clearTimeout(timeout);
      }
    },
    args: [url, method, rawBody, REQUEST_TIMEOUT_MS, notBefore, notAfter, extraHeaders]
  });
  return results[0]?.result || { reached: false, error: "frame sem resposta" };
}

function sameExecutionFrame(left, right) {
  return Number(left?.tabId) === Number(right?.tabId) && Number(left?.frameId) === Number(right?.frameId);
}

async function pageRequest(url, options = {}) {
  const method = options.method || "GET";
  const isMutation = !/^(GET|HEAD)$/i.test(method);
  const preferredFrame = options.executionFrame || executionFrameCache;
  const attempted = new Set();
  let lastFrameError = "";

  const tryFrame = async (frame) => {
    if (!Number.isInteger(frame?.tabId) || !Number.isInteger(frame?.frameId)) return null;
    attempted.add(`${frame.tabId}:${frame.frameId}`);
    try {
      const result = await executePageRequestInFrame(
        frame,
        url,
        method,
        options.body || "",
        options.dispatchWindow || null,
        options.headers || null
      );
      if (result?.blocked) {
        const blocked = new ApiError(result.error || "Mutação fora da janela operacional", 0, true);
        blocked.dispatchBlocked = true;
        throw blocked;
      }
      if (!result?.reached) {
        lastFrameError = result?.error || "frame sem resposta";
        if (isMutation) {
          throw new ApiError(
            `Não foi possível confirmar o envio: ${result?.error || "falha no frame Matchbook"}`,
            0,
            false
          );
        }
        return null;
      }
      executionFrameCache = { tabId: frame.tabId, frameId: frame.frameId };
      if (!result.ok && result.status === 401 && !options._authRetried && !isMutation) {
        const refreshUrl = new URL("/api/ticklay/auth/refresh", url).href;
        try {
          await pageRequest(refreshUrl, {
            method: "POST",
            body: "{}",
            headers: { "Content-Type": "application/json" },
            executionFrame: frame,
            _authRetried: true
          });
          return await pageRequest(url, { ...options, _authRetried: true, executionFrame: frame });
        } catch {
          // Mantém o HTTP 401 original abaixo para o diagnóstico do painel.
        }
      }
      if (!result.ok) {
        const httpError = new ApiError(
          apiError(result.body, result.status),
          result.status,
          isMutation ? mutationHttpFailureIsDefinite(result.status) : true
        );
        httpError.retryAfter = result.retryAfter || "";
        httpError.retryAfterMs = parseRetryAfterMs(result.retryAfter);
        throw httpError;
      }
      return { status: result.status, body: result.body };
    } catch (error) {
      lastFrameError = errorMessage(error);
      if (sameExecutionFrame(executionFrameCache, frame)) executionFrameCache = null;
      if (error instanceof ApiError) throw error;
      if (isMutation) throw new ApiError(`Envio sem confirmação: ${errorMessage(error)}`, 0, false);
      return null;
    }
  };

  if (preferredFrame) {
    const preferredResult = await tryFrame(preferredFrame);
    if (preferredResult) return preferredResult;
  }

  const tabs = await matchbookTabs();
  for (const tab of tabs) {
    // O Matchbook.com internacional executa a exchange no documento principal.
    // Tentar o frame 0 primeiro evita depender da enumeração de frames do Anty.
    if (!attempted.has(`${tab.id}:0`)) {
      const mainFrame = { tabId: tab.id, frameId: 0 };
      const result = await tryFrame(mainFrame);
      if (result) return result;
    }
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      const frames = probe
        .filter((entry) => /ticklay\.com/i.test(entry.result?.href || ""))
        .sort((a, b) => frameScore(a.result?.href) - frameScore(b.result?.href));
      for (const entry of frames) {
        const frame = { tabId: tab.id, frameId: entry.frameId };
        if (!Number.isInteger(frame.frameId) || attempted.has(`${frame.tabId}:${frame.frameId}`)) continue;
        const result = await tryFrame(frame);
        if (result) return result;
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (isMutation) throw new ApiError(`Envio sem confirmação: ${errorMessage(error)}`, 0, false);
    }
  }
  throw new ApiError(
    `Nenhuma aba Ticklay disponível para a sessão da exchange (abas=${tabs.length}`
      + `${lastFrameError ? `; ${lastFrameError}` : ""})`,
    0,
    false
  );
}

async function readFinalEntryBookOnce(config, executionFrame, eventId, kind, marketId) {
  if (config.ticklay) {
    const event = eventRoot(await getJson(
      config,
      "",
      `/events/${encodeURIComponent(eventId)}?priceDepth=${ENTRY_CONFIRMATION_PRICE_DEPTH}&marketIds=${encodeURIComponent(marketId)}`
    ));
    const quote = extractMarketQuote(event, kind, false);
    if (!quote || textId(quote.marketId) !== textId(marketId)) {
      throw new ApiError("Mercado exato indisponível na verificação final da L1", 0, true);
    }
    return { event, quote, quoteReadAt: Date.now() };
  }
  if (!eventId || !marketId || !Number.isInteger(executionFrame?.tabId) || !Number.isInteger(executionFrame?.frameId)) {
    throw new ApiError("Frame ou mercado ausente para a verificação final da L1", 0, true);
  }
  const url = `${config.api}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=${ENTRY_CONFIRMATION_PRICE_DEPTH}&market-ids=${encodeURIComponent(marketId)}`;
  const response = await executePageRequestInFrame(executionFrame, url, "GET");
  if (!response?.reached) {
    throw new ApiError(`Verificação final da L1 sem resposta: ${response?.error || "falha no frame Matchbook"}`, 0, true);
  }
  if (!response.ok) throw new ApiError(apiError(response.body, response.status), response.status, true);
  executionFrameCache = { tabId: executionFrame.tabId, frameId: executionFrame.frameId };
  const event = eventRoot(response.body);
  const quote = extractMarketQuote(event, kind, false);
  if (!quote || textId(quote.marketId) !== textId(marketId)) {
    throw new ApiError("Mercado exato indisponível na verificação final da L1", 0, true);
  }
  return { event, quote, quoteReadAt: Date.now() };
}

function frameScore(href) {
  const value = String(href || "");
  return (/mexchange\./i.test(value) ? 0 : 4) + (/\/exchange|\/b\//i.test(value) ? 0 : 1);
}

async function findMatchbookExecutionFrame() {
  if (executionFrameCache) {
    try {
      const checked = await chrome.scripting.executeScript({
        target: {
          tabId: executionFrameCache.tabId,
          frameIds: [executionFrameCache.frameId]
        },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      if (/ticklay\.com/i.test(checked[0]?.result?.href || "")) {
        return { ...executionFrameCache };
      }
    } catch {
      executionFrameCache = null;
    }
  }
  const tabs = await matchbookTabs();
  const activeTab = tabs.find((tab) => tab.active) || tabs[0];
  if (activeTab) {
    executionFrameCache = { tabId: activeTab.id, frameId: 0 };
    return { ...executionFrameCache };
  }
  for (const tab of tabs) {
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      const frame = probe
        .filter((entry) => /ticklay\.com/i.test(entry.result?.href || ""))
        .sort((left, right) => frameScore(left.result?.href) - frameScore(right.result?.href))[0];
      if (Number.isInteger(frame?.frameId)) {
        executionFrameCache = { tabId: tab.id, frameId: frame.frameId };
        return { ...executionFrameCache };
      }
    } catch {
      // Tenta a próxima aba oficial.
    }
  }
  return null;
}

async function acquireSharedMatchbookOrderLock(config) {
  const frame = await findMatchbookExecutionFrame();
  if (!frame) return null;
  const owner = `${config.product}:${Date.now()}:${crypto.randomUUID?.() || Math.random()}`;
  const started = await chrome.scripting.executeScript({
    target: { tabId: frame.tabId, frameIds: [frame.frameId] },
    world: "MAIN",
    func: (lockName, ownerId, ttlMs) => {
      if (!navigator.locks?.request) return { supported: false, status: "unsupported" };
      const bag = globalThis.__tips3x3MatchbookOrderLocks ||= {};
      bag[ownerId] = { status: "waiting" };
      void navigator.locks.request(lockName, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          bag[ownerId] = { status: "busy" };
          return;
        }
        let release;
        const released = new Promise((resolve) => { release = resolve; });
        bag[ownerId] = { status: "acquired", release };
        await Promise.race([
          released,
          new Promise((resolve) => setTimeout(resolve, ttlMs))
        ]);
        delete bag[ownerId];
      }).catch((error) => {
        bag[ownerId] = { status: "error", error: String(error?.message || error) };
      });
      return { supported: true, status: "waiting" };
    },
    args: [SHARED_ORDER_LOCK_NAME, owner, SHARED_ORDER_LOCK_TTL_MS]
  });
  if (!started[0]?.result?.supported) {
    // Sem Web Locks no perfil, a aba Ticklay ainda autentica o POST same-origin.
    return { ...frame, owner, acquiredAt: Date.now(), virtual: true };
  }

  const deadline = Date.now() + 750;
  while (Date.now() < deadline) {
    const checked = await chrome.scripting.executeScript({
      target: { tabId: frame.tabId, frameIds: [frame.frameId] },
      world: "MAIN",
      func: (ownerId) => globalThis.__tips3x3MatchbookOrderLocks?.[ownerId]?.status || "missing",
      args: [owner]
    }).catch(() => []);
    const status = checked[0]?.result;
    if (status === "acquired") return { ...frame, owner, acquiredAt: Date.now() };
    if (["busy", "error", "missing"].includes(status)) break;
    await delay(25);
  }
  await releaseSharedMatchbookOrderLock({ ...frame, owner });
  return null;
}

async function sharedMatchbookOrderLockHeld(lock) {
  if (lock?.virtual && Number.isInteger(lock.tabId) && Number.isInteger(lock.frameId)) return true;
  if (!lock?.owner || !Number.isInteger(lock.tabId) || !Number.isInteger(lock.frameId)) return false;
  const checked = await chrome.scripting.executeScript({
    target: { tabId: lock.tabId, frameIds: [lock.frameId] },
    world: "MAIN",
    func: (ownerId) => globalThis.__tips3x3MatchbookOrderLocks?.[ownerId]?.status || "missing",
    args: [lock.owner]
  }).catch(() => []);
  return checked[0]?.result === "acquired";
}

async function releaseSharedMatchbookOrderLock(lock) {
  if (!lock?.owner || !Number.isInteger(lock.tabId) || !Number.isInteger(lock.frameId)) return;
  await chrome.scripting.executeScript({
    target: { tabId: lock.tabId, frameIds: [lock.frameId] },
    world: "MAIN",
    func: (ownerId) => {
      const bag = globalThis.__tips3x3MatchbookOrderLocks;
      const state = bag?.[ownerId];
      if (typeof state?.release === "function") state.release();
      if (bag && state?.status !== "acquired") delete bag[ownerId];
    },
    args: [lock.owner]
  }).catch(() => undefined);
}

function isTicklayMarketRead(pathOrUrl) {
  const value = String(pathOrUrl || "");
  if (/\/offers(?:\/|\?|$)/i.test(value)) return false;
  return /(?:^|\/)events(?:\?|\/|$)/i.test(value);
}

function ticklayExchangeApiBase(config) {
  return String(config?.exchangeApi || "https://exchange-api.ticklay.com/api").replace(/\/$/, "");
}

function endpointUrl(config, pathOrUrl) {
  const raw = String(pathOrUrl || "");
  if (config.ticklay && isTicklayMarketRead(raw)) {
    const base = ticklayExchangeApiBase(config);
    if (/^https?:/i.test(raw)) {
      try {
        const parsed = new URL(raw);
        const marketPath = parsed.pathname.replace(/^\/api(?:\/ticklay)?/i, "") || "/";
        return `${base}${marketPath.startsWith("/") ? marketPath : `/${marketPath}`}${parsed.search}`;
      } catch {
        return raw;
      }
    }
    return `${base}${raw.startsWith("/") ? raw : `/${raw}`}`;
  }
  if (/^https?:/i.test(pathOrUrl)) return pathOrUrl;
  const path = raw;
  if (config.ticklay) return `${config.api}${path.startsWith("/") ? path : `/${path}`}`;
  const offersApi = config.offersApi || `${config.api}/v2`;
  if (/^\/offers(?:\/|\?|$)/i.test(path)) return `${offersApi}${path}`;
  if (path === "/account/info") return `${config.api}/account`;
  return `${config.api}${path}`;
}

async function getJson(config, token, pathOrUrl, dependencies = {}) {
  const url = endpointUrl(config, pathOrUrl);
  const officialMatchbookApi = Boolean(config.ticklay);
  const marketRead = officialMatchbookApi && isTicklayMarketRead(pathOrUrl);
  const requestPage = dependencies.pageRequest || ((requestUrl) => pageRequest(requestUrl));
  const requestDirect = dependencies.directRequest || ((requestUrl, requestToken) => directRequest(requestUrl, requestToken));
  const wait = dependencies.delay || delay;
  const now = dependencies.now || Date.now;
  let lastError = null;

  const tryDirect = async () => {
    const body = normalizeTicklayBody(pathOrUrl, (await requestDirect(url, token)).body);
    preferredJsonChannel = "direct";
    return body;
  };
  const tryPage = async () => {
    const body = normalizeTicklayBody(pathOrUrl, (await requestPage(url)).body);
    preferredJsonChannel = "page";
    return body;
  };
  const runPreferred = async () => {
    if (officialMatchbookApi) {
      // Catálogo, cotação e liquidez saem só da API pública. Sem fallback
      // para ticklay.com/api/ticklay/events nem para o DOM da aba.
      if (marketRead) {
        if (!/exchange-api\.ticklay\.com/i.test(url)) {
          throw new ApiError("Leitura de mercado Ticklay recusada fora da API pública", 0, true);
        }
        return tryDirect();
      }
      // Conta, saldo e ofertas autenticadas continuam no contexto da página.
      return tryPage();
    }
    if (preferredJsonChannel === "page") {
      try {
        return await tryPage();
      } catch (pageError) {
        lastError = pageError;
        return tryDirect();
      }
    }
    try {
      return await tryDirect();
    } catch (directError) {
      lastError = directError;
      return tryPage();
    }
  };

  let attempts = GET_JSON_ATTEMPTS;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await runPreferred();
    } catch (error) {
      lastError = error;
      if (Number(error?.status) === 429) {
        noteTicklayRateLimit(error, now());
        attempts = GET_JSON_429_ATTEMPTS;
      }
      if (attempt + 1 < attempts) await wait(retryWaitMsForError(error, attempt, now()));
    }
  }
  if (lastError && pathOrUrl) {
    const suffix = ` [endpoint ${String(pathOrUrl).slice(0, 180)}]`;
    if (!String(lastError.message || lastError).includes("[endpoint ")) {
      lastError.message = `${lastError.message || lastError}${suffix}`;
    }
  }
  throw lastError || new Error("Falha ao consultar o Ticklay");
}

function normalizeAccountCommission(value, fallback = DEFAULT_COMMISSION_PCT) {
  let commission = Number(value);
  if (commission > 0 && commission < 0.1) commission *= 100;
  return Number.isFinite(commission) && commission >= 0 && commission <= 25
    ? Math.round(commission * 1_000) / 1_000
    : fallback;
}

function authenticatedAccountInfo(info) {
  const accountId = String(
    info?.accountId
      ?? info?.["account-id"]
      ?? info?.customerId
      ?? info?.["customer-id"]
      ?? info?.id
      ?? info?.account?.accountId
      ?? info?.account?.["account-id"]
      ?? info?.account?.id
      ?? ""
  ).trim();
  return Boolean(accountId && accountId !== "0" && accountId.toLowerCase() !== "null");
}

async function readMatchbookAccount(config) {
  const sessionToken = await readMatchbookSessionToken(config);
  let info;
  try {
    info = await getJson(config, sessionToken, "/account");
  } catch (error) {
    if (Number(error?.status) === 401) {
      if (config.ticklay) throw new Error("Sessão Ticklay não autenticada ou expirada");
      throw new Error(sessionToken
        ? "Sessão Matchbook rejeitada pela API (HTTP 401)"
        : "Cookie session-token do Matchbook não encontrado");
    }
    throw error;
  }
  if (!authenticatedAccountInfo(info)) {
    throw new Error("Ticklay desconectado: entre na exchange no mesmo navegador");
  }
  return {
    accountId: String(
      info.accountId
        ?? info["account-id"]
        ?? info.customerId
        ?? info["customer-id"]
        ?? info.id
        ?? info.account?.accountId
        ?? info.account?.["account-id"]
        ?? info.account?.id
    ),
    commission: normalizeAccountCommission(
      info.commissionPercentage ?? info["commission-percentage"] ?? info.commission
    )
  };
}

function ticklayPlacementFromResponse(offer, body) {
  const intent = body?.intent;
  if (intent && typeof intent === "object") {
    const state = String(intent.state || "");
    const ids = Array.isArray(intent.offerIds)
      ? intent.offerIds.map((id) => textId(id)).filter(Boolean)
      : [];
    if (state === "rejected") {
      return {
        ok: false,
        definite: true,
        reason: textId(body?.message) || "Aposta recusada pela exchange."
      };
    }
    if ((state === "submitted" || state === "matched") && ids.length) {
      return { ok: true, offers: ids.map((id) => ({ ...offer, id })) };
    }
    return {
      ok: false,
      definite: false,
      reason: "Envio recebido sem confirmação. Confira as apostas abertas antes de outra ordem."
    };
  }
  const listed = Array.isArray(body?.offers)
    ? body.offers
    : body?.offerId || body?.id ? [{ id: body.offerId || body.id }] : [];
  const placed = listed
    .map((created) => ({ ...offer, ...created, id: textId(created?.id || created?.offerId) }))
    .filter((created) => created.id);
  if (placed.length) return { ok: true, offers: placed };
  return { ok: false, definite: false, reason: "A exchange não confirmou a ordem enviada." };
}

async function postOffersOnce(config, token, payload, executionFrame = null, dispatchWindow = null) {
  const url = endpointUrl(config, "/offers");
  if (config.ticklay) {
    const offers = payload?.offers || [];
    if (!offers.length) {
      throw new ApiError("Nenhuma ordem Ticklay foi montada para o POST.", 0, true);
    }
    const submitted = [];
    for (const [index, offer] of offers.entries()) {
      const intent = crypto.randomUUID?.()
        || `${textId(payload?.["customer-ref"] || payload?.customerRef || "surebet")}-${index}-${Date.now()}`;
      // Mesmo POST do envio do site: uma ordem por vez, same-origin, com a sessão da página.
      // Só conta como enviada se a exchange confirmar submitted ou matched.
      const result = await pageRequest(url, {
        method: "POST",
        body: JSON.stringify(offer),
        headers: { "x-ticklay-intent": intent, "x-ticklay-source": "surebet-ticklay" },
        executionFrame,
        dispatchWindow
      });
      const placement = ticklayPlacementFromResponse(offer, result.body);
      if (!placement.ok) {
        throw new ApiError(placement.reason, placement.definite ? 422 : 0, placement.definite);
      }
      submitted.push(...placement.offers);
    }
    return { status: 200, body: { offers: submitted } };
  }
  return directRequest(url, token, {
    method: "POST",
    body: JSON.stringify(payload),
    executionFrame,
    dispatchWindow
  });
}

async function updateOfferOnce(config, token, payload, dispatchWindow = null) {
  const url = endpointUrl(config, "/offers");
  if (config.ticklay) {
    const updated = [];
    for (const offer of payload?.offers || []) {
      if (offer.id) await deleteOffersOnce(config, token, [offer.id]);
      const result = await postOffersOnce(config, token, {
        offers: [{
          eventId: offer.eventId,
          marketId: offer.marketId,
          runnerId: offer.runnerId,
          side: offer.side || "back",
          odds: offer["new-odds"],
          stake: offer["new-stake"],
          keepInPlay: false
        }]
      }, null, dispatchWindow);
      updated.push(...(result.body?.offers || []));
    }
    return { status: 200, body: { offers: updated } };
  }
  return directRequest(url, token, { method: "PUT", body: JSON.stringify(payload), dispatchWindow });
}

function buildMatchbookUpdatePayload(updates) {
  if (self.SUREBET_TICKLAY_CONFIG) {
    return {
      offers: (updates || []).map((plan) => ({
        id: offerId(plan.exact) || betId(plan.exact),
        eventId: eventIdOf(plan.exact),
        marketId: marketIdOf(plan.exact),
        runnerId: runnerIdOf(plan.exact),
        side: plan.exact?.side || "back",
        "new-odds": plan.newOdds,
        "new-stake": plan.newStake
      }))
    };
  }
  return {
    offers: (updates || []).map((plan) => ({
      id: offerId(plan.exact) || betId(plan.exact),
      "current-odds": plan.currentOdds,
      "new-odds": plan.newOdds,
      "current-stake": plan.currentStake,
      "new-stake": plan.newStake
    }))
  };
}

async function deleteOffersOnce(config, token, offerIds, deps = {}) {
  const request = deps.pageRequest || ((url, options) => (
    config.ticklay ? pageRequest(url, options) : directRequest(url, token, options)
  ));
  const ids = [...new Set((offerIds || []).map((id) => String(id || "").trim()).filter(Boolean))];
  if (!ids.length) return { status: 200, body: {} };
  const query = new URLSearchParams(config.ticklay
    ? { offerIds: ids.join(",") }
    : { "offer-ids": ids.join(",") });
  try {
    // Contrato oficial Matchbook: cancelamento em lote por query string.
    return await request(endpointUrl(config, `/offers?${query}`), { method: "DELETE" });
  } catch (error) {
    if (error?.definite === false) throw error;
    if (Number(error?.status) === 404) return { status: 404, body: {}, gone: true };
    let lastError = null;
    for (const id of ids) {
      try {
        await request(endpointUrl(config, `/offers/${encodeURIComponent(id)}`), { method: "DELETE" });
      } catch (inner) {
        if (inner?.definite === false) throw inner;
        if (Number(inner?.status) === 404) continue;
        lastError = inner;
      }
    }
    if (lastError) throw lastError;
    return { status: 200, body: {}, gone: true };
  }
}

async function listAllEvents(config, token) {
  const pageSize = 100;
  const events = [];
  const seenEvents = new Set();
  const seenPages = new Set();
  let offset = 0;
  let pages = 0;
  const nowMs = Date.now();
  const { minStart, maxStart } = catalogWindow(nowMs);

  while (true) {
    const params = config.ticklay
      ? new URLSearchParams({
          offset: String(offset),
          perPage: String(pageSize),
          marketTypes: "MATCH_ODDS",
          sportIds: "1",
          search: "",
          sort: "start",
          marketsLimit: "10",
          after: new Date(minStart).toISOString(),
          before: new Date(maxStart).toISOString()
        })
      : new URLSearchParams({
          offset: String(offset),
          "per-page": String(pageSize),
          "sport-ids": "15",
          "sort-by": "start",
          "sort-direction": "asc",
          "en-market-names": "Match Odds",
          "market-types": "one_x_two",
          "odds-type": "DECIMAL"
        });
    // O endpoint brasileiro da Matchbook recebe os dois limites como Long em
    // epoch-seconds. Se a janela falhar, fecha o ciclo em vez de varrer jogos
    // fora das próximas 48 horas.
    if (!config.ticklay) {
      params.set("after", String(Math.floor(minStart / 1_000)));
      params.set("before", String(Math.floor(maxStart / 1_000)));
    }
    const body = await getJson(config, token, `/events?${params}`);
    const page = eventItems(body);
    if (!page.length) break;
    const fingerprint = page.map((event) => textId(event?.id) || "?").join("|");
    if (!fingerprint || seenPages.has(fingerprint)) break;
    seenPages.add(fingerprint);
    pages++;
    for (const event of page) {
      const id = textId(event?.id);
      if (!id || seenEvents.has(id) || event?.["in-running-flag"] || event?.inRunningFlag) continue;
      if (!eventInCatalogWindow(event, nowMs)) continue;
      seenEvents.add(id);
      events.push(event);
    }
    if (catalogPageEntirelyAfterHorizon(page, nowMs)) break;
    if (!pageHasMore(body, offset, page.length)) break;
    const nextOffset = offset + page.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return { events, pages };
}

function catalogWindow(nowMs = Date.now()) {
  return {
    minStart: Number(nowMs) + ENTRY_CUTOFF_LEAD_MS,
    maxStart: Number(nowMs) + CATALOG_HORIZON_MS
  };
}

function eventInCatalogWindow(event, nowMs = Date.now()) {
  const start = eventStartAt(event);
  if (!Number.isFinite(start)) return false;
  const { minStart, maxStart } = catalogWindow(nowMs);
  return start > minStart && start <= maxStart;
}

function catalogPageEntirelyAfterHorizon(page, nowMs = Date.now()) {
  const { maxStart } = catalogWindow(nowMs);
  let datedEvents = 0;
  for (const event of page || []) {
    const start = eventStartAt(event);
    if (!Number.isFinite(start)) continue;
    datedEvents += 1;
    if (start <= maxStart) return false;
  }
  return datedEvents > 0;
}

function quoteFreshEnough(candidate, nowMs = Date.now()) {
  const quoteReadAt = Number(candidate?.quoteReadAt || 0);
  return Boolean(candidate?.event)
    && Boolean(candidate?.quote)
    && Number(candidate.quoteDepth || 0) >= ENTRY_CONFIRMATION_PRICE_DEPTH
    && quoteReadAt > 0
    && nowMs - quoteReadAt <= QUOTE_REUSE_MAX_AGE_MS;
}

function eventItems(body) {
  if (Array.isArray(body)) return body;
  for (const value of [
    body?.events,
    body?.items,
    body?.results,
    body?.data,
    body?.data?.events,
    body?.data?.items,
    body?.data?.results
  ]) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function collectionValues(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") return Object.values(value);
  return [];
}

function runnerPriceList(runner) {
  if (Array.isArray(runner?.prices) && runner.prices.length) return runner.prices;
  const prices = [];
  for (const price of collectionValues(runner?.backPrices)) {
    prices.push(normalizeTicklayPrice(price, price?.side || "back"));
  }
  for (const price of collectionValues(runner?.layPrices)) {
    prices.push(normalizeTicklayPrice(price, price?.side || "lay"));
  }
  return prices;
}

function ticklayDateToIso(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return value;
  const match = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?/);
  if (match) {
    const [, day, month, year, hour, minute, second = "00"] = match;
    return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)).toISOString();
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

function normalizeTicklayPrice(price, side) {
  return {
    ...price,
    side,
    odds: Number(price?.decimalOdds ?? price?.odds ?? 0),
    "available-amount": Number(price?.availableAmount ?? price?.available_amount ?? price?.size ?? 0),
    "last-price-update-time": price?.lastUpdated ?? price?.lastUpdatedAt ?? ""
  };
}

function normalizeTicklayMarket(market) {
  const runners = collectionValues(market?.runners)
    .sort((left, right) => Number(left?.sortPriority || 0) - Number(right?.sortPriority || 0))
    .map((runner) => ({ ...runner, prices: runnerPriceList(runner) }));
  return {
    ...market,
    name: market?.name || (market?.marketType === "MATCH_ODDS" ? "Match Odds" : ""),
    runners
  };
}

function normalizeTicklayEvent(event) {
  const markets = collectionValues(event?.markets).map(normalizeTicklayMarket);
  const start = ticklayDateToIso(event?.start);
  return {
    ...event,
    start,
    markets,
    "in-running-flag": Boolean(event?.inRunningFlag),
    inRunningFlag: Boolean(event?.inRunningFlag),
    status: event?.status || (event?.inRunningFlag ? "live" : "open")
  };
}

function normalizeTicklayBody(path, body) {
  if (!path || !body || typeof body !== "object") return body;
  if (/\/events(?:\?|\/|$)/i.test(path)) {
    if (Array.isArray(body.events)) return { ...body, events: body.events.map(normalizeTicklayEvent) };
    if (body.event) return { ...body, event: normalizeTicklayEvent(body.event) };
    if (body.id && body.markets) return normalizeTicklayEvent(body);
  }
  return body;
}

function pageHasMore(body, offset, count) {
  const source = body?.pagination || body?.meta || body?.data?.pagination || body?.data?.meta || body || {};
  for (const key of ["has-more", "has_more", "hasMore"]) {
    if (Object.prototype.hasOwnProperty.call(source, key)) return Boolean(source[key]);
  }
  for (const key of ["next", "next-page", "next_page"]) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const value = source[key];
    return value !== null && value !== false && String(value) !== "";
  }
  for (const key of ["total-count", "total_count", "totalCount"]) {
    const total = Number(source[key]);
    if (Number.isFinite(total)) return offset + count < total;
  }
  // Nesta API o campo `total` pode significar apenas itens da página.
  // A única prova segura do final é a página vazia; fingerprint impede loops.
  return count > 0;
}

function inplayMapFromBody(body) {
  const map = new Map();
  const candidates = Array.isArray(body)
    ? [body]
    : [
        body?.events,
        body?.items,
        body?.results,
        body?.data,
        body?.data?.events,
        body?.data?.items,
        body?.data?.results
      ];
  const items = candidates.find(Array.isArray);
  if (!items) throw new Error("Resposta in-play sem lista reconhecível");
  for (const item of items) {
    const id = textId(item?.eventId || item?.["event-id"] || item?.id);
    if (id) map.set(id, item);
  }
  return map;
}

async function fetchInplayInfoStrict(config, token) {
  if (config.ticklay) {
    // O jumper Matchbook não existe no Ticklay (responde []). Usar o próprio
    // evento (inRunningFlag/timeline) evita gastar a janela de 500 ms da L1.
    return new Map();
  }
  const body = await getJson(config, token, `${config.site}/client/api/jumper/feedSports/inplay-info`);
  return inplayMapFromBody(body);
}

async function fetchInplayInfo(config, token) {
  try {
    return await fetchInplayInfoStrict(config, token);
  } catch {
    // O catálogo principal funciona sem o enriquecimento live.
    return new Map();
  }
}

function eventPhase(event, inplay) {
  const isLive = Boolean(
    event?.["in-running-flag"] || event?.inRunning || event?.in_running || event?.live || inplay
  );
  const status = String(
    inplay?.inPlayMatchStatus || inplay?.status || event?.status || event?.["match-status"] || ""
  );
  let foundMinute = extractMinute(inplay);
  if (foundMinute < 0) foundMinute = extractMinute(event);
  return { kind: isLive ? "live" : "prelive", minute: foundMinute, status };
}

function parseEventStart(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const millis = value < 10_000_000_000 ? value * 1_000 : value;
    return millis > 0 && Number.isFinite(millis) ? millis : Number.NaN;
  }
  const raw = String(value ?? "").trim();
  if (!raw) return Number.NaN;
  if (/^\d{10,13}$/.test(raw)) {
    const numeric = Number(raw);
    const millis = raw.length <= 10 ? numeric * 1_000 : numeric;
    return millis > 0 && Number.isFinite(millis) ? millis : Number.NaN;
  }
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const isoLocal = /^\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2})/.test(raw);
  if (!hasTimezone && !isoLocal) return Number.NaN;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function eventStartAt(event) {
  const market = Array.isArray(event?.markets) ? event.markets[0] : null;
  for (const value of [
    event?.start,
    event?.["start-time"],
    event?.startTime,
    event?.["starts-at"],
    event?.startsAt,
    event?.["scheduled-start"],
    event?.scheduledStart,
    market?.start
  ]) {
    const parsed = parseEventStart(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Number.NaN;
}

function eventCompetitionName(event) {
  const tagCollections = [
    event?.["meta-tags"],
    event?.metaTags,
    event?.meta_tags,
    event?.tags
  ].filter(Array.isArray);
  const tags = tagCollections.flat();
  const competitionTag = tags.find((tag) => {
    const type = normalize(tag?.type || tag?.["tag-type"] || tag?.tagType);
    return type === "competition";
  });
  const countryTag = tags.find((tag) => {
    const type = normalize(tag?.type || tag?.["tag-type"] || tag?.tagType);
    return type === "country";
  });
  const candidates = [
    competitionTag?.name,
    competitionTag?.title,
    event?.competition?.name,
    event?.competition?.title,
    event?.competition,
    event?.league?.name,
    event?.league?.title,
    event?.league,
    event?.tournament?.name,
    event?.tournament?.title,
    event?.tournament,
    event?.["competition-name"],
    event?.competitionName
  ];
  let competition = "";
  for (const candidate of candidates) {
    if (typeof candidate !== "string" && typeof candidate !== "number") continue;
    const name = String(candidate).trim();
    if (name) {
      competition = name;
      break;
    }
  }
  if (!competition) return "";
  const countryCandidates = [
    countryTag?.name,
    countryTag?.title,
    event?.country?.name,
    event?.country?.title,
    event?.country
  ];
  let country = "";
  for (const candidate of countryCandidates) {
    if (typeof candidate !== "string" && typeof candidate !== "number") continue;
    country = String(candidate).trim();
    if (country) break;
  }
  if (!country || normalize(competition).includes(normalize(country))) return competition;
  return `${country} ${competition}`;
}

function evaluatePreliveState(event, inplay, nowMs = Date.now()) {
  const phase = eventPhase(event, inplay);
  if (phase.kind !== "prelive") {
    return { ok: false, reason: "jogo já está ao vivo", startAt: Number.NaN, leadMs: Number.NaN };
  }
  const status = normalize(phase.status).replace(/[_-]+/g, " ");
  if (/\b(live|in play|started|interval|half time|ht|ft|finished|closed|cancelled|canceled|abandoned|postponed|suspended)\b/.test(status)) {
    return { ok: false, reason: `status não pré-live (${phase.status})`, startAt: Number.NaN, leadMs: Number.NaN };
  }
  if (status && !/^(open|scheduled|not started|prematch|pre match|prelive|pre live|upcoming)$/.test(status)) {
    return { ok: false, reason: `status pré-live não confirmado (${phase.status})`, startAt: Number.NaN, leadMs: Number.NaN };
  }
  const startAt = eventStartAt(event);
  if (!Number.isFinite(startAt)) {
    return { ok: false, reason: "horário de início ausente ou inválido", startAt, leadMs: Number.NaN };
  }
  const leadMs = startAt - Number(nowMs);
  if (leadMs <= 0) return { ok: false, reason: "jogo já começou", startAt, leadMs };
  return { ok: true, reason: "", startAt, leadMs };
}

function terminalEventStateConfirmed(event, inplay) {
  const phase = eventPhase(event || {}, inplay);
  if (phase.kind === "live") return true;
  const status = normalize(phase.status).replace(/[_-]+/g, " ");
  return /\b(live|in play|started|interval|half time|ht|ft|finished|closed|cancelled|canceled|abandoned)\b/.test(status);
}

function evaluatePreliveEligibility(event, inplay, nowMs = Date.now()) {
  const state = evaluatePreliveState(event, inplay, nowMs);
  if (!state.ok) return state;
  const { startAt, leadMs } = state;
  if (leadMs <= ENTRY_CUTOFF_LEAD_MS) {
    return { ok: false, reason: "faltam 2 minutos ou menos para o início", startAt, leadMs };
  }
  return state;
}

function extractMinute(source, depth = 0) {
  if (!source || depth > 3) return -1;
  for (const key of [
    "minute", "match-minute", "matchMinute", "elapsed", "time-elapsed",
    "timeElapsed", "elapsedRegularTime"
  ]) {
    const value = source[key];
    const number = Number.parseFloat(value);
    if (Number.isFinite(number) && number >= 0 && number <= 180) return number;
    const match = String(value ?? "").match(/\d{1,3}/);
    if (match) return Number(match[0]);
  }
  for (const key of ["live", "clock", "score"]) {
    const nested = extractMinute(source[key], depth + 1);
    if (nested >= 0) return nested;
  }
  const match = String(source.status || source["match-status"] || "").match(/(?:^|\D)(\d{1,3})(?:['′m]|\D|$)/);
  return match ? Number(match[1]) : -1;
}

async function getFreshMarketQuote(
  config,
  token,
  eventId,
  kind,
  seedEvent = null,
  allowPartial = false,
  marketIdHint = "",
  priceDepth = ENTRY_CONFIRMATION_PRICE_DEPTH
) {
  if (!eventId) return null;
  // No Ticklay o seed do catálogo não substitui a leitura do mercado: a
  // cotação e a liquidez vêm sempre de uma nova chamada à API pública.
  let quote = seedEvent && !config.ticklay ? extractMarketQuote(seedEvent, kind, allowPartial) : null;
  if (quote) return { event: seedEvent, quote };

  const marketParam = marketIdHint
    ? `&${config.ticklay ? "marketIds" : "market-ids"}=${encodeURIComponent(marketIdHint)}`
    : "";
  const depth = Math.max(
    ENTRY_DISCOVERY_PRICE_DEPTH,
    Math.min(MAX_BOOK_PRICE_DEPTH, Number(priceDepth) || ENTRY_CONFIRMATION_PRICE_DEPTH)
  );
  const event = eventRoot(await getJson(
    config,
    token,
    config.ticklay
      ? `/events/${encodeURIComponent(eventId)}?priceDepth=${depth}${marketParam}`
      : `/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=${depth}${marketParam}`
  ));
  quote = extractMarketQuote(event, kind, allowPartial);
  // Mesmo sem ladder utilizável, preserva o evento: os gates de T-2/T-1
  // ainda precisam enxergar um adiamento/antecipação antes de decidir se uma
  // mutação pendente pode continuar.
  return { event, quote: quote || null };
}

function eventRoot(body) {
  if (body?.event) return body.event;
  if (body?.data?.event) return body.data.event;
  if (Array.isArray(body?.events) && body.events.length) return body.events[0];
  if (Array.isArray(body?.data?.events) && body.data.events.length) return body.data.events[0];
  if (body?.data && typeof body.data === "object" && !Array.isArray(body.data)) return body.data;
  return body || {};
}

function marketKind(market) {
  const type = normalize(market?.marketType || market?.["market-type"] || market?.type);
  if (type === "match_odds" || type === "match odds" || type === "one_x_two") return "match-odds";
  const name = normalize(market?.["name-original"] || market?.name);
  if (name === "match odds" || name === "resultado da partida") return "match-odds";
  return "";
}

function extractMarketQuote(event, kind, allowPartial = false) {
  const market = collectionValues(event?.markets).find((candidate) => marketKind(candidate) === kind);
  const runners = collectionValues(market?.runners)
    .sort((left, right) => Number(left?.sortPriority || 0) - Number(right?.sortPriority || 0));
  if (!market || runners.length !== 3) return null;
  const result = { marketId: textId(market.id) };
  let teamIndex = 0;

  for (const runner of runners) {
    const name = String(runner?.name || "");
    const key = /(draw|empate)/i.test(name) ? "draw" : (teamIndex++ === 0 ? "home" : "away");
    const groupedBack = new Map();
    const groupedLay = new Map();
    for (const price of runnerPriceList(runner)) {
      const side = normalize(price?.side);
      if (side !== "back" && side !== "lay") continue;
      const odds = Number(price?.odds ?? price?.price ?? 0);
      const liquidity = Number(
        price?.["available-amount"] ?? price?.availableAmount ?? price?.available_amount ?? price?.size ?? 0
      );
      if (!(odds >= 1.01) || !(liquidity > 0)) continue;
      const levelKey = odds.toFixed(4);
      const grouped = side === "back" ? groupedBack : groupedLay;
      const current = grouped.get(levelKey) || { odds, liquidity: 0 };
      current.liquidity = roundMoney(current.liquidity + liquidity);
      grouped.set(levelKey, current);
    }
    const levels = [...groupedBack.values()]
      .sort((left, right) => right.odds - left.odds)
      .slice(0, MAX_BOOK_PRICE_DEPTH);
    const layLevels = [...groupedLay.values()]
      .sort((left, right) => left.odds - right.odds)
      .slice(0, MAX_BOOK_PRICE_DEPTH);
    const best = levels[0];
    const bestLay = layLevels[0];
    if (!result.marketId || !textId(runner?.id)) return null;
    if (!best && !allowPartial) return null;
    result[key] = {
      result: key,
      name,
      runnerId: textId(runner.id),
      marketId: result.marketId,
      odds: best?.odds ?? Number.NaN,
      liquidity: best?.liquidity ?? 0,
      // A estratégia lê e usa exclusivamente a melhor camada disponível (L1).
      availableLiquidity: best?.liquidity ?? 0,
      levels,
      layOdds: bestLay?.odds ?? Number.NaN,
      layLiquidity: bestLay?.liquidity ?? 0,
      layLevels,
      bookVersion: String(runner?.["last-price-update-time"] || runner?.lastPriceUpdateTime || "")
    };
  }
  return result.home && result.draw && result.away ? result : null;
}

function quoteLegs(quote) {
  return [quote?.home, quote?.draw, quote?.away].filter(Boolean);
}

function makeOpportunity(event, phase, kind, quote, settings) {
  const eventId = textId(event?.id);
  const legs = quoteLegs(quote);
  const odds = legs.map((leg) => Number(leg?.odds));
  const liquidity = legs.map((leg) => Number(leg?.liquidity));
  if (legs.length !== 3) return null;
  if (!eventId || odds.some((odd) => !(odd >= 1.01)) || liquidity.some((amount) => !(amount >= MIN_STAKE))) {
    return null;
  }
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  const netRoi = (1 / divisor - 1) * (1 - settings.commission / 100) * 100;
  if (!roiMeetsEntryFloor(netRoi, settings)) return null;
  const phaseStartAt = Number(phase?.startAt);
  const parsedStartAt = eventStartAt(event);
  return {
    key: opportunityKey(eventId, kind, quote),
    stateKey: opportunityStateKey(eventId, kind, quote),
    eventId,
    eventName: String(event?.name || "Partida"),
    competition: eventCompetitionName(event),
    eventStartAt: phaseStartAt > 0 && Number.isFinite(phaseStartAt)
      ? phaseStartAt
      : (Number.isFinite(parsedStartAt) ? parsedStartAt : 0),
    kind,
    line: Number.isFinite(Number(quote.line)) ? Number(quote.line) : null,
    phase,
    quote,
    theoreticalRoi: netRoi
  };
}

function serializeOpportunity(opportunity) {
  const legs = quoteLegs(opportunity.quote);
  return {
    key: opportunity.key,
    eventId: opportunity.eventId,
    eventName: opportunity.eventName,
    competition: String(opportunity.competition || ""),
    eventStartAt: Number(opportunity.eventStartAt || 0),
    marketId: opportunity.quote.marketId,
    kind: opportunity.kind,
    line: opportunity.line,
    phase: opportunity.phase.kind,
    minute: opportunity.phase.minute,
    roi: opportunity.theoreticalRoi,
    executableCapacity: Number(opportunity.executableCapacity || 0),
    limitingRunnerId: opportunity.limitingRunnerId || "",
    scannedAt: Date.now(),
    legs: legs.map((leg) => ({
      name: leg.name,
      runnerId: leg.runnerId,
      odds: Number(leg.odds),
      liquidity: Number(leg.liquidity),
      availableLiquidity: Number(leg.availableLiquidity ?? leg.liquidity)
    }))
  };
}

function entryFromBatch(batch, status) {
  return {
    id: batch.id,
    key: batch.key,
    stateKey: batchStateKey(batch),
    eventId: batch.eventId,
    eventName: batch.eventName,
    competition: eventCompetitionName({ competition: batch.competition }),
    eventStartAt: Number.isFinite(Number(batch.eventStartAt)) && Number(batch.eventStartAt) > 0
      ? Number(batch.eventStartAt)
      : 0,
    marketId: batch.marketId,
    kind: batch.kind,
    line: batch.line !== null && batch.line !== undefined && Number.isFinite(Number(batch.line))
      ? Number(batch.line)
      : null,
    phase: batch.phase,
    minute: batch.minute,
    state: batch.state || "",
    status,
    batchSequence: Math.max(1, Number(batch.batchSequence || 1)),
    stakeSignatureCents: Math.max(0, Number(batch.stakeSignatureCents || 0)),
    matchedCount: Number(batch.matchedCount || 0),
    economicsBasis: batchHasUnmatchedOriginalLeg(batch) ? "projected" : "matched",
    totalStake: Number(batch.totalStake || 0),
    netProfit: Number(batch.netProfit || 0),
    roi: Number(batch.roi || 0),
    submittedAt: Number(batch.submittedAt || Date.now()),
    acceptedAt: Number(batch.acceptedAt || 0),
    checkedAt: Number(batch.checkedAt || 0),
    matchedAt: Number(batch.matchedAt || 0),
    lastError: batch.lastError || "",
    legs: trackedBatchOrders(batch).map((leg) => ({
      result: leg.result,
      name: leg.name,
      runnerId: leg.runnerId,
      side: expectedOfferSide(leg),
      odds: Number(leg.odds || 0),
      stake: Number(leg.stake || 0),
      entryOdds: Number(leg.entryOdds || leg.odds || 0),
      entryStake: Number(leg.entryStake || leg.stake || 0),
      liability: Number(leg.liability || 0),
      liquidity: Number(leg.liquidity || 0),
      matched: Boolean(leg.matched),
      matchedTotal: Number(leg.matchedTotal || 0),
      matchedStake: Number(leg.matchedStake || 0),
      matchedOdds: Number(leg.matchedOdds || 0),
      remainingStake: Number(leg.remainingStake || 0),
      offerState: leg.offerState || "",
      offerId: leg.offerId || "",
      betId: leg.betId || ""
    }))
  };
}

function normalizedEntryTotal(entries, value) {
  const retained = Array.isArray(entries) ? entries.length : 0;
  const stored = Number(value);
  return Math.max(retained, Number.isFinite(stored) && stored >= 0 ? Math.floor(stored) : 0);
}

async function upsertEntry(entry) {
  return withEntryStorageLock(async () => {
    const local = await chrome.storage.local.get({ surebetEntries: [], surebetEntryTotal: 0 });
    const entries = Array.isArray(local.surebetEntries) ? local.surebetEntries : [];
    const index = entries.findIndex((current) => current?.id === entry.id);
    const previousTotal = normalizedEntryTotal(entries, local.surebetEntryTotal);
    if (index >= 0) entries[index] = { ...entries[index], ...entry };
    else entries.unshift(entry);
    entries.sort((a, b) => Number(b.submittedAt || 0) - Number(a.submittedAt || 0));
    const retainedEntries = entries.slice(0, 150);
    const newlyRetained = index < 0 && retainedEntries.some((current) => current?.id === entry.id);
    await chrome.storage.local.set({
      surebetEntries: retainedEntries,
      surebetEntryTotal: previousTotal + (newlyRetained ? 1 : 0)
    });
  });
}

function opportunityKey(eventId, kind, quote) {
  const prices = quoteLegs(quote)
    .map((leg) => Number(leg?.odds || 0).toFixed(2))
    .join("-");
  const line = Number.isFinite(Number(quote?.line)) ? Number(quote.line).toFixed(2) : "";
  return `${eventId}:${quote.marketId}:${kind}:${line}:${prices}`;
}

function opportunityStateKey(eventId, kind, quote) {
  const rawLine = quote?.line;
  const line = rawLine !== null && rawLine !== undefined && rawLine !== "" && Number.isFinite(Number(rawLine))
    ? Number(rawLine).toFixed(2)
    : "";
  return `${textId(eventId)}:${textId(quote?.marketId)}:${String(kind || "match-odds")}:${line}`;
}

function quoteBookFingerprint(quote) {
  return quoteLegs(quote).map((leg) => {
    const levels = Array.isArray(leg?.levels) && leg.levels.length
      ? leg.levels
      : [{ odds: leg?.odds, liquidity: leg?.liquidity }];
    return `${textId(leg?.runnerId)}:${levels.slice(0, ENTRY_EXECUTION_PRICE_DEPTH).map((level) => (
      `${Number(level?.odds || 0).toFixed(4)}@${Number(level?.liquidity || 0).toFixed(2)}`
    )).join(",")}`;
  }).join("|");
}

function quoteBookVersion(quote) {
  let latest = 0;
  for (const leg of quoteLegs(quote)) {
    const parsed = Date.parse(String(leg?.bookVersion || ""));
    if (Number.isFinite(parsed)) latest = Math.max(latest, parsed);
  }
  return latest;
}

function markLiquidityReread(stateKey) {
  const key = textId(stateKey);
  if (key) forceLiquidityRereadKeys.add(key);
}

function consumeLiquidityReread(stateKey) {
  forceLiquidityRereadKeys.delete(textId(stateKey));
}

function shouldRereadLiquidityOnEntry(stateKey) {
  const key = textId(stateKey);
  if (!key) return false;
  return forceLiquidityRereadKeys.has(key);
}

function normalizedBackLevels(leg) {
  const source = Array.isArray(leg?.levels) && leg.levels.length
    ? leg.levels
    : [{ odds: leg?.odds, liquidity: leg?.liquidity }];
  const grouped = new Map();
  for (const raw of source) {
    const odds = Number(raw?.odds || 0);
    const liquidity = Number(raw?.liquidity || 0);
    if (!(odds >= 1.01) || !(liquidity > 0)) continue;
    const key = odds.toFixed(4);
    const current = grouped.get(key) || { odds, liquidity: 0 };
    current.liquidity = roundMoney(current.liquidity + liquidity);
    grouped.set(key, current);
  }
  let cumulative = 0;
  return [...grouped.values()]
    .sort((left, right) => right.odds - left.odds)
    .map((level) => {
      cumulative = roundMoney(cumulative + level.liquidity);
      return { ...level, cumulativeLiquidity: cumulative };
    });
}

function normalizedLayLevels(leg) {
  const source = Array.isArray(leg?.layLevels) && leg.layLevels.length
    ? leg.layLevels
    : [{ odds: leg?.layOdds, liquidity: leg?.layLiquidity }];
  const grouped = new Map();
  for (const raw of source) {
    const odds = Number(raw?.odds || 0);
    const liquidity = Number(raw?.liquidity || 0);
    if (!(odds >= 1.01) || !(liquidity > 0)) continue;
    const key = odds.toFixed(4);
    const current = grouped.get(key) || { odds, liquidity: 0 };
    current.liquidity = roundMoney(current.liquidity + liquidity);
    grouped.set(key, current);
  }
  let cumulative = 0;
  return [...grouped.values()]
    .sort((left, right) => left.odds - right.odds)
    .map((level) => {
      cumulative = roundMoney(cumulative + level.liquidity);
      return { ...level, cumulativeLiquidity: cumulative };
    });
}

function validateFinalEntryBook(
  quote,
  marketId,
  plannedLegs
) {
  const expectedLegs = Array.isArray(plannedLegs) ? plannedLegs : [];
  const expectedRunnerIds = expectedLegs.map((leg) => textId(leg?.runnerId));
  if (!quote || textId(quote.marketId) !== textId(marketId)) {
    return { ok: false, reason: "mercado mudou antes do POST" };
  }
  if (
    expectedLegs.length !== 3 ||
    expectedRunnerIds.some((runnerId) => !runnerId) ||
    new Set(expectedRunnerIds).size !== 3
  ) {
    return { ok: false, reason: "lote final sem três runners distintos" };
  }

  const currentLegs = quoteLegs(quote);
  for (const planned of expectedLegs) {
    const current = currentLegs.find((leg) => textId(leg?.runnerId) === textId(planned?.runnerId));
    const levels = normalizedBackLevels(current);
    const l1 = levels[0];
    if (!current || !l1) return { ok: false, reason: "runner sem L1 antes do POST" };
    if (Math.abs(Number(l1.odds) - Number(planned.odds)) > 1e-9) {
      return { ok: false, reason: "odd L1 mudou antes do POST" };
    }
    const available = visibleL1Liquidity(l1.liquidity);
    if (available + 0.009 < Number(planned.stake || 0)) {
      return {
        ok: false,
        reason: "liquidez L1 caiu abaixo da stake antes do POST"
      };
    }
  }
  return { ok: true };
}

function fixedOrderEconomics(legs, commission) {
  const totalStake = roundMoney(legs.reduce((sum, leg) => sum + Number(leg?.stake || 0), 0));
  if (!(totalStake > 0) || legs.length !== 3) return null;
  let grossProfit = Infinity;
  for (const leg of legs) {
    const payout = Number(leg?.stake || 0) * Number(leg?.odds || 0);
    grossProfit = Math.min(grossProfit, payout - totalStake);
  }
  grossProfit = floorMoney(grossProfit);
  const netProfit = grossProfit > 0
    ? floorMoney(grossProfit * (1 - Number(commission ?? 0) / 100))
    : grossProfit;
  const roiRaw = (netProfit / totalStake) * 100;
  const roi = Math.floor((roiRaw + 1e-9) * 100) / 100;
  return { totalStake, grossProfit, netProfit, roiRaw, roi };
}

function hasMatchedExposure(batch) {
  const matchedCount = Math.max(
    Number(batch?.matchedCount || 0),
    Array.isArray(batch?.legs) ? batch.legs.filter((leg) => leg?.matched).length : 0
  );
  const hasPartialExposure = Array.isArray(batch?.legs) &&
    batch.legs.some((leg) => Number(leg?.matchedStake || 0) >= 0.009);
  return matchedCount > 0 || hasPartialExposure;
}

function pendingRepriceMode(batch, preliveState, exposureOverride = null) {
  if (!preliveState?.ok) return "blocked";
  const hasExposure = typeof exposureOverride === "boolean"
    ? exposureOverride
    : hasMatchedExposure(batch);
  if (Number(preliveState.leadMs) <= PENDING_ENTRY_DEADLINE_LEAD_MS) {
    return hasExposure ? "force" : "blocked";
  }
  return "wait";
}

function repriceEconomicsAllowed(economics, _settings, mode, matchedOnly = null) {
  if (!economics || mode !== "force") return false;
  return Boolean(matchedOnly) && economics.netProfit > matchedOnly.netProfit + 0.009;
}

function calculateOrder(quote, balance, phase, settings, entrySequence = 1) {
  const legs = quoteLegs(quote);
  if (legs.length !== 3) {
    return { ok: false, reason: "Match Odds precisa ter três seleções complementares" };
  }
  if (legs.some((leg) => !leg?.runnerId)) {
    return { ok: false, reason: "as três seleções Back atuais são obrigatórias" };
  }
  const ladders = legs.map(normalizedBackLevels);
  if (ladders.some((levels) => !levels.length)) {
    return { ok: false, reason: "primeira camada sem folga de liquidez para as três pernas" };
  }

  const requestedBudget = Math.floor(Number(balance) * Number(settings.preliveBankPct)) / 100;
  if (!(requestedBudget >= legs.length * MIN_STAKE)) {
    return { ok: false, reason: `banca calculada abaixo de USD ${money(legs.length * MIN_STAKE)}` };
  }

  const fallbackKeys = ["home", "draw", "away"];
  const selected = ladders.map((levels) => levels.slice(0, ENTRY_EXECUTION_PRICE_DEPTH)[0]);
  const odds = selected.map((level) => level.odds);
  const visible = selected.map((level) => visibleL1Liquidity(level.liquidity));
  const numericEntrySequence = Number(entrySequence);
  const normalizedEntrySequence = Number.isInteger(numericEntrySequence) && numericEntrySequence >= 1
    ? numericEntrySequence
    : 2;
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  const theoreticalRoi = (1 / divisor - 1) * (1 - Number(settings.commission || 0) / 100) * 100;
  if (!roiMeetsEntryFloor(theoreticalRoi, settings)) {
    return { ok: false, reason: "ROI abaixo do limite configurado para a entrada" };
  }
  if (visible.some((amount) => amount < MIN_STAKE)) {
    return { ok: false, reason: "primeira camada sem liquidez mínima nas três pernas" };
  }

  const capacities = visible.map((amount, index) => amount * odds[index] * divisor);
  const limitingIndex = capacities.reduce(
    (best, capacity, index) => capacity < capacities[best] ? index : best,
    0
  );
  let budget = Math.min(
    requestedBudget,
    ...capacities
  );
  budget = floorMoney(budget);
  if (!(budget >= legs.length * MIN_STAKE)) {
    return { ok: false, reason: "primeira camada não comporta as três stakes mínimas" };
  }

  const calculated = [];
  for (let index = 0; index < legs.length; index++) {
    const stake = floorMoney(budget / (odds[index] * divisor));
    if (stake < MIN_STAKE) break;
    calculated.push({
      result: legs[index].result || fallbackKeys[index],
      name: legs[index].name || fallbackKeys[index],
      runnerId: legs[index].runnerId,
      odds: odds[index],
      bestOdds: odds[index],
      stake,
      liquidity: selected[index].liquidity,
      usableLiquidity: visible[index],
      l1LimitRatio: 1,
      l1Anchor: false,
      topLiquidity: selected[index].liquidity,
      depthLevels: 1,
      entryLayer: 1,
      defenseLayer: 0,
      defenseOdd: 0,
      defenseLiquidity: 0
    });
  }
  if (calculated.length !== 3) {
    return { ok: false, reason: "primeira camada não comporta as três stakes mínimas" };
  }
  const uncoveredIndex = calculated.findIndex((leg, index) => (
    Number(leg.stake) > visible[index] + 0.009
  ));
  if (uncoveredIndex >= 0) {
    return {
      ok: false,
      reason: `${calculated[uncoveredIndex].name}: a L1 integral não cobre a stake proporcional calculada`
    };
  }
  const economics = fixedOrderEconomics(calculated, settings.commission);
  if (!economics || !roiMeetsEntryFloor(economics.roiRaw, settings)) {
    return { ok: false, reason: "ROI líquido abaixo do limite configurado para a entrada" };
  }

  const liquidityScale = Math.min(1, economics.totalStake / requestedBudget);
  return {
    ok: true,
    legs: calculated,
    totalStake: economics.totalStake,
    requestedBudget: roundMoney(requestedBudget),
    netProfit: economics.netProfit,
    grossProfit: economics.grossProfit,
    roiRaw: economics.roiRaw,
    roi: economics.roi,
    entrySequence: normalizedEntrySequence,
    limitingRunnerId: calculated[limitingIndex].runnerId,
    limitingLiquidity: visible[limitingIndex],
    adjustedForLiquidity: liquidityScale < 0.999999,
    liquidityScale: Math.floor(liquidityScale * 10_000) / 10_000
  };
}

function parseUsdToken(token) {
  const value = String(token || "");
  const lastComma = value.lastIndexOf(",");
  const lastDot = value.lastIndexOf(".");
  const amount = lastComma > lastDot
    ? Number(value.replace(/\./g, "").replace(",", "."))
    : Number(value.replace(/,/g, ""));
  return Number.isFinite(amount) && amount >= 0 && amount <= 5_000_000
    ? Math.round(amount * 100) / 100
    : null;
}

function parseMatchbookBalanceText(raw) {
  const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!/(?:\$|USD)/i.test(text)) return null;
  const patterns = [
    /(?:\$|USD)\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?![\d.,])/i,
    /(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})\s*(?:\$|USD)(?![\d.,])/i,
    /(?:\$|USD)\s*(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})/i,
    /(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\s*(?:\$|USD)/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const amount = parseUsdToken(match[1]);
    if (amount !== null) return amount;
  }
  return null;
}

async function readMatchbookHeaderBalance(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const parseUsd = (raw) => {
          const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
          if (!/(?:\$|USD)/i.test(text)) return null;
          const patterns = [
            /(?:\$|USD)\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?![\d.,])/i,
            /(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})\s*(?:\$|USD)(?![\d.,])/i,
            /(?:\$|USD)\s*(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})/i,
            /(\d{1,3}(?:,\d{3})*\.\d{2}|\d+\.\d{2})\s*(?:\$|USD)/i
          ];
          for (const pattern of patterns) {
            const match = text.match(pattern);
            if (!match) continue;
            const token = match[1];
            const lastComma = token.lastIndexOf(",");
            const lastDot = token.lastIndexOf(".");
            const amount = lastComma > lastDot
              ? Number(token.replace(/\./g, "").replace(",", "."))
              : Number(token.replace(/,/g, ""));
            if (Number.isFinite(amount) && amount >= 0 && amount <= 5_000_000) {
              return Math.round(amount * 100) / 100;
            }
          }
          return null;
        };
        const moneyPattern = /(?:\$|USD)\s*[\d.,]+|[\d.,]+\s*(?:\$|USD)/i;
        const candidates = [];
        const parseFromRoot = (root) => {
          if (!root) return;
          for (const element of root.querySelectorAll("*")) {
            if (element.closest?.("#surebet-ticklay-root-host, #surebet-matchbook-root-host, #surebet-matchbook-2-root-host")) continue;
            const text = String(element.textContent || "").replace(/\s+/g, " ").trim();
            if (text.length > 32 || !moneyPattern.test(text)) continue;
            const balance = parseUsd(text);
            if (!Number.isFinite(balance) || balance < 0 || balance > 5_000_000) continue;
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            if (
              rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.top > 130 ||
              style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0
            ) continue;
            const labeled = /saldo|balance|wallet|account|user|header/i.test(
              `${element.className || ""} ${element.id || ""} ${element.parentElement?.className || ""}`
            );
            candidates.push({
              balance: Math.round(balance * 100) / 100,
              text,
              top: rect.top,
              right: rect.right,
              labeled
            });
          }
        };
        const scoped = document.querySelectorAll(
          "header, nav, [class*='header' i], [class*='Header'], [class*='balance' i], [class*='wallet' i], [class*='saldo' i], [class*='toolbar' i], [class*='topbar' i], [class*='TopBar']"
        );
        scoped.forEach(parseFromRoot);
        if (!candidates.length) {
          const seen = new Set();
          for (let x = 12; x < innerWidth; x += 56) {
            for (const node of document.elementsFromPoint(x, 22)) {
              if (
                seen.has(node)
                || node.id === "surebet-matchbook-root-host"
                || node.id === "surebet-ticklay-root-host"
                || node.id === "surebet-matchbook-2-root-host"
              ) continue;
              seen.add(node);
              parseFromRoot(node);
            }
          }
        }
        candidates.sort((a, b) => {
          if (a.labeled !== b.labeled) return a.labeled ? -1 : 1;
          const rightA = innerWidth - a.right;
          const rightB = innerWidth - b.right;
          return a.top - b.top || rightA - rightB;
        });
        return candidates[0] || null;
      }
    });
    const hit = results.map((result) => result.result).find((value) => value?.balance >= 0);
    return hit ? { ok: true, balance: hit.balance, via: "cabeçalho Ticklay" } : null;
  } catch {
    return null;
  }
}

async function readCurrentMatchbookHeaderBalance() {
  const tabs = await matchbookTabs();
  tabs.sort((left, right) => {
    if (Boolean(left.active) !== Boolean(right.active)) return left.active ? -1 : 1;
    const leftMain = !/mexchange\./i.test(left.url || "");
    const rightMain = !/mexchange\./i.test(right.url || "");
    if (leftMain !== rightMain) return leftMain ? -1 : 1;
    return Number(right.lastAccessed || 0) - Number(left.lastAccessed || 0);
  });
  for (const tab of tabs) {
    const header = await readMatchbookHeaderBalance(tab.id);
    if (header?.ok) return { ...header, tabId: tab.id, pageUrl: tab.url || "" };
  }
  return null;
}

async function fetchBalance(config, token) {
  const mx = self.__BA_MEXCHANGE__;
  const header = await readCurrentMatchbookHeaderBalance();
  const tab = (await matchbookTabs())[0];
  const pageUrl = header?.pageUrl || tab?.url || config.web;
  if (header?.ok) {
    lastBalanceVia = header.via;
    await chrome.storage.local.set({
      matchbookBalance: header.balance,
      matchbookBalanceAt: Date.now(),
      matchbookBalanceVia: header.via
    });
    return header.balance;
  }
  try {
    const result = await mx.fetchBalance(pageUrl, "ticklay");
    if (result?.ok && Number.isFinite(Number(result.balance))) {
      const balance = roundMoney(Number(result.balance));
      lastBalanceVia = result.via || result.path || "API Mexchange";
      await chrome.storage.local.set({
        matchbookBalance: balance,
        matchbookBalanceAt: Date.now(),
        matchbookBalanceVia: lastBalanceVia
      });
      return balance;
    }
  } catch {
    // Mantém abaixo os mesmos endpoints de fallback usados pelo app.
  }
  const paths = config.ticklay
    ? ["/balance", "/account", "/wallet"]
    : ["/account/balance", "/account", "/members", "/funds", "/balances"];
  for (const path of paths) {
    try {
      const body = await getJson(config, token, path);
      const balance = extractBalance(body);
      if (balance !== null) {
        lastBalanceVia = `API ${path}`;
        await chrome.storage.local.set({
          matchbookBalance: balance,
          matchbookBalanceAt: Date.now(),
          matchbookBalanceVia: lastBalanceVia
        });
        return balance;
      }
    } catch {
      // Tenta o próximo formato da API.
    }
  }
  lastBalanceVia = "não encontrada";
  return -1;
}

const AVAILABLE_KEYS = [
  "available-to-bet", "available_to_bet", "availableToBet", "available-funds",
  "available_funds", "availableFunds", "available-balance", "availableBalance",
  "available-amount", "availableAmount", "available"
];
const BALANCE_KEYS = ["balance", "funds", "wallet", "credit", "saldo", "amount"];

function extractBalance(value) {
  const available = findMoneyByKeys(value, AVAILABLE_KEYS);
  if (available !== null) return available;
  return findMoneyByKeys(value, BALANCE_KEYS);
}

function findMoneyByKeys(value, keys, depth = 0, seen = new Set()) {
  if (value === null || value === undefined || depth > 7 || typeof value !== "object") return null;
  if (seen.has(value)) return null;
  seen.add(value);
  if (!Array.isArray(value)) {
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
      const amount = asMoney(value[key]);
      if (amount !== null) return amount;
    }
  }
  for (const nested of Array.isArray(value) ? value : Object.values(value)) {
    const amount = findMoneyByKeys(nested, keys, depth + 1, seen);
    if (amount !== null) return amount;
  }
  return null;
}

function asMoney(value) {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 5_000_000) {
    return roundMoney(value);
  }
  if (typeof value !== "string") return null;
  let text = value.trim().replace(/R\$|\s/g, "");
  if (!text) return null;
  if (text.includes(",")) text = text.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) text = text.replace(/\./g, "");
  const number = Number(text.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(number) && number >= 0 && number <= 5_000_000 ? roundMoney(number) : null;
}

async function listAllOffers(config, token) {
  const output = [];
  const seenPages = new Set();
  let offset = 0;
  const pageSize = 200;
  while (true) {
    const body = await getJson(config, token, `/offers?offset=${offset}&${config.ticklay ? "perPage" : "per-page"}=${pageSize}`);
    const page = offerItems(body);
    if (!page.length) break;
    const fingerprint = page.map(offerFingerprint).join("|");
    if (!fingerprint || seenPages.has(fingerprint)) break;
    seenPages.add(fingerprint);
    output.push(...page);
    if (!pageHasMore(body, offset, page.length)) break;
    const nextOffset = offset + page.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return output;
}

function allTrackedLegOffersPresent(offers, legs) {
  return (legs || []).every((leg) => {
    const expectedOfferId = textId(leg?.offerId);
    // `bet-id` pode ser repetido ou reaproveitado pela API. Sem o offerId
    // primário não é possível provar que a primeira ocorrência paginada é a
    // oferta deste lote, portanto a busca deve continuar até o fim.
    if (!expectedOfferId) return false;
    return (offers || []).some((offer) =>
      (!runnerIdOf(offer) || runnerIdOf(offer) === textId(leg?.runnerId)) &&
      offerId(offer) === expectedOfferId
    );
  });
}

async function listOffersForBatches(config, token, batches, options = {}) {
  const originalOnly = options?.originalOnly === true;
  const legs = Object.values(batches || {}).flatMap((batch) => {
    if (originalOnly) return Array.isArray(batch?.legs) ? batch.legs : [];
    // Ajustes das versões anteriores precisam ser encontrados e cancelados
    // mesmo quando o snapshot contábil antigo está ausente ou inválido.
    const active = activeFinalAdjustment(batch);
    if (active) return [active];
    if (validFinalBaseFills(batch)) return [];
    return Array.isArray(batch?.legs) ? batch.legs : [];
  });
  if (!legs.length) return [];
  const everyLegHasPrimaryOfferId = legs.length > 0 && legs.every((leg) => textId(leg?.offerId));
  if (!everyLegHasPrimaryOfferId) return listAllOffers(config, token);

  const output = [];
  const seenPages = new Set();
  let offset = 0;
  const pageSize = 200;
  while (true) {
    const body = await getJson(config, token, `/offers?offset=${offset}&${config.ticklay ? "perPage" : "per-page"}=${pageSize}`);
    const page = offerItems(body);
    if (!page.length) break;
    const fingerprint = page.map(offerFingerprint).join("|");
    if (!fingerprint || seenPages.has(fingerprint)) break;
    seenPages.add(fingerprint);
    output.push(...page);
    const allLegsFound = allTrackedLegOffersPresent(output, legs);
    if (allLegsFound) break;
    if (!pageHasMore(body, offset, page.length)) break;
    const nextOffset = offset + page.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return output;
}

function offerItems(body) {
  if (Array.isArray(body)) return body;
  for (const value of [
    body?.offers, body?.items, body?.results, body?.data,
    body?.data?.offers, body?.data?.items, body?.data?.results
  ]) {
    if (Array.isArray(value)) return value;
  }
  return [];
}

function offerFingerprint(offer) {
  return [
    offerId(offer), eventIdOf(offer), marketIdOf(offer), runnerIdOf(offer),
    offer?.status || offer?.state || "", offer?.stake || offer?.size || ""
  ].join(":");
}

function offerId(offer) {
  return textId(offer?.id || offer?.["offer-id"] || offer?.offerId);
}

function betId(offer) {
  return textId(offer?.["bet-id"] || offer?.betId || offer?.["order-id"] || offerId(offer));
}

function offerIdentityIds(value) {
  return [...new Set([
    offerId(value),
    betId(value),
    textId(value?.offerId),
    textId(value?.betId)
  ].filter(Boolean))];
}

function offerIdentityKey(value) {
  const primary = offerId(value);
  if (primary) return `offer:${primary}`;
  const fallback = betId(value);
  return fallback ? `bet:${fallback}` : "";
}

function eventIdOf(offer) {
  return textId(offer?.["event-id"] || offer?.eventId || offer?.event_id);
}

function marketIdOf(offer) {
  return textId(offer?.["market-id"] || offer?.marketId || offer?.market_id);
}

function runnerIdOf(offer) {
  return textId(offer?.["runner-id"] || offer?.runnerId || offer?.runner_id);
}

function customerRefOf(offer) {
  return textId(
    offer?.["customer-ref"] ||
    offer?.["customer-reference"] ||
    offer?.customerRef ||
    offer?.customerReference ||
    offer?.customer_ref
  );
}

function offerRemaining(offer) {
  for (const key of [
    "size-remaining", "sizeRemaining", "size_remaining", "remaining-stake",
    "remainingStake", "remaining", "stake-remaining", "stakeRemaining"
  ]) {
    if (!Object.prototype.hasOwnProperty.call(offer || {}, key)) continue;
    const value = Number(offer[key]);
    if (Number.isFinite(value)) return value;
  }
  return Number.NaN;
}

function matchedBetItems(offer) {
  for (const key of ["matched-bets", "matchedBets", "matched_bets"]) {
    if (Array.isArray(offer?.[key])) return offer[key];
  }
  return [];
}

function matchedBetStake(bet) {
  for (const key of ["stake", "size", "matched-stake", "matchedStake", "matched-size", "matchedSize"]) {
    const value = Number(bet?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

function matchedBetTotals(offer) {
  let stake = 0;
  let pricedStake = 0;
  let payout = 0;
  for (const bet of matchedBetItems(offer)) {
    const matchedStake = matchedBetStake(bet);
    const odds = Number(
      bet?.["decimal-odds"] ?? bet?.decimalOdds ?? bet?.odds ?? bet?.price
    );
    if (!(matchedStake > 0)) continue;
    stake += matchedStake;
    if (odds >= 1.01) {
      pricedStake += matchedStake;
      payout += matchedStake * odds;
    }
  }
  return {
    stake,
    pricedStake,
    odds: pricedStake > 0 ? payout / pricedStake : Number.NaN
  };
}

function offerTotalStake(offer) {
  for (const key of [
    "stake", "size", "original-stake", "originalStake", "current-stake", "currentStake"
  ]) {
    const value = Number(offer?.[key]);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return Number.NaN;
}

function flatOfferMatchedObservation(offer) {
  let present = false;
  let flatMatched = 0;
  for (const key of [
    "stake-matched", "stakeMatched", "size-matched", "sizeMatched",
    "matched-size", "matchedSize", "matched-stake", "matchedStake"
  ]) {
    if (!Object.prototype.hasOwnProperty.call(offer || {}, key)) continue;
    const value = Number(offer?.[key]);
    if (!Number.isFinite(value) || value < 0) continue;
    present = true;
    if (value > flatMatched) flatMatched = value;
  }
  return { present, value: flatMatched };
}

function flatOfferMatchedSize(offer) {
  return flatOfferMatchedObservation(offer).value;
}

function offerMatchedSize(offer) {
  const flatMatched = flatOfferMatchedSize(offer);
  const nestedMatched = matchedBetTotals(offer).stake;
  const totalStake = offerTotalStake(offer);
  const remaining = offerRemaining(offer);
  const status = normalize(offer?.status || offer?.state);
  const terminalWithoutImplicitFill = /cancel|void|fail|flus|laps|dead|withdraw|closed|delet|remov|expir|anulado/.test(status);
  const impliedMatched = !terminalWithoutImplicitFill && Number.isFinite(totalStake) && Number.isFinite(remaining)
    ? Math.max(0, totalStake - Math.max(0, remaining))
    : 0;
  return Math.max(flatMatched, nestedMatched, impliedMatched);
}

function classifyOffer(offer) {
  const status = normalize(offer?.status || offer?.state);
  const remaining = offerRemaining(offer);
  const matched = offerMatchedSize(offer);
  if (/cancel|void|fail|flus|laps|dead|withdraw|closed|delet|remov|expir|anulado/.test(status)) return "cancelled";
  // Mantém a precedência segura da v2.0.2: `remaining` positivo prova que a
  // oferta ainda não terminou, mesmo se o texto de status vier como matched.
  if (Number.isFinite(remaining) && remaining >= 0.01) return matched >= 0.01 ? "partial" : "open";
  if (Number.isFinite(remaining) && remaining < 0.01 && matched >= 0.01) return "matched";
  if (
    Number.isFinite(remaining) && remaining < 0.01 && offerStake(offer) >= 0.01 &&
    (!status || /^(open|edited|delayed|pending|active|created|live|waiting|matched|filled|executed|settled|complete)$/.test(status))
  ) return "matched";
  if (/unmatched|partial/.test(status)) return status.includes("partial") && matched >= 0.01 ? "partial" : "open";
  if (/^(open|edited|delayed|pending|active|created|live|waiting)$/.test(status)) return "open";
  const filled = /^(matched|filled|executed|settled|complete)$/.test(status) ||
    status.endsWith("_matched") || status.startsWith("matched_");
  if (filled && (!Number.isFinite(remaining) || remaining < 0.01)) return "matched";
  if (!status && matched >= 0.01 && (!Number.isFinite(remaining) || remaining < 0.01)) return "matched";
  return matched < 0.01 ? "open" : "unknown";
}

function matchedBackTotals(offers, eventId, marketId, runnerIds) {
  const totals = runnerIds.map(() => 0);
  for (const offer of offers) {
    if (!normalize(offer?.side || offer?.type).includes("back")) continue;
    if (eventIdOf(offer) !== eventId || marketIdOf(offer) !== marketId) continue;
    const runnerId = runnerIdOf(offer);
    let matched = offerMatchedSize(offer);
    if (matched < 0.009 && classifyOffer(offer) === "matched") {
      matched = Number(offer?.stake ?? offer?.size ?? 0);
    }
    if (!(matched > 0)) continue;
    const index = runnerIds.indexOf(runnerId);
    if (index >= 0) totals[index] += matched;
  }
  return totals;
}

function isSurebetLegMatched(baseline, requestedStake, matchedNow) {
  return Number.isFinite(baseline) && baseline >= 0 && requestedStake > 0 &&
    Number.isFinite(matchedNow) && matchedNow + 0.009 >= baseline + requestedStake;
}

function reconciledLegMatched(exact, baseline, requestedStake, matchedNow) {
  // Totais agregados e acumulados de matched-bets não substituem o estado da
  // oferta própria: remaining positivo sempre mantém a perna pendente.
  return Boolean(exact && classifyOffer(exact) === "matched");
}

function reconciledBatchLegMatched(batch, strict, baseline, requestedStake, matchedNow) {
  // `batch`, `baseline` e `matchedNow` permanecem na assinatura por
  // compatibilidade com chamadas/testes antigos, mas um total por runner não
  // identifica a ordem dona do fill.
  return strict?.exact
    ? reconciledLegMatched(strict.exact, baseline, requestedStake, matchedNow)
    : false;
}

function offerOdds(offer) {
  for (const key of [
    "decimal-odds", "decimalOdds", "odds", "price", "current-odds", "currentOdds",
    "avg-decimal-odds-matched", "avgDecimalOddsMatched", "average-odds-matched", "averageOddsMatched"
  ]) {
    const value = Number(offer?.[key]);
    if (value >= 1.01) return value;
  }
  return Number.NaN;
}

function offerMatchedOdds(offer, fallback = Number.NaN) {
  const matched = explicitOfferMatchedOdds(offer);
  if (matched >= 1.01) return matched;
  const current = offerOdds(offer);
  return current >= 1.01 ? current : Number(fallback);
}

function flatOfferMatchedOdds(offer) {
  for (const key of [
    "avg-decimal-odds-matched", "avgDecimalOddsMatched",
    "average-odds-matched", "averageOddsMatched",
    "odds-matched", "oddsMatched", "matched-odds", "matchedOdds"
  ]) {
    const value = Number(offer?.[key]);
    if (value >= 1.01) return value;
  }
  return Number.NaN;
}

function explicitOfferMatchedOdds(offer) {
  const flat = flatOfferMatchedOdds(offer);
  if (flat >= 1.01) return flat;
  return matchedBetTotals(offer).odds;
}

function offerStake(offer, fallback = 0) {
  for (const key of [
    "remaining", "remaining-stake", "remainingStake", "stake-remaining", "stakeRemaining",
    "stake", "size", "current-stake", "currentStake", "original-stake", "originalStake"
  ]) {
    const value = Number(offer?.[key]);
    if (value > 0) return value;
  }
  return Number(fallback || 0);
}

function legTargetStake(leg) {
  return Math.max(0, Number(leg?.stake || 0));
}

function reconciledLegMatchedStake(
  leg,
  offer,
  state = classifyOffer(offer),
  targetStakeOverride = Number.NaN,
  allowRemainingInference = true
) {
  const override = Number(targetStakeOverride);
  const targetStake = override > 0 ? override : legTargetStake(leg);
  const previousMatched = Math.max(0, Number(leg?.matchedStake || 0));
  const observedMatched = offer ? offerMatchedSize(offer) : 0;
  const remaining = offer ? offerRemaining(offer) : Number.NaN;
  const impliedMatched = allowRemainingInference && (state === "open" || state === "partial") &&
    targetStake > 0 && Number.isFinite(remaining)
    ? Math.max(0, targetStake - Math.max(0, remaining))
    : 0;
  let matchedStake = Math.max(previousMatched, observedMatched, impliedMatched);
  // `matched` significa que a oferta corrente foi totalmente casada. A stake
  // contábil já incorpora qualquer redução legítima feita por um PUT anterior.
  if (state === "matched" && targetStake > 0) matchedStake = Math.max(matchedStake, targetStake);
  if (targetStake > 0) matchedStake = Math.min(Math.max(targetStake, previousMatched), matchedStake);
  return Math.max(0, matchedStake);
}

function reconciledLegMatchedOdds(leg, offer, matchedStake) {
  const previousMatched = Math.min(
    Math.max(0, Number(leg?.matchedStake || 0)),
    Math.max(0, Number(matchedStake || 0))
  );
  const previousOdds = Number(leg?.matchedOdds || 0);
  const plannedOdds = Number(leg?.odds || 0);
  const currentOdds = offer ? offerOdds(offer) : Number.NaN;
  const fallbackOdds = previousMatched > 0 && previousOdds >= 1.01
    ? previousOdds
    : plannedOdds >= 1.01
      ? plannedOdds
      : currentOdds;
  if (!offer || !(matchedStake > 0)) return fallbackOdds;

  // A média top-level da exchange representa o fill acumulado e é autoritativa.
  const flatOdds = flatOfferMatchedOdds(offer);
  if (flatOdds >= 1.01) return flatOdds;

  const nested = matchedBetTotals(offer);
  if (nested.stake > 0 && nested.odds >= 1.01) {
    // Se a lista cobre todo o acumulado, sua média pode ser usada diretamente.
    if (
      Math.abs(nested.stake - matchedStake) < 0.01 &&
      Math.abs(nested.pricedStake - matchedStake) < 0.01
    ) return nested.odds;

    // Em snapshots delta-only, combina somente o novo fragmento com o que já
    // estava persistido. Assim a odd do último fill não substitui a média toda.
    const delta = Math.max(0, Number(matchedStake) - previousMatched);
    if (
      delta >= 0.009 && Math.abs(nested.stake - delta) < 0.01 &&
      nested.pricedStake + 0.009 >= delta &&
      previousMatched > 0 && previousOdds >= 1.01
    ) {
      return ((previousMatched * previousOdds) + (delta * nested.odds)) / matchedStake;
    }
  }

  const delta = Math.max(0, Number(matchedStake) - previousMatched);
  if (delta >= 0.009 && previousMatched > 0 && previousOdds >= 1.01 && currentOdds >= 1.01) {
    return ((previousMatched * previousOdds) + (delta * currentOdds)) / matchedStake;
  }
  return fallbackOdds;
}

function exactOfferForLeg(offers, leg, runnerId) {
  const expectedOfferId = textId(leg?.offerId);
  const expectedBetId = textId(leg?.betId);
  if (!expectedOfferId && !expectedBetId) return null;
  const candidates = (offers || []).filter((offer) =>
    !runnerIdOf(offer) || runnerIdOf(offer) === runnerId
  );
  const unique = (predicate) => {
    const matches = candidates.filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  };

  // O offerId é a identidade primária quando existe. Só cai para betId ou
  // aliases cruzados se a forma correspondente não localizar uma oferta
  // única. Isso evita que um betId repetido roube um offerId inequívoco.
  if (expectedOfferId) {
    const byOfferId = unique((offer) => offerId(offer) === expectedOfferId);
    if (byOfferId) return byOfferId;
  }
  if (expectedBetId) {
    const byBetId = unique((offer) => betId(offer) === expectedBetId);
    if (byBetId) return byBetId;
  }
  const crossAlias = unique((offer) =>
    (expectedOfferId && betId(offer) === expectedOfferId) ||
    (expectedBetId && offerId(offer) === expectedBetId)
  );
  return crossAlias || null;
}

function isExactBackOfferForLeg(offer, batch, leg) {
  if (!offer || !(offerId(offer) || betId(offer))) return false;
  return eventIdOf(offer) === textId(batch?.eventId) &&
    marketIdOf(offer) === textId(batch?.marketId) &&
    runnerIdOf(offer) === textId(leg?.runnerId) &&
    offerCustomerRefCompatible(offer, batch, leg) &&
    normalize(offer?.side || offer?.type).includes("back");
}

function observedOfferTotalStake(offer) {
  const explicit = offerTotalStake(offer);
  if (Number.isFinite(explicit)) return explicit;
  const remaining = offerRemaining(offer);
  if (!Number.isFinite(remaining)) return Number.NaN;
  return Math.max(0, remaining) + Math.max(0, offerMatchedSize(offer));
}

function offerEntryFingerprintCompatible(offer, leg) {
  const expectedStakeCents = Math.round(Number(leg?.entryStake ?? leg?.stake) * 100);
  const observedStakeCents = Math.round(observedOfferTotalStake(offer) * 100);
  const expectedOdds = Number(leg?.entryOdds ?? leg?.odds);
  const observedOdds = offerOdds(offer);
  return Number.isFinite(expectedStakeCents) && expectedStakeCents >= Math.round(MIN_STAKE * 100) &&
    Number.isFinite(observedStakeCents) && observedStakeCents === expectedStakeCents &&
    expectedOdds >= 1.01 && observedOdds >= 1.01 &&
    Math.abs(observedOdds - expectedOdds) <= 0.0001;
}

function offerCustomerRefCompatible(offer, batch, leg) {
  const expected = textId(leg?.ownerCustomerRef || batch?.id);
  const observed = customerRefOf(offer);
  if (!expected) return true;
  if (observed) return observed === expected;
  // Algumas implantações omitem customer-ref no GET. Nesse caso o ID só
  // continua autoritativo se já foi vinculado por resposta/ref confiável ou se
  // a assinatura imutável odd + stake do POST também coincide.
  return legHasTrustedIdentity(leg) || offerEntryFingerprintCompatible(offer, leg);
}

function trackedBatchOrders(batch) {
  return [
    ...(Array.isArray(batch?.legs) ? batch.legs : []),
    ...(Array.isArray(batch?.finalReview?.adjustments) ? batch.finalReview.adjustments : [])
  ];
}

function expectedOfferSide(item) {
  const side = normalize(item?.side);
  return side === "lay" ? "lay" : "back";
}

function isExactOwnedOfferForLeg(offer, batch, leg) {
  if (!offer || !(offerId(offer) || betId(offer))) return false;
  return eventIdOf(offer) === textId(batch?.eventId) &&
    marketIdOf(offer) === textId(batch?.marketId) &&
    runnerIdOf(offer) === textId(leg?.runnerId) &&
    offerCustomerRefCompatible(offer, batch, leg) &&
    normalize(offer?.side || offer?.type).includes(expectedOfferSide(leg));
}

function strictExactOfferForLeg(offers, batch, leg) {
  const hasExpectedIds = Boolean(textId(leg?.offerId) || textId(leg?.betId));
  const candidate = exactOfferForLeg(offers, leg, textId(leg?.runnerId));
  const expectedPrimaryId = textId(leg?.offerId);
  const candidatePrimaryId = offerId(candidate);
  const expectedRef = textId(leg?.ownerCustomerRef || batch?.id);
  const observedRef = customerRefOf(candidate);
  const primaryIdMismatch = Boolean(
    expectedPrimaryId && candidatePrimaryId && candidatePrimaryId !== expectedPrimaryId
  );
  // Se o offerId primário conhecido sumiu, um betId reaproveitado não pode
  // apontar silenciosamente para outra oferta primária. Apenas a ref atual do
  // próprio lote autoriza essa remigração de ID.
  const primaryIdentityCompatible = !primaryIdMismatch || Boolean(
    expectedRef && observedRef && observedRef === expectedRef
  );
  const exact = primaryIdentityCompatible && isExactOwnedOfferForLeg(candidate, batch, leg)
    ? candidate
    : null;
  return { hasExpectedIds, candidate, exact };
}

function pendingRepriceObservation(batch, leg, exact, remaining, currentOdds) {
  if (!batch?.pendingReprice || !exact) return null;
  const targets = Array.isArray(batch?.pendingReprice?.offers) ? batch.pendingReprice.offers : [];
  const exactIds = [offerId(exact), betId(exact)];
  const target = targets.find((item) =>
    textId(item?.runnerId) === textId(leg?.runnerId) &&
    exactIds.includes(textId(item?.id))
  );
  if (!target) return null;

  const targetRemaining = Math.max(0, Number(target.stake || 0));
  const previousRemaining = Math.max(0, Number(target.currentStake || 0));
  const targetOdds = Number(target.odds || 0);
  const previousOdds = Number(target.currentOdds || 0);
  const stakeChanged = Math.abs(previousRemaining - targetRemaining) >= 0.009;
  const oddsChanged = Math.abs(previousOdds - targetOdds) > 0.0001;
  const stakeApplied = !stakeChanged ||
    Math.abs(Number(remaining) - targetRemaining) < 0.009 ||
    Number(remaining) + 0.009 < targetRemaining;
  const oddsApplied = Math.abs(Number(currentOdds) - targetOdds) <= 0.0001;
  const exactStake = offerTotalStake(exact);
  // `remaining < alvo` também pode ser apenas um fill novo da oferta antiga.
  // Para trocar o alvo contábil, exige uma prova dos valores do PUT: remaining
  // sozinho não basta; usa a stake da oferta editada ou a nova odd atômica.
  const stakeValueProven = !stakeChanged ||
    (Number.isFinite(exactStake) && Math.abs(exactStake - targetRemaining) < 0.009) ||
    (oddsChanged && oddsApplied && Number(remaining) <= targetRemaining + 0.009);
  const valuesApplied = oddsApplied && stakeValueProven;
  const editedTargetStake = Math.max(0, Number(target.matchedBefore || 0)) + targetRemaining;
  const preEditTargetStake = Math.max(0, Number(target.matchedBefore || 0)) + previousRemaining;
  const persistedMatched = Math.max(0, Number(leg?.matchedStake || 0));
  const flatMatched = flatOfferMatchedObservation(exact);
  const cumulativeMatched = flatMatched.value;
  const normalizedRemaining = Number.isFinite(Number(remaining))
    ? Math.max(0, Number(remaining))
    : classifyOffer(exact) === "matched"
      ? 0
      : Number.NaN;
  const observedTargetStake = cumulativeMatched > 0
    ? cumulativeMatched + (Number.isFinite(normalizedRemaining) ? normalizedRemaining : 0)
    : 0;
  const expectedPostEditMatched = Number.isFinite(normalizedRemaining)
    ? Math.max(0, targetRemaining - normalizedRemaining)
    : 0;
  const nestedMatched = matchedBetTotals(exact);
  const minimumCumulativeMatched = Math.max(
    persistedMatched,
    Number(target.matchedBefore || 0) + expectedPostEditMatched,
    nestedMatched.stake
  );
  const cumulativeDelta = Math.max(0, cumulativeMatched - persistedMatched);
  const cumulativeOddsProven = cumulativeDelta < 0.009 ||
    flatOfferMatchedOdds(exact) >= 1.01 ||
    (
      Math.abs(nestedMatched.stake - cumulativeDelta) < 0.01 &&
      nestedMatched.pricedStake + 0.009 >= cumulativeDelta
    ) ||
    (
      Math.abs(nestedMatched.stake - cumulativeMatched) < 0.01 &&
      nestedMatched.pricedStake + 0.009 >= cumulativeMatched
    );
  const cumulativeProof = flatMatched.present &&
    cumulativeMatched + 0.009 >= minimumCumulativeMatched &&
    observedTargetStake <= preEditTargetStake + 0.009 &&
    cumulativeOddsProven;
  // Quando o PUT reduz stake, `matched-bets` pode conter só o último fragmento
  // e ocultar um fill ocorrido antes de a edição ser aplicada. Sem um campo
  // cumulativo coerente de stake e odd, o total pós-PUT é indistinguível e o
  // recibo não pode ser encerrado automaticamente.
  const interleavedWithoutCumulativeProof = valuesApplied && stakeChanged && !cumulativeProof;
  const dynamicTargetStake = Math.max(editedTargetStake, persistedMatched, observedTargetStake);
  return {
    target,
    stakeApplied,
    oddsApplied,
    valuesApplied,
    ambiguous: (
      stakeChanged && !oddsChanged && !stakeValueProven && !Number.isFinite(exactStake)
    ) || interleavedWithoutCumulativeProof,
    // Fills ocorridos entre o GET pré-PUT e a aplicação da edição pertencem à
    // mesma oferta. O acumulado explícito da exchange nunca pode ser limitado
    // pelo alvo que foi calculado antes desses fills.
    targetStake: preEditTargetStake > 0
      ? Math.min(preEditTargetStake, dynamicTargetStake)
      : dynamicTargetStake
  };
}

function rebindOwnedOffers(batch, offers, claimedByOtherBatches = new Set()) {
  let changed = false;
  for (const leg of trackedBatchOrders(batch)) {
    const rejectedKeys = new Set(
      (Array.isArray(leg?.rejectedOfferKeys) ? leg.rejectedOfferKeys : []).map(textId)
    );
    const existing = strictExactOfferForLeg(offers, batch, leg).exact;
    if (existing) {
      const currentIdentityKey = offerIdentityKey(existing);
      const observedRef = customerRefOf(existing);
      const expectedRef = textId(leg?.ownerCustomerRef || batch?.id);
      const refConfirmed = Boolean(observedRef && expectedRef && observedRef === expectedRef);
      if (refConfirmed) {
        const currentOfferId = offerId(existing);
        const currentBetId = betId(existing);
        if (currentOfferId && textId(leg.offerId) !== currentOfferId) {
          leg.offerId = currentOfferId;
          changed = true;
        }
        if (currentBetId && textId(leg.betId) !== currentBetId) {
          leg.betId = currentBetId;
          changed = true;
        }
        if (!leg.identityConfirmed || leg.identitySource !== "customer-ref" || leg.identityConflict) {
          leg.identityConfirmed = true;
          leg.identitySource = "customer-ref";
          delete leg.identityConflict;
          delete leg.identityConflictKind;
          changed = true;
        }
      }
      if (!leg.identityConfirmed && (
        refConfirmed ||
        (
          !leg.identityConflict &&
          !claimedByOtherBatches.has(currentIdentityKey) &&
          !rejectedKeys.has(currentIdentityKey) &&
          offerEntryFingerprintCompatible(existing, leg)
        )
      )) {
        leg.identityConfirmed = true;
        leg.identitySource = customerRefOf(existing) ? "customer-ref" : "entry-signature";
        delete leg.identityConflict;
        delete leg.identityConflictKind;
        changed = true;
      }
      continue;
    }
    const ownerRef = textId(leg?.ownerCustomerRef);
    const baseCandidates = (offers || []).filter((offer) =>
      (offerId(offer) || betId(offer)) &&
      customerRefOf(offer) === ownerRef &&
      eventIdOf(offer) === textId(batch.eventId) &&
      marketIdOf(offer) === textId(batch.marketId) &&
      runnerIdOf(offer) === textId(leg.runnerId) &&
      normalize(offer?.side || offer?.type).includes(expectedOfferSide(leg))
    );
    let candidates = ownerRef ? baseCandidates : [];
    let source = "customer-ref";
    if (
      !candidates.length &&
      batch?.mutation?.phase !== "prepared" &&
      !leg?.identityConflict
    ) {
      candidates = (offers || []).filter((offer) => {
        const identityKey = offerIdentityKey(offer);
        const storedPrimaryId = textId(leg?.offerId);
        const observedPrimaryId = offerId(offer);
        return identityKey &&
          (!storedPrimaryId || !observedPrimaryId || observedPrimaryId === storedPrimaryId) &&
          !claimedByOtherBatches.has(identityKey) &&
          !rejectedKeys.has(identityKey) &&
          !customerRefOf(offer) &&
          eventIdOf(offer) === textId(batch.eventId) &&
          marketIdOf(offer) === textId(batch.marketId) &&
          runnerIdOf(offer) === textId(leg.runnerId) &&
          normalize(offer?.side || offer?.type).includes(expectedOfferSide(leg)) &&
          offerEntryFingerprintCompatible(offer, leg);
      });
      source = "entry-signature";
    }
    if (candidates.length !== 1) continue;
    const oid = offerId(candidates[0]);
    const bid = betId(candidates[0]);
    if (!oid && !bid) continue;
    if (oid) leg.offerId = oid;
    if (bid) leg.betId = bid;
    leg.identityConfirmed = true;
    leg.identitySource = source;
    delete leg.identityConflict;
    delete leg.identityConflictKind;
    changed = true;
  }
  if (changed && batch.state === "confirmation-unknown" && batch.legs.every((leg) => leg.offerId || leg.betId)) {
    batch.state = "accepted";
    batch.lastError = "";
    batch.mutation = { ...batch.mutation, phase: "accepted-via-customer-ref", reboundAt: Date.now() };
  }
  return changed;
}

function claimedOfferIdsByOtherBatches(batches, currentBatchId) {
  const claimed = new Set();
  for (const [batchId, batch] of Object.entries(batches || {})) {
    if (textId(batchId) === textId(currentBatchId) || textId(batch?.id) === textId(currentBatchId)) continue;
    for (const leg of trackedBatchOrders(batch)) {
      const identityKey = offerIdentityKey(leg);
      if (identityKey) claimed.add(identityKey);
    }
  }
  return claimed;
}

function duplicateOfferClaimDenials(batches, offers) {
  const claims = [];
  for (const [storageId, batch] of Object.entries(batches || {})) {
    trackedBatchOrders(batch).forEach((leg, legIndex) => {
      const ids = [...new Set([textId(leg?.offerId), textId(leg?.betId)].filter(Boolean))];
      if (!ids.length) return;
      const claim = {
        storageId,
        batch,
        leg,
        legIndex,
        key: `${textId(batch?.id || storageId)}:${legIndex}:${textId(leg?.runnerId)}`,
        ids,
        identityKey: offerIdentityKey(leg)
      };
      claims.push(claim);
    });
  }

  // Resolve primeiro cada claim para a entidade física da oferta. O offerId
  // explícito tem precedência sobre betId; aliases só entram quando a forma
  // primária não basta. Assim detecta offerId/betId cruzados sem fundir duas
  // ofertas que porventura exponham um betId repetido.
  const claimGroups = new Map();
  const appendClaim = (key, claim, offer = null) => {
    if (!claimGroups.has(key)) claimGroups.set(key, { offer, claims: [] });
    claimGroups.get(key).claims.push(claim);
  };
  for (const claim of claims) {
    const exact = exactOfferForLeg(offers || [], claim.leg, textId(claim.leg?.runnerId));
    if (exact) {
      appendClaim(`resolved:${offerIdentityKey(exact)}`, claim, exact);
      continue;
    }
    appendClaim(`unresolved:${claim.identityKey}`, claim);
  }

  const denied = new Map();
  for (const group of claimGroups.values()) {
    const groupedClaims = [...new Map(group.claims.map((claim) => [claim.key, claim])).values()];
    if (new Set(groupedClaims.map((claim) => textId(claim.batch?.id || claim.storageId))).size < 2) continue;
    const scored = groupedClaims.map((claim) => {
      const candidate = group.offer || exactOfferForLeg(
        offers || [],
        claim.leg,
        textId(claim.leg?.runnerId)
      );
      const exact = candidate &&
        eventIdOf(candidate) === textId(claim.batch?.eventId) &&
        marketIdOf(candidate) === textId(claim.batch?.marketId) &&
        runnerIdOf(candidate) === textId(claim.leg?.runnerId) &&
        normalize(candidate?.side || candidate?.type).includes(expectedOfferSide(claim.leg))
        ? candidate
        : null;
      const expectedRef = textId(claim.leg?.ownerCustomerRef || claim.batch?.id);
      const observedRef = customerRefOf(exact);
      const trustedIdentity = ["customer-ref", "entry-signature"].includes(
        String(claim.leg?.identitySource || "")
      );
      const score = exact && expectedRef && observedRef === expectedRef
        ? 5
        : exact && claim.leg?.identityConfirmed === true && trustedIdentity
          ? 4
        : exact && !observedRef && offerEntryFingerprintCompatible(exact, claim.leg)
          ? 3
          : exact && claim.leg?.identityConfirmed === true
            ? 1
            : 0;
      return {
        ...claim,
        score,
        conflictingOfferKeys: [group.offer ? offerIdentityKey(group.offer) : claim.identityKey].filter(Boolean)
      };
    });
    const highest = Math.max(...scored.map((claim) => claim.score));
    const winners = scored.filter((claim) => claim.score === highest && claim.score >= 2);
    for (const claim of scored) {
      if (winners.length === 1 && claim.key === winners[0].key) continue;
      const previous = denied.get(claim.key);
      denied.set(claim.key, {
        ...claim,
        conflictingOfferKeys: [...new Set([
          ...(previous?.conflictingOfferKeys || []),
          ...(claim.conflictingOfferKeys || [])
        ])]
      });
    }
  }
  return [...denied.values()];
}

function quarantineDuplicateOfferClaims(batches, offers) {
  const denied = duplicateOfferClaimDenials(batches, offers);
  const affected = new Set();
  for (const claim of denied) {
    claim.leg.rejectedOfferKeys = [...new Set([
      ...(Array.isArray(claim.leg.rejectedOfferKeys) ? claim.leg.rejectedOfferKeys : []),
      ...(claim.conflictingOfferKeys || [])
    ].map(textId).filter(Boolean))].slice(-BATCH_REJECTED_OFFER_ID_LIMIT);
    delete claim.leg.offerId;
    delete claim.leg.betId;
    delete claim.leg.identityConfirmed;
    claim.leg.identityConflict = true;
    claim.leg.identityConflictKind = "duplicate-offer";
    claim.leg.offerState = "identity-conflict";
    claim.leg.matched = false;
    affected.add(textId(claim.batch?.id || claim.storageId));
  }
  for (const batchId of affected) {
    const batch = Object.values(batches || {}).find((value) => textId(value?.id) === batchId);
    if (!batch) continue;
    batch.state = "confirmation-unknown";
    batch.lastError = "Conflito de identidade: um ID de oferta apareceu em mais de um lote; aguardando odd e stake exclusivas";
  }
  return { changed: denied.length > 0, denied, affected };
}

function immutableEntrySignatureKey(batch, leg) {
  const stakeCents = Math.round(Number(leg?.entryStake ?? leg?.stake) * 100);
  const odds = Number(leg?.entryOdds ?? leg?.odds);
  if (!Number.isFinite(stakeCents) || stakeCents < 0 || !(odds >= 1.01)) return "";
  return [
    textId(batch?.eventId),
    textId(batch?.marketId),
    textId(leg?.runnerId),
    expectedOfferSide(leg),
    odds.toFixed(4),
    stakeCents
  ].join(":");
}

function legHasTrustedIdentity(leg) {
  return leg?.identityConfirmed === true &&
    ["customer-ref", "entry-signature"].includes(String(leg?.identitySource || ""));
}

function sameTrackedLegStructure(leftBatch, leftLeg, rightBatch, rightLeg) {
  return textId(leftBatch?.eventId) === textId(rightBatch?.eventId) &&
    textId(leftBatch?.marketId) === textId(rightBatch?.marketId) &&
    textId(leftLeg?.runnerId) === textId(rightLeg?.runnerId) &&
    expectedOfferSide(leftLeg) === expectedOfferSide(rightLeg);
}

function trustedPeerCouldHaveRepricedToEntry(peer, claim) {
  const entryStakeCents = Math.round(Number(claim?.leg?.entryStake ?? claim?.leg?.stake) * 100);
  if (!Number.isFinite(entryStakeCents)) return false;
  const peerEntryStakeCents = Math.round(
    Number(peer?.leg?.entryStake ?? peer?.leg?.stake) * 100
  );
  const peerCurrentStakeCents = Math.round(Number(peer?.leg?.stake) * 100);
  const persistedRepriceEvidence = Number(peer?.leg?.repriceCount || 0) > 0 ||
    Number(peer?.leg?.repricedFrom || 0) >= 1.01 ||
    (
      Number.isFinite(peerEntryStakeCents) && Number.isFinite(peerCurrentStakeCents) &&
      peerEntryStakeCents !== peerCurrentStakeCents
    );
  if (persistedRepriceEvidence && peerCurrentStakeCents === entryStakeCents) return true;

  return (Array.isArray(peer?.batch?.pendingReprice?.offers)
    ? peer.batch.pendingReprice.offers
    : []).some((target) =>
      textId(target?.runnerId) === textId(peer?.leg?.runnerId) &&
      Math.round(
        (Math.max(0, Number(target?.matchedBefore || 0)) +
          Math.max(0, Number(target?.stake || 0))) * 100
      ) === entryStakeCents
    );
}

function quarantineAmbiguousOfferAliases(batches, offers) {
  const claims = Object.entries(batches || {}).flatMap(([storageId, batch]) =>
    hasLegacyFinalReview(batch)
      ? []
      : (Array.isArray(batch?.legs) ? batch.legs : []).map((leg) => ({ storageId, batch, leg }))
  );
  let changed = false;
  const affected = new Set();

  for (const claim of claims) {
    if (legHasTrustedIdentity(claim.leg)) continue;
    const expectedRef = textId(claim.leg?.ownerCustomerRef || claim.batch?.id);
    const structurallyMatches = (offer) =>
      eventIdOf(offer) === textId(claim.batch?.eventId) &&
      marketIdOf(offer) === textId(claim.batch?.marketId) &&
      runnerIdOf(offer) === textId(claim.leg?.runnerId) &&
      normalize(offer?.side || offer?.type).includes(expectedOfferSide(claim.leg));
    const refCandidates = (offers || []).filter((offer) =>
      expectedRef && customerRefOf(offer) === expectedRef && structurallyMatches(offer)
    );
    if (refCandidates.length === 1) continue;
    const allFingerprintCandidates = (offers || []).filter((offer) =>
      !customerRefOf(offer) && structurallyMatches(offer) &&
      offerEntryFingerprintCompatible(offer, claim.leg)
    );
    const linkedCandidate = exactOfferForLeg(
      offers || [],
      claim.leg,
      textId(claim.leg?.runnerId)
    );
    const fingerprintCandidates = linkedCandidate && allFingerprintCandidates.includes(linkedCandidate)
      ? [linkedCandidate]
      : allFingerprintCandidates;
    if (!fingerprintCandidates.length) continue;

    const trustedPeers = claims.filter((peer) =>
      textId(peer.batch?.id || peer.storageId) !== textId(claim.batch?.id || claim.storageId) &&
      legHasTrustedIdentity(peer.leg) &&
      sameTrackedLegStructure(claim.batch, claim.leg, peer.batch, peer.leg) &&
      trustedPeerCouldHaveRepricedToEntry(peer, claim)
    );
    if (!trustedPeers.length) continue;
    const peerOffers = trustedPeers.map((peer) =>
      strictExactOfferForLeg(offers || [], peer.batch, peer.leg).exact
    );
    const peerMissingFromSnapshot = peerOffers.some((offer) => !offer);
    const candidateWithoutPrimaryId = fingerprintCandidates.some((offer) => !offerId(offer));
    const candidate = fingerprintCandidates.length === 1 ? fingerprintCandidates[0] : null;
    const candidatePrimaryId = offerId(candidate);
    const safelySeparated = Boolean(
      candidatePrimaryId &&
      peerOffers.length === trustedPeers.length &&
      peerOffers.every((offer) => offerId(offer) && offerId(offer) !== candidatePrimaryId)
    );
    if (safelySeparated) {
      if (claim.leg.identityConflictKind === "ambiguous-offer-alias") {
        const safeKey = offerIdentityKey(candidate);
        const retained = (Array.isArray(claim.leg.rejectedOfferKeys)
          ? claim.leg.rejectedOfferKeys
          : []).map(textId).filter((key) => key && key !== safeKey);
        if (retained.length) claim.leg.rejectedOfferKeys = retained;
        else delete claim.leg.rejectedOfferKeys;
        delete claim.leg.identityConflict;
        delete claim.leg.identityConflictKind;
        if (claim.leg.offerState === "identity-conflict") claim.leg.offerState = "unknown";
        changed = true;
      }
      continue;
    }
    if (!peerMissingFromSnapshot && !candidateWithoutPrimaryId) continue;

    const previousKeys = Array.isArray(claim.leg.rejectedOfferKeys)
      ? claim.leg.rejectedOfferKeys.map(textId).filter(Boolean)
      : [];
    const nextKeys = [...new Set([
      ...previousKeys,
      ...fingerprintCandidates.map(offerIdentityKey).filter(Boolean)
    ])].slice(-BATCH_REJECTED_OFFER_ID_LIMIT);
    if (
      claim.leg.identityConflict !== true ||
      claim.leg.identityConflictKind !== "ambiguous-offer-alias" ||
      nextKeys.join("|") !== previousKeys.join("|") ||
      claim.leg.identityConfirmed === true
    ) changed = true;
    claim.leg.rejectedOfferKeys = nextKeys;
    claim.leg.identityConflict = true;
    claim.leg.identityConflictKind = "ambiguous-offer-alias";
    claim.leg.offerState = "identity-conflict";
    claim.leg.matched = false;
    delete claim.leg.identityConfirmed;
    affected.add(textId(claim.batch?.id || claim.storageId));
  }

  for (const batchId of affected) {
    const batch = Object.values(batches || {}).find((value) => textId(value?.id) === batchId);
    if (!batch) continue;
    batch.state = "confirmation-unknown";
    batch.lastError = "Conflito de identidade: alias sem correlação exclusiva com uma oferta já autenticada";
  }
  return { changed, affected };
}

function quarantineObservedFingerprintConflicts(batches, offers) {
  const claims = Object.entries(batches || {}).flatMap(([storageId, batch]) =>
    hasLegacyFinalReview(batch)
      ? []
      : (Array.isArray(batch?.legs) ? batch.legs : []).map((leg) => ({ storageId, batch, leg }))
  );
  let changed = false;
  const affected = new Set();
  for (const offer of offers || []) {
    const identityKey = offerIdentityKey(offer);
    if (!identityKey) continue;
    const structurallyMatches = (claim) =>
      eventIdOf(offer) === textId(claim.batch?.eventId) &&
      marketIdOf(offer) === textId(claim.batch?.marketId) &&
      runnerIdOf(offer) === textId(claim.leg?.runnerId) &&
      normalize(offer?.side || offer?.type).includes(expectedOfferSide(claim.leg));
    const owners = claims.filter((claim) => {
      if (!structurallyMatches(claim)) return false;
      const exact = exactOfferForLeg(offers || [], claim.leg, textId(claim.leg?.runnerId));
      if (!exact || offerIdentityKey(exact) !== identityKey) return false;
      const observedRef = customerRefOf(offer);
      const expectedRef = textId(claim.leg?.ownerCustomerRef || claim.batch?.id);
      return Boolean(observedRef && expectedRef && observedRef === expectedRef) ||
        (!observedRef && legHasTrustedIdentity(claim.leg));
    });
    if (owners.length !== 1) continue;
    const ownerBatchId = textId(owners[0].batch?.id || owners[0].storageId);
    for (const claim of claims) {
      if (textId(claim.batch?.id || claim.storageId) === ownerBatchId) continue;
      if (!structurallyMatches(claim) || !offerEntryFingerprintCompatible(offer, claim.leg)) continue;
      const ownExact = exactOfferForLeg(offers || [], claim.leg, textId(claim.leg?.runnerId));
      if (ownExact && offerIdentityKey(ownExact) !== identityKey) continue;
      if (claim.leg.identityConflictKind === "duplicate-offer") continue;
      if (
        claim.leg.identityConflict !== true ||
        claim.leg.identityConflictKind !== "duplicate-entry-signature" ||
        claim.leg.identityConfirmed === true
      ) changed = true;
      claim.leg.identityConflict = true;
      claim.leg.identityConflictKind = "duplicate-entry-signature";
      delete claim.leg.identityConfirmed;
      affected.add(textId(claim.batch?.id || claim.storageId));
    }
  }
  for (const batchId of affected) {
    const batch = Object.values(batches || {}).find((value) => textId(value?.id) === batchId);
    if (!batch) continue;
    batch.state = "confirmation-unknown";
    batch.lastError = "Conflito de identidade: fingerprint coincide com oferta já autenticada de outro lote";
  }
  return { changed, affected };
}

function quarantineAmbiguousEntrySignatures(batches, offers) {
  const groups = new Map();
  for (const [storageId, batch] of Object.entries(batches || {})) {
    // Ajustes legados já têm baseFills congelados e identidade própria; não
    // participam da correlação entre os três POSTs originais de novos lotes.
    if (hasLegacyFinalReview(batch)) continue;
    (Array.isArray(batch?.legs) ? batch.legs : []).forEach((leg, legIndex) => {
      const signature = immutableEntrySignatureKey(batch, leg);
      if (!signature) return;
      if (!groups.has(signature)) groups.set(signature, []);
      groups.get(signature).push({ storageId, batch, leg, legIndex });
    });
  }

  let changed = false;
  const affected = new Set();
  for (const claims of groups.values()) {
    if (new Set(claims.map((claim) => textId(claim.batch?.id || claim.storageId))).size < 2) continue;
    const evidence = claims.map((claim) => {
      const candidate = exactOfferForLeg(offers || [], claim.leg, textId(claim.leg?.runnerId));
      const exact = candidate &&
        eventIdOf(candidate) === textId(claim.batch?.eventId) &&
        marketIdOf(candidate) === textId(claim.batch?.marketId) &&
        runnerIdOf(candidate) === textId(claim.leg?.runnerId) &&
        normalize(candidate?.side || candidate?.type).includes(expectedOfferSide(claim.leg))
        ? candidate
        : null;
      const observedRef = customerRefOf(exact);
      const expectedRef = textId(claim.leg?.ownerCustomerRef || claim.batch?.id);
      const currentRefExact = Boolean(observedRef && expectedRef && observedRef === expectedRef);
      const trustedPersisted = !observedRef && legHasTrustedIdentity(claim.leg);
      const currentFingerprintExact = Boolean(
        exact && !observedRef && offerEntryFingerprintCompatible(exact, claim.leg)
      );
      return {
        ...claim,
        exact,
        identityKey: offerIdentityKey(exact),
        strongReliable: Boolean(exact && (currentRefExact || trustedPersisted)),
        reliable: Boolean(exact && (currentRefExact || trustedPersisted || currentFingerprintExact)),
        currentRefExact
      };
    });
    const reliableKeyCounts = new Map();
    for (const claim of evidence.filter((item) => item.reliable && item.identityKey)) {
      reliableKeyCounts.set(claim.identityKey, Number(reliableKeyCounts.get(claim.identityKey) || 0) + 1);
    }
    const allReliablySeparated = evidence.every((claim) => claim.reliable && claim.identityKey) &&
      reliableKeyCounts.size === evidence.length;

    for (const claim of evidence) {
      const uniquelyProvenOwner = claim.strongReliable &&
        Number(reliableKeyCounts.get(claim.identityKey) || 0) === 1;
      if (allReliablySeparated || uniquelyProvenOwner) {
        if (claim.leg.identityConflictKind === "duplicate-entry-signature") {
          delete claim.leg.identityConflict;
          delete claim.leg.identityConflictKind;
          changed = true;
        }
        continue;
      }
      if (claim.leg.identityConflictKind !== "duplicate-offer") {
        claim.leg.identityConflict = true;
        claim.leg.identityConflictKind = "duplicate-entry-signature";
        delete claim.leg.identityConfirmed;
        affected.add(textId(claim.batch?.id || claim.storageId));
        changed = true;
      }
    }
  }
  for (const batchId of affected) {
    const batch = Object.values(batches || {}).find((value) => textId(value?.id) === batchId);
    if (!batch) continue;
    batch.state = "confirmation-unknown";
    batch.lastError = "Conflito de identidade: lotes antigos têm a mesma odd e stake sem prova exclusiva";
  }
  return { changed, affected };
}

function pendingLegStates(batch, offers) {
  return batch.legs.map((leg) => {
    const strict = strictExactOfferForLeg(offers, batch, leg);
    const exact = strict.exact;
    const exactValid = Boolean(exact);
    const exactRequired = batch?.requiresExactConfirmation === true || strict.hasExpectedIds;
    const rawRemaining = exactValid ? offerRemaining(exact) : Number.NaN;
    const currentOdds = exactValid ? offerOdds(exact) : Number(leg.odds || 0);
    const pendingReprice = pendingRepriceObservation(
      batch,
      leg,
      exact,
      rawRemaining,
      currentOdds
    );
    const preEditTargetStake = pendingReprice
      ? Math.max(0, Number(pendingReprice.target?.matchedBefore || 0)) +
        Math.max(0, Number(pendingReprice.target?.currentStake || 0))
      : 0;
    const targetStake = pendingReprice?.valuesApplied
      ? pendingReprice.targetStake
      : pendingReprice
        ? Math.max(legTargetStake(leg), preEditTargetStake)
        : legTargetStake(leg);
    // Um estado persistido nunca substitui o GET quando este lote exige os IDs
    // próprios. Sem a oferta exata, a perna permanece desconhecida/pendente.
    let state = exactValid
      ? classifyOffer(exact)
      : (!exactRequired && leg.matched ? "matched" : "missing");
    let matchedStake = exactValid
      ? reconciledLegMatchedStake(
          leg,
          exact,
          state,
          targetStake,
          pendingReprice?.ambiguous !== true
        )
      : Math.max(0, Number(leg.matchedStake || 0));
    if (!exactValid && !exactRequired && leg.matched) matchedStake = targetStake;
    const matchedOdds = exactValid
      ? reconciledLegMatchedOdds(leg, exact, matchedStake)
      : Number(leg.matchedOdds || leg.odds || 0);
    if (state === "open" && matchedStake >= 0.009) state = "partial";
    const remaining = (state === "open" || state === "partial")
      ? (Number.isFinite(rawRemaining)
          ? Math.max(0, rawRemaining)
          : Math.max(0, targetStake - matchedStake))
      : 0;
    const accountingRemaining = (state === "open" || state === "partial")
      ? Math.min(remaining, Math.max(0, targetStake - matchedStake))
      : 0;
    const snapshotConsistent = pendingReprice?.ambiguous !== true && !(
      exactValid && (state === "open" || state === "partial") &&
      matchedStake + remaining > targetStake + 0.009
    );
    return {
      leg,
      strict,
      exact,
      exactValid,
      state,
      matchedStake,
      matchedOdds,
      remaining,
      accountingRemaining,
      snapshotConsistent,
      targetStake,
      pendingReprice,
      currentOdds
    };
  });
}

function entryOddsByRunner(batch) {
  const proof = Array.isArray(batch?.mutation?.payloadProof?.offers)
    ? batch.mutation.payloadProof.offers
    : [];
  const source = proof.length === batch?.legs?.length ? proof : (batch?.legs || []);
  return new Map(source.map((item) => [
    textId(item?.runnerId ?? item?.["runner-id"]),
    Number(item?.odds)
  ]));
}

function sameEntryOdds(batch, plannedLegs) {
  const planned = Array.isArray(plannedLegs) ? plannedLegs : [];
  const previous = entryOddsByRunner(batch);
  if (!planned.length || previous.size !== planned.length) return false;
  return planned.every((leg) => {
    const odds = previous.get(textId(leg?.runnerId));
    return odds >= 1.01 && Math.abs(odds - Number(leg?.odds)) <= 0.0001;
  });
}

function batchMutationNeedsConfirmation(batch) {
  return Boolean(
    batch?.pendingReprice ||
    batch?.pendingCancel ||
    batch?.repriceConfirmationUnknown ||
    batch?.cancelConfirmationUnknown ||
    batch?.finalReview ||
    batch?.legacyFinalCleanup ||
    batch?.finalReview?.confirmationUnknown ||
    batch?.finalReview?.repriceConfirmationUnknown ||
    [
      "sending",
      "confirmation-unknown",
      "cancel-confirmation-unknown",
      "reprice-confirmation-unknown",
      "final-adjustment-confirmation-pending",
      "final-adjustment-confirmation-unknown",
      "final-adjustment-reprice-confirmation-unknown"
    ].includes(String(batch?.state || ""))
  );
}

function entryBatchPeers(rawBatches, currentBatch) {
  const stored = normalizeBatches(rawBatches);
  const currentId = textId(currentBatch?.id);
  const stateKey = textId(currentBatch?.stateKey || batchStateKey(currentBatch));
  return Object.fromEntries(Object.entries(stored).filter(([batchId, batch]) =>
    textId(batchId) !== currentId &&
    textId(batch?.id) !== currentId &&
    textId(batch?.stateKey || batchStateKey(batch)) === stateKey
  ));
}

function entryBatchPeerSnapshot(rawBatches, currentBatch) {
  return Object.entries(entryBatchPeers(rawBatches, currentBatch))
    .map(([storageId, batch]) => [
      textId(storageId),
      textId(batch?.id),
      batchRevision(batch),
      textId(batch?.key),
      textId(batch?.state),
      textId(batch?.mutation?.kind),
      textId(batch?.mutation?.phase),
      Boolean(batch?.pendingReprice),
      Boolean(batch?.pendingCancel),
      (batch?.legs || []).map((leg) => [
        textId(leg?.runnerId),
        textId(leg?.offerId),
        textId(leg?.betId),
        Number(leg?.odds),
        Number(leg?.stake)
      ].join(":")).join(",")
    ].join("~"))
    .sort()
    .join("|");
}

function entryOfferBelongsToBatch(batch, state) {
  if (!state?.exactValid) return false;
  return offerCustomerRefCompatible(state.exact, batch, state.leg);
}

function priorBatchResolvedForEntry(batch, offers) {
  if (batchMutationNeedsConfirmation(batch)) return false;
  const legs = Array.isArray(batch?.legs) ? batch.legs : [];
  const states = legs.length ? pendingLegStates(batch, offers || []) : [];
  if (
    states.length !== legs.length ||
    states.some((state) => !entryOfferBelongsToBatch(batch, state))
  ) return false;
  if (states.every((state) => state.state === "matched")) return true;
  return states.every((state) =>
    state.state === "cancelled" && Number(state.matchedStake || 0) < 0.009
  );
}

function evaluateEntryBatchGate(rawBatches, offers, currentBatch, plannedLegs = currentBatch?.legs) {
  const currentId = textId(currentBatch?.id);
  const stateKey = textId(currentBatch?.stateKey || batchStateKey(currentBatch));
  for (const prior of Object.values(normalizeBatches(rawBatches))) {
    if (textId(prior?.id) === currentId) continue;
    if (textId(prior?.stateKey || batchStateKey(prior)) !== stateKey) continue;
    const sameKey = Boolean(textId(prior?.key)) && textId(prior.key) === textId(currentBatch?.key);
    const sameBook = Boolean(textId(prior?.bookFingerprint)) &&
      textId(prior.bookFingerprint) === textId(currentBatch?.bookFingerprint);
    if (!sameKey && !sameBook && !sameEntryOdds(prior, plannedLegs)) continue;
    if (priorBatchResolvedForEntry(prior, offers)) continue;
    return {
      ok: false,
      batchId: textId(prior.id),
      reason: "já existe lote anterior pendente nas mesmas odds"
    };
  }
  return { ok: true };
}

async function readEntryBatchGate(config, token, currentBatch, deps = {}) {
  const readOffers = deps.listOffersForBatches || listOffersForBatches;
  const readBatches = deps.readBatches || (async () => (
    await chrome.storage.local.get({ surebetBatches: {} })
  ).surebetBatches);
  const stored = normalizeBatches(await readBatches());
  const prior = entryBatchPeers(stored, currentBatch);
  const peerSnapshot = entryBatchPeerSnapshot(stored, currentBatch);
  if (!Object.keys(prior).length) return { ok: true, checked: 0, peerSnapshot };

  // Falha no GET propaga e fecha o gate: sem confirmar as ofertas próprias,
  // nenhuma repetição no mesmo mercado alcança o POST.
  const offers = await readOffers(config, token, prior, { originalOnly: true });
  const refreshed = normalizeBatches(await readBatches());
  if (entryBatchPeerSnapshot(refreshed, currentBatch) !== peerSnapshot) {
    return {
      ok: false,
      checked: Object.keys(prior).length,
      peerSnapshot,
      reason: "lotes anteriores mudaram durante a releitura das ordens"
    };
  }
  return {
    ...evaluateEntryBatchGate(entryBatchPeers(refreshed, currentBatch), offers, currentBatch),
    checked: Object.keys(prior).length,
    peerSnapshot
  };
}

function reconcileUnknownReprice(batch, states, nowMs = Date.now()) {
  if (!batch?.pendingReprice) return { wait: false, changed: false };
  const pending = batch.pendingReprice;
  if (!pending || !Array.isArray(pending.offers) || !pending.offers.length) {
    return { wait: true, changed: false, reason: "proteção anterior sem dados suficientes para reconciliação" };
  }
  let allApplied = true;
  let allKnown = true;
  const resolvedTargets = [];
  for (const target of pending.offers) {
    const state = states.find((item) =>
      textId(item.leg.runnerId) === textId(target.runnerId) &&
      [offerId(item.exact), betId(item.exact)].includes(textId(target.id))
    );
    if (!state?.exactValid) {
      allKnown = false;
      allApplied = false;
      continue;
    }
    const observation = state.pendingReprice?.target === target
      ? state.pendingReprice
      : pendingRepriceObservation(batch, state.leg, state.exact, state.remaining, state.currentOdds);
    const targetStake = Number(target.stake || 0);
    const stakeChanged = Math.abs(Number(target.currentStake) - targetStake) >= 0.009;
    const stakeApplied = observation?.stakeApplied ?? (
      !stakeChanged ||
      Math.abs(state.remaining - targetStake) < 0.009 ||
      state.remaining + 0.009 < targetStake
    );
    const oddsApplied = observation?.oddsApplied ??
      Math.abs(state.currentOdds - Number(target.odds)) <= 0.0001;
    const valuesApplied = observation?.valuesApplied ?? (oddsApplied && stakeApplied);
    const applied = observation?.ambiguous !== true && state.snapshotConsistent !== false && (
      state.state === "matched" ||
      valuesApplied);
    if (applied) resolvedTargets.push({ state, target, observation, valuesApplied });
    if (!applied) allApplied = false;
  }
  const ageMs = Number(nowMs) - Number(pending.at || 0);
  if (allApplied) {
    for (const { state, target, observation, valuesApplied } of resolvedTargets) {
      const leg = state.leg;
      const preEditTarget = Math.max(0,
        Number(target.matchedBefore || 0) + Number(target.currentStake || 0)
      );
      const editedTarget = Math.max(0, Number(
        state.targetStake ?? observation?.targetStake ??
        (Number(target.matchedBefore || 0) + Number(target.stake || 0))
      ));
      const targetTotal = valuesApplied
        ? editedTarget
        : Math.max(preEditTarget, Number(state.matchedStake || 0));
      const matchedStake = Math.min(
        targetTotal,
        Math.max(0, Number(state.matchedStake || 0))
      );
      const remainingStake = Math.max(0, targetTotal - matchedStake);
      const matchedOdds = Number(state.matchedOdds || leg.matchedOdds || leg.odds || 0);
      const targetOdds = Number(
        valuesApplied ? target.odds : (state.currentOdds || target.currentOdds || leg.odds || 0)
      );
      const payout = (matchedStake > 0 && matchedOdds >= 1.01 ? matchedStake * matchedOdds : 0) +
        (remainingStake > 0 && targetOdds >= 1.01 ? remainingStake * targetOdds : 0);
      leg.repricedFrom = Number(target.currentOdds || leg.repricedFrom || 0);
      leg.stake = roundMoney(targetTotal);
      if (targetTotal > 0 && payout > 0) leg.odds = payout / targetTotal;
      leg.matchedStake = roundMoney(matchedStake);
      if (matchedStake > 0 && matchedOdds >= 1.01) leg.matchedOdds = matchedOdds;
      const observedRemaining = Number(state.remaining);
      leg.remainingStake = roundMoney(
        (state.state === "open" || state.state === "partial") && Number.isFinite(observedRemaining)
          ? observedRemaining
          : remainingStake
      );
      leg.offerState = state.state;
      leg.matched = state.state === "matched";
      leg.repriceCount = Number(leg.repriceCount || 0) + 1;
    }
    delete batch.repriceConfirmationUnknown;
    delete batch.pendingReprice;
    if (batch.state === "reprice-confirmation-unknown") batch.state = "pending";
    batch.lastError = "";
    batch.mutation = {
      ...batch.mutation,
      phase: "put-confirmed-by-get",
      confirmedAt: Number(nowMs)
    };
    return { wait: false, changed: true, reason: "proteção confirmada no GET" };
  }
  if (ageMs >= 15_000) {
    const message = allKnown
      ? "PUT anterior permaneceu sem efeito confirmado após 15 s · bloqueado para evitar alteração duplicada"
      : "Proteção anterior sem oferta identificável após GET completo · ação manual necessária";
    const phase = allKnown ? "put-inconclusive-stable-get" : "put-inconclusive-missing-offer";
    const changed = batch.state !== "exposure-needs-action" ||
      batch.lastAction !== message || batch.mutation?.phase !== phase;
    batch.state = "exposure-needs-action";
    batch.lastAction = message;
    batch.lastError = batch.lastAction;
    batch.mutation = {
      ...batch.mutation,
      phase,
      reviewedAt: Number(nowMs)
    };
    return { wait: true, changed, reason: batch.lastAction };
  }
  return { wait: true, changed: false, reason: "aguardando GET confirmar a proteção anterior" };
}

function projectedBatchEconomics(states, plans, commission) {
  const planByRunner = new Map(plans.map((plan) => [textId(plan.leg.runnerId), plan]));
  const rows = states.map((state) => {
    const plan = planByRunner.get(textId(state.leg.runnerId));
    const pendingStake = plan
      ? Number(plan.newStake || 0)
      : Number(state.accountingRemaining ?? state.remaining ?? 0);
    const pendingOdds = plan ? Number(plan.newOdds || 0) : Number(state.currentOdds || 0);
    const matchedStake = Number(state.matchedStake || 0);
    const matchedOdds = Number(state.matchedOdds || 0);
    return {
      runnerId: state.leg.runnerId,
      cost: matchedStake + pendingStake,
      payout: matchedStake * matchedOdds + pendingStake * pendingOdds
    };
  });
  const totalStake = rows.reduce((sum, row) => sum + row.cost, 0);
  if (!(totalStake > 0) || rows.length !== 3 || rows.some((row) => !(row.payout >= 0))) return null;
  const outcomes = rows.map((row) => {
    const gross = row.payout - totalStake;
    const net = gross > 0 ? gross * (1 - Number(commission || 0) / 100) : gross;
    return { runnerId: row.runnerId, gross, net };
  });
  const worstNet = Math.min(...outcomes.map((outcome) => outcome.net));
  const worstGross = Math.min(...outcomes.map((outcome) => outcome.gross));
  const roiRaw = (worstNet / totalStake) * 100;
  return {
    totalStake: roundMoney(totalStake),
    grossProfit: roundMoney(worstGross),
    netProfit: roundMoney(worstNet),
    roiRaw,
    roi: Math.floor((roiRaw + 1e-9) * 100) / 100,
    outcomes: outcomes.map((outcome) => ({
      ...outcome,
      gross: roundMoney(outcome.gross),
      net: roundMoney(outcome.net)
    }))
  };
}

function matchedOnlyBatchEconomics(states, commission) {
  const zeroPending = states
    .filter((state) => state.state !== "matched")
    .map((state) => ({
      leg: state.leg,
      newStake: 0,
      newOdds: state.currentOdds
    }));
  return projectedBatchEconomics(states, zeroPending, commission);
}

function applyBatchEconomics(batch, economics) {
  if (!economics) return;
  batch.totalStake = economics.totalStake;
  batch.netProfit = economics.netProfit;
  batch.grossProfit = economics.grossProfit;
  batch.roi = economics.roi;
  batch.roiRaw = economics.roiRaw;
  batch.outcomeProjection = economics.outcomes;
}

function economicsFromGross(outcomes, commission, totalRisk = 0) {
  if (!Array.isArray(outcomes) || outcomes.length !== 3) return null;
  const normalized = outcomes.map((outcome) => {
    const gross = Number(outcome?.gross);
    const net = gross > 0 ? gross * (1 - Number(commission || 0) / 100) : gross;
    return { runnerId: textId(outcome?.runnerId), gross, net };
  });
  if (normalized.some((outcome) => !outcome.runnerId || !Number.isFinite(outcome.gross))) return null;
  const worstGross = Math.min(...normalized.map((outcome) => outcome.gross));
  const worstNet = Math.min(...normalized.map((outcome) => outcome.net));
  const denominator = Math.max(0, Number(totalRisk || 0));
  const roiRaw = denominator > 0 ? (worstNet / denominator) * 100 : 0;
  return {
    totalStake: roundMoney(denominator),
    grossProfit: roundMoney(worstGross),
    netProfit: roundMoney(worstNet),
    roiRaw,
    roi: Math.floor((roiRaw + 1e-9) * 100) / 100,
    outcomes: normalized.map((outcome) => ({
      ...outcome,
      gross: roundMoney(outcome.gross),
      net: roundMoney(outcome.net)
    }))
  };
}

function refreshFinalAdjustmentStates(batch, offers) {
  let changed = false;
  for (const adjustment of batch?.finalReview?.adjustments || []) {
    const exact = strictExactOfferForLeg(offers, batch, adjustment).exact;
    if (!exact) continue;
    const state = classifyOffer(exact);
    const matchedStake = reconciledLegMatchedStake(adjustment, exact, state);
    const matchedOdds = reconciledLegMatchedOdds(adjustment, exact, matchedStake);
    const observedRemaining = offerRemaining(exact);
    const remainingCap = Math.max(0, Number(adjustment.stake || 0) - matchedStake);
    const next = {
      offerId: offerId(exact) || adjustment.offerId,
      betId: betId(exact) || adjustment.betId,
      offerState: state,
      matchedStake: roundMoney(matchedStake),
      matchedOdds,
      remainingStake: Number.isFinite(observedRemaining)
        ? roundMoney(Math.min(Math.max(0, observedRemaining), remainingCap))
        : roundMoney(remainingCap),
      matched: state === "matched" || matchedStake + 0.009 >= Number(adjustment.stake || 0)
    };
    for (const [key, value] of Object.entries(next)) {
      if (adjustment[key] !== value) {
        adjustment[key] = value;
        changed = true;
      }
    }
  }
  return changed;
}

function matchedExposureForBatch(batch, offers, commission) {
  const runnerIds = (batch?.legs || []).map((leg) => textId(leg?.runnerId));
  if (runnerIds.length !== 3 || new Set(runnerIds).size !== 3) return null;
  const gross = new Map(runnerIds.map((runnerId) => [runnerId, 0]));
  let totalRisk = 0;
  const fills = [];
  const hasFrozenBase = validFinalBaseFills(batch);
  const baseFills = hasFrozenBase
    ? batch.finalReview.baseFills
    : (batch?.legs || []);
  const exposureOrders = [
    ...baseFills.map((item) => ({ item, frozen: hasFrozenBase })),
    ...(Array.isArray(batch?.finalReview?.adjustments) ? batch.finalReview.adjustments : [])
      .map((item) => ({ item, frozen: false }))
  ];
  for (const exposureOrder of exposureOrders) {
    const { item, frozen } = exposureOrder;
    // `baseFills` é um snapshot contábil imutável. Uma página incidental com
    // uma versão antiga da oferta original nunca pode rebaixar stake/odd.
    const exact = frozen ? null : strictExactOfferForLeg(offers || [], batch, item).exact;
    const state = exact ? classifyOffer(exact) : String(item?.offerState || "");
    const storedStake = Math.max(0, Number(item?.matchedStake || 0));
    const observedStake = exact ? reconciledLegMatchedStake(item, exact, state) : 0;
    let stake = Math.max(storedStake, observedStake);
    if (!exact && item?.matched && stake < 0.009) stake = Number(item?.stake || 0);
    const runnerId = textId(item?.runnerId);
    const side = exact ? expectedOfferSide({ side: exact?.side || exact?.type }) : expectedOfferSide(item);
    const storedOdds = Number(item?.matchedOdds || item?.odds || 0);
    const reconciledOdds = exact ? reconciledLegMatchedOdds(item, exact, stake) : Number.NaN;
    const odds = reconciledOdds >= 1.01 ? reconciledOdds : storedOdds;
    if (!(stake > 0) || !(odds >= 1.01) || !gross.has(runnerId)) continue;
    for (const id of runnerIds) {
      let delta;
      if (side === "lay") delta = id === runnerId ? -(odds - 1) * stake : stake;
      else delta = id === runnerId ? (odds - 1) * stake : -stake;
      gross.set(id, gross.get(id) + delta);
    }
    totalRisk += side === "lay" ? (odds - 1) * stake : stake;
    fills.push({ runnerId, side, stake, odds });
  }
  const economics = economicsFromGross(
    runnerIds.map((runnerId) => ({ runnerId, gross: gross.get(runnerId) })),
    commission,
    totalRisk
  );
  return economics ? { ...economics, fills } : null;
}

function normalizeLegacySettledOrders(batch, offers) {
  const frozenByRunner = validFinalBaseFills(batch)
    ? new Map(batch.finalReview.baseFills.map((fill) => [textId(fill.runnerId), fill]))
    : new Map();
  const statesByRunner = new Map(
    pendingLegStates(batch, offers || []).map((state) => [textId(state.leg.runnerId), state])
  );
  batch.legs = (batch.legs || []).map((leg) => {
    const frozen = frozenByRunner.get(textId(leg.runnerId));
    const state = statesByRunner.get(textId(leg.runnerId));
    const matchedStake = Math.max(
      0,
      Number(frozen?.matchedStake || frozen?.stake || state?.matchedStake || leg.matchedStake || leg.stake || 0)
    );
    const matchedOdds = Number(
      frozen?.matchedOdds || frozen?.odds || state?.matchedOdds || leg.matchedOdds || leg.odds || 0
    );
    return {
      ...leg,
      stake: roundMoney(matchedStake),
      odds: matchedOdds,
      matchedStake: roundMoney(matchedStake),
      matchedOdds,
      remainingStake: 0,
      offerState: "matched",
      matched: true
    };
  });
  if (Array.isArray(batch?.finalReview?.adjustments)) {
    batch.finalReview.adjustments = batch.finalReview.adjustments
      .filter((item) => Number(item?.matchedStake || 0) >= 0.009)
      .map((item) => ({
        ...item,
        stake: roundMoney(item.matchedStake),
        odds: Number(item.matchedOdds || item.odds || 0),
        remainingStake: 0,
        offerState: "matched",
        matched: true
      }));
  }
}

function validFinalBaseFills(batch) {
  const fills = batch?.finalReview?.baseFills;
  const originalLegs = Array.isArray(batch?.legs) ? batch.legs : [];
  const expectedRunnerIds = originalLegs.map((leg) => textId(leg?.runnerId));
  if (
    !Array.isArray(fills) || fills.length !== 3 ||
    expectedRunnerIds.length !== 3 || new Set(expectedRunnerIds).size !== 3
  ) return false;
  const fillRunnerIds = fills.map((fill) => textId(fill?.runnerId));
  const fillIdentityKeys = fills.map((fill) => textId(fill?.offerId) || textId(fill?.betId));
  const originalIdentityKeys = originalLegs.map((leg) => textId(leg?.offerId) || textId(leg?.betId));
  if (
    new Set(fillRunnerIds).size !== 3 ||
    fillRunnerIds.some((runnerId) => !expectedRunnerIds.includes(runnerId)) ||
    fillIdentityKeys.some((identity) => !identity) || new Set(fillIdentityKeys).size !== 3 ||
    originalIdentityKeys.some((identity) => !identity) || new Set(originalIdentityKeys).size !== 3
  ) return false;
  return fills.every((fill) => {
    const original = originalLegs.find((leg) => textId(leg?.runnerId) === textId(fill?.runnerId));
    const fillIds = offerIdentityIds(fill);
    const originalIds = offerIdentityIds(original);
    const fillPrimaryId = textId(fill?.offerId);
    const originalPrimaryId = textId(original?.offerId);
    const primaryIdentityCompatible = !fillPrimaryId || !originalPrimaryId ||
      fillPrimaryId === originalPrimaryId;
    const hasSharedIdentity = fillIds.some((identity) => originalIds.includes(identity));
    const requested = Number(fill?.stake || 0);
    const explicitMatched = Number(fill?.matchedStake || 0);
    const remaining = Number(fill?.remainingStake);
    return Boolean(original) && primaryIdentityCompatible && hasSharedIdentity &&
      expectedOfferSide(fill) === "back" &&
      fill?.matched === true &&
      String(fill?.offerState || "") === "matched" &&
      Number.isFinite(remaining) && remaining <= 0.009 &&
      explicitMatched > 0 &&
      (!(requested > 0) || explicitMatched + 0.009 >= requested) &&
      Number(fill?.matchedOdds || fill?.odds || 0) >= 1.01;
  });
}

function freshLegForRunner(quote, runnerId) {
  return quoteLegs(quote).find((leg) => textId(leg?.runnerId) === textId(runnerId)) || null;
}

function executableOddForStake(leg, stake) {
  const levels = normalizedBackLevels(leg).slice(0, PROTECTION_PRICE_DEPTH);
  const selected = levels.find((level) => level.cumulativeLiquidity + 0.009 >= Number(stake));
  return selected ? selected.odds : Number.NaN;
}

function correctionSpread(economics) {
  const values = (economics?.outcomes || [])
    .map((outcome) => Number(outcome.net))
    .filter(Number.isFinite);
  return values.length === 3
    ? Math.max(...values) - Math.min(...values)
    : Number.POSITIVE_INFINITY;
}

function buildRepricePlans(
  states,
  quote,
  settings = FIXED_OPERATIONAL_SETTINGS,
  mode = "safe",
  matchedOnly = null
) {
  const unresolved = states.filter((state) => state.state !== "matched");
  const invalid = unresolved.find((state) =>
    !state.exactValid || state.snapshotConsistent === false ||
    (state.state !== "open" && state.state !== "partial") || !(state.remaining >= 0.009)
  );
  if (invalid) return {
    ok: false,
    reason: invalid.snapshotConsistent === false
      ? "snapshot regressivo da oferta; aguardando nova confirmação"
      : "oferta restante ausente, cancelada ou inválida"
  };
  if (!unresolved.length) return { ok: true, unresolved, projections: [], mutations: [] };

  const rows = unresolved.map((state) => {
    const freshLeg = freshLegForRunner(quote, state.leg.runnerId);
    const top = normalizedBackLevels(freshLeg).slice(0, PROTECTION_PRICE_DEPTH)[0];
    if (!top || !(state.currentOdds >= 1.01) || !(top.odds >= 1.01)) return null;
    const currentStake = Number(state.remaining);
    const newOdds = Math.min(Number(state.currentOdds), Number(top.odds));
    const frozenSmallRemainder = currentStake < MIN_STAKE;
    const minStake = frozenSmallRemainder ? currentStake : MIN_STAKE;
    const maxStake = frozenSmallRemainder
      ? currentStake
      : Math.floor((Math.min(currentStake, Number(top.cumulativeLiquidity)) + 1e-9) * 100) / 100;
    if (maxStake + 0.009 < minStake) return null;
    return {
      state,
      newOdds,
      currentStake,
      minStake,
      maxStake,
      matchedPayout: Number(state.matchedStake || 0) * Number(state.matchedOdds || 0)
    };
  });
  if (rows.some((row) => !row)) {
    return { ok: false, reason: "uma das pernas está sem L1 executável para a stake mínima" };
  }

  if (mode !== "force") {
    const projections = rows.map((row) => ({
      state: row.state,
      leg: row.state.leg,
      exact: row.state.exact,
      currentOdds: row.state.currentOdds,
      newOdds: row.newOdds,
      // O PUT oficial usa `remaining` como valor otimista exato. Não arredonda
      // aqui: uma diferença de milésimos pode gerar Wrong Current Values.
      currentStake: row.currentStake,
      newStake: row.currentStake,
      fullLiquidity: row.maxStake + 0.009 >= row.currentStake
    }));
    const mutations = projections.filter((plan) => plan.newOdds < plan.currentOdds - 0.0001);
    return { ok: true, unresolved, projections, mutations };
  }

  const fixedPayouts = states
    .filter((state) => state.state === "matched")
    .map((state) => Number(state.matchedStake || 0) * Number(state.matchedOdds || 0))
    .filter((value) => Number.isFinite(value) && value >= 0);
  const anchors = [
    ...fixedPayouts,
    ...rows.map((row) => row.matchedPayout + row.minStake * row.newOdds),
    ...rows.map((row) => row.matchedPayout + row.maxStake * row.newOdds)
  ];
  const lower = Math.min(...anchors);
  const upper = Math.max(...anchors);
  const targets = new Set(anchors);
  for (let index = 0; index <= 64; index++) {
    targets.add(lower + (upper - lower) * (index / 64));
  }

  const better = (candidate, incumbent) => (
    !incumbent ||
    candidate.economics.netProfit > incumbent.economics.netProfit + 0.009 ||
    (Math.abs(candidate.economics.netProfit - incumbent.economics.netProfit) <= 0.009 &&
      candidate.spread < incumbent.spread - 0.009) ||
    (Math.abs(candidate.economics.netProfit - incumbent.economics.netProfit) <= 0.009 &&
      Math.abs(candidate.spread - incumbent.spread) <= 0.009 &&
      candidate.economics.totalStake < incumbent.economics.totalStake - 0.009)
  );
  let best = null;
  for (const target of targets) {
    const projections = rows.map((row) => {
      const desired = (Number(target) - row.matchedPayout) / row.newOdds;
      const newStake = Math.min(row.maxStake, Math.max(
        row.minStake,
        Math.floor((desired + 1e-9) * 100) / 100
      ));
      return {
        state: row.state,
        leg: row.state.leg,
        exact: row.state.exact,
        currentOdds: row.state.currentOdds,
        newOdds: row.newOdds,
        currentStake: row.currentStake,
        newStake,
        fullLiquidity: row.maxStake + 0.009 >= newStake
      };
    });
    const economics = projectedBatchEconomics(states, projections, settings.commission);
    if (!repriceEconomicsAllowed(economics, settings, mode, matchedOnly)) continue;
    const candidate = { projections, economics, spread: correctionSpread(economics) };
    if (better(candidate, best)) best = candidate;
  }
  if (!best) {
    return { ok: false, reason: "odd, stake e liquidez atuais não melhoram a pior exposição" };
  }
  const mutations = best.projections.filter((plan) =>
    Math.abs(plan.newOdds - plan.currentOdds) > 0.0001 ||
    Math.abs(plan.newStake - plan.currentStake) >= 0.009
  );
  return {
    ok: true,
    unresolved,
    projections: best.projections,
    mutations,
    economics: best.economics,
    spread: best.spread
  };
}

function repriceUpdatesForMode(mode, projections, mutations) {
  return mode === "force" ? projections : mutations;
}

function triangleStillSurebet(quote, settings) {
  const legs = quoteLegs(quote);
  if (legs.length !== 3) return false;
  const odds = [];
  for (const leg of legs) {
    const top = normalizedBackLevels(leg)[0];
    const odd = Number(top?.odds || leg?.odds || 0);
    if (!(odd >= 1.01)) return false;
    odds.push(odd);
  }
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  const commission = Number(settings?.commission ?? DEFAULT_COMMISSION_PCT);
  if (!Number.isFinite(commission) || commission < 0 || commission >= 100) return false;
  const netRoi = (1 / divisor - 1) * (1 - commission / 100) * 100;
  return Number.isFinite(netRoi) && roiMeetsEntryFloor(netRoi, settings);
}

function unmatchedExactOfferIds(batch, offers) {
  if (batch?.state === "confirmation-unknown") return { ready: false, reason: "envio sem confirmação" };
  if (Number(batch?.matchedCount || 0) > 0) return { ready: false, reason: "já há casamento" };
  const legs = Array.isArray(batch?.legs) ? batch.legs : [];
  if (legs.length !== 3) return { ready: false, reason: "lote incompleto" };
  if (legs.some((leg) => Number(leg?.matchedStake || 0) >= 0.009 || leg?.matched)) {
    return { ready: false, reason: "exposição casada" };
  }
  const ids = [];
  for (const leg of legs) {
    const strict = strictExactOfferForLeg(offers, batch, leg);
    if (!strict?.exact) return { ready: false, reason: "oferta ainda não visível" };
    const state = classifyOffer(strict.exact);
    const matched = offerMatchedSize(strict.exact);
    if (matched >= 0.009 || state === "matched" || state === "partial") {
      return { ready: false, reason: "exposição casada" };
    }
    if (state === "cancelled") continue;
    const id = offerId(strict.exact) || betId(strict.exact);
    if (id) ids.push(id);
  }
  return { ready: true, ids };
}

function inspectCancelOutcome(batch, offers) {
  let allKnown = true;
  let allCancelled = true;
  let hasExposure = false;
  let hasOpen = false;
  for (const leg of batch?.legs || []) {
    const exact = strictExactOfferForLeg(offers, batch, leg).exact;
    if (!exact) {
      allKnown = false;
      allCancelled = false;
      continue;
    }
    const state = classifyOffer(exact);
    const matched = offerMatchedSize(exact);
    if (matched >= 0.009 || state === "matched" || state === "partial") hasExposure = true;
    if (state === "open" || state === "partial" || state === "unknown") hasOpen = true;
    if (state !== "cancelled") allCancelled = false;
  }
  return { allKnown, allCancelled, hasExposure, hasOpen };
}

function clearCancelConfirmation(batch, phase = "confirmed") {
  delete batch.cancelConfirmationUnknown;
  delete batch.pendingCancel;
  batch.mutation = { ...batch.mutation, phase, confirmedAt: Date.now() };
}

async function maybeCancelUnmatchedBrokenTriangle(
  config,
  settings,
  batch,
  offers,
  token,
  persistMutationIntent = null,
  deps = {}
) {
  const readFreshMarket = deps.getFreshMarketQuote || getFreshMarketQuote;
  const readBatchOffers = deps.listOffersForBatches || listOffersForBatches;
  const removeOffers = deps.deleteOffersOnce || deleteOffersOnce;
  const mutateExchange = deps.withExchangeMutationLock || withExchangeMutationLock;
  const readLatestSettings = deps.readSettings || readSettings;
  const enforceAutomationToggle = typeof settings?.enabled === "boolean" ||
    typeof settings?.prelive === "boolean" || typeof deps.readSettings === "function";
  const automationEnabled = (value) => value?.enabled !== false && value?.prelive !== false;
  // Uma resposta incerta de PUT precisa ser resolvida por `maybeAcceptMovedOdd`
  // antes que qualquer DELETE seja sequer considerado.
  if (batch.pendingReprice || batch.repriceConfirmationUnknown) return { cancelled: false };
  if (batch.cancelConfirmationUnknown) {
    const outcome = inspectCancelOutcome(batch, offers);
    const ageMs = Date.now() - Number(batch.pendingCancel?.at || 0);
    if (outcome.allKnown && outcome.allCancelled && !outcome.hasExposure) {
      clearCancelConfirmation(batch, "cancel-confirmed-by-get");
      markLiquidityReread(batch.stateKey || batchStateKey(batch));
      batch.state = "cancelled-unmatched";
      batch.lastAction = "Cancelamento sem resposta confirmado pela exchange";
      batch.lastError = "";
      return { cancelled: true, changed: true, message: batch.lastAction };
    }
    if (outcome.hasExposure) {
      clearCancelConfirmation(batch, "cancel-finished-with-exposure");
      batch.state = "exposure-needs-action";
      batch.lastAction = "Cancelamento encontrou valor casado · exposição preservada para conferência";
      batch.lastError = "";
      return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (!outcome.allKnown && ageMs >= 15_000) {
      clearCancelConfirmation(batch, "cancel-inconclusive-missing-offer");
      batch.state = "exposure-needs-action";
      batch.lastAction = "Cancelamento anterior sem oferta identificável após GET completo · ação manual necessária";
      batch.lastError = batch.lastAction;
      return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (!(outcome.allKnown && outcome.hasOpen && ageMs >= 3_000)) {
      const message = "Aguardando GET confirmar o cancelamento anterior";
      batch.state = "cancel-confirmation-unknown";
      batch.lastAction = message;
      return { cancelled: false, changed: true, wait: true, message };
    }
    // Dois estados foram observados em momentos distintos e as ofertas seguem
    // abertas: a tentativa anterior não foi aplicada e uma nova decisão pode
    // ser tomada a partir deste GET.
    clearCancelConfirmation(batch, "cancel-not-applied");
    batch.state = "pending";
    batch.lastError = "";
  }
  const exact = unmatchedExactOfferIds(batch, offers);
  if (!exact.ready) return { cancelled: false };
  if (!exact.ids.length) {
    markLiquidityReread(batch.stateKey || batchStateKey(batch));
    batch.state = "cancelled-unmatched";
    batch.lastAction = "Lote sem casamento já estava cancelado na exchange";
    return { cancelled: true, message: batch.lastAction };
  }
  if (!automationEnabled(settings)) {
    return {
      cancelled: false,
      wait: true,
      message: "Cancelamento automático pausado com a execução automática"
    };
  }
  const beforeInitialReadAt = Date.now();
  const storedAlreadyInFinalWindow = Number(batch.eventStartAt || 0) > 0 &&
    Number(batch.eventStartAt) - beforeInitialReadAt <= PENDING_ENTRY_DEADLINE_LEAD_MS;
  // Em T-1 a decisão é cancelar 0/3 independentemente do triângulo. Evita um
  // GET redundante antes do WAL; a releitura obrigatória dentro da fila ainda
  // confirma adiamento/status e é seguida pelo GET final das ofertas.
  const fresh = deps.initialFreshMarket || (storedAlreadyInFinalWindow
    ? null
    : await readFreshMarket(
        config,
        token,
        batch.eventId,
        batch.kind,
        null,
        true,
        batch.marketId,
        ENTRY_CONFIRMATION_PRICE_DEPTH
      ).catch(() => null));
  const decisionAt = Date.now();
  const storedLeadMs = Number(batch.eventStartAt || 0) - decisionAt;
  let finalWindow = Number(batch.eventStartAt || 0) > 0 &&
    storedLeadMs <= PENDING_ENTRY_DEADLINE_LEAD_MS;
  if (fresh?.event) {
    const freshPrelive = evaluatePreliveState(fresh.event, null, decisionAt);
    if (freshPrelive.ok) {
      batch.eventStartAt = freshPrelive.startAt;
      finalWindow = freshPrelive.leadMs <= PENDING_ENTRY_DEADLINE_LEAD_MS;
    } else {
      // Sem confirmação pré-live fresca, não deixa ofertas ainda sem casamento
      // permanecerem abertas por causa de um horário persistido possivelmente velho.
      finalWindow = true;
    }
  }
  if (!finalWindow) {
    if (decisionAt - Number(batch.submittedAt || 0) < UNMATCHED_CANCEL_MIN_AGE_MS) {
      return { cancelled: false };
    }
    if (decisionAt < Number(batch.nextCancelAfter || 0)) {
      return { cancelled: false, wait: true, message: batch.lastError || "Aguardando nova tentativa de cancelamento" };
    }
    if (!fresh?.quote || triangleStillSurebet(fresh.quote, settings)) return { cancelled: false };
  }

  const pendingCancel = {
    at: Date.now(),
    ids: exact.ids,
    eventId: batch.eventId,
    marketId: batch.marketId
  };
  const applyIntent = persistMutationIntent || (async (target, updater) => {
    replaceBatchContents(target, updater({ ...target }));
    return { ok: true, batch: target };
  });
  const intent = await applyIntent(batch, (current) => ({
    ...current,
    state: "cancel-confirmation-unknown",
    cancelConfirmationUnknown: true,
    pendingCancel,
    mutation: {
      ...current.mutation,
      kind: "offers-delete",
      phase: "dispatching",
      preparedAt: pendingCancel.at,
      payloadProof: pendingCancel
    }
  }));
  if (!intent?.ok) {
    return {
      cancelled: false,
      wait: true,
      message: "Cancelamento bloqueado: o lote mudou antes da mutação"
    };
  }

  let deleteAttempted = false;
  try {
    const result = await mutateExchange(async () => {
      const queueSettings = enforceAutomationToggle ? await readLatestSettings(true) : settings;
      if (!automationEnabled(queueSettings)) {
        return { skipped: "disabled", reason: "Execução automática desligada antes do DELETE" };
      }
      // Último GET já dentro da fila de mutações: se algo casou enquanto o book
      // era relido, não cancela nem perde essa exposição do monitor.
      // O book pode ser a chamada lenta. Lê o horário/triângulo primeiro e as
      // ofertas por último, para o snapshot 0/3 ficar o mais próximo possível
      // do DELETE e não cancelar as outras pernas após um casamento recente.
      const queueFresh = await readFreshMarket(
        config,
        token,
        batch.eventId,
        batch.kind,
        null,
        true,
        batch.marketId,
        ENTRY_CONFIRMATION_PRICE_DEPTH
      ).catch(() => null);
      const finalOffers = await readBatchOffers(config, token, { [batch.id]: batch });
      const before = inspectCancelOutcome(batch, finalOffers);
      if (before.hasExposure) return { skipped: "exposure", offers: finalOffers };
      const finalExact = unmatchedExactOfferIds(batch, finalOffers);
      if (!finalExact.ready) return { skipped: "unknown", offers: finalOffers };
      if (!finalExact.ids.length) return { skipped: "cancelled", offers: finalOffers };
      const finalSettings = enforceAutomationToggle ? await readLatestSettings(true) : queueSettings;
      if (!automationEnabled(finalSettings)) {
        return {
          skipped: "disabled",
          reason: "Execução automática desligada durante a confirmação do DELETE",
          offers: finalOffers
        };
      }

      // O jogo pode ser adiado enquanto este DELETE espera a fila. Confirma a
      // janela novamente; fora de T-1 só cancela se o triângulo também deixou
      // de ser uma surebet no book recém-lido.
      const queueDecisionAt = Date.now();
      let queueFinalWindow = Number(batch.eventStartAt || 0) > 0 &&
        Number(batch.eventStartAt) - queueDecisionAt <= PENDING_ENTRY_DEADLINE_LEAD_MS;
      if (queueFresh?.event) {
        const queuePrelive = evaluatePreliveState(queueFresh.event, null, queueDecisionAt);
        if (queuePrelive.ok) {
          batch.eventStartAt = queuePrelive.startAt;
          queueFinalWindow = queuePrelive.leadMs <= PENDING_ENTRY_DEADLINE_LEAD_MS;
        } else {
          queueFinalWindow = true;
        }
      }
      if (
        !queueFinalWindow &&
        (!queueFresh?.quote || triangleStillSurebet(queueFresh.quote, finalSettings))
      ) {
        return {
          skipped: "decision-changed",
          reason: "Horário adiado para fora de T-1; cancelamento será recalculado",
          offers: finalOffers
        };
      }
      finalWindow = queueFinalWindow;
      deleteAttempted = true;
      const response = await removeOffers(config, token, finalExact.ids);
      let confirmedOffers = null;
      try {
        confirmedOffers = await readBatchOffers(config, token, { [batch.id]: batch });
      } catch {
        // O DELETE já recebeu resposta; mantém o WAL para o próximo GET.
      }
      return { response, sent: true, offers: confirmedOffers };
    }, "protection");

    const outcome = result.offers ? inspectCancelOutcome(batch, result.offers) : null;
    if (result.skipped === "disabled") {
      clearCancelConfirmation(batch, "cancel-aborted-automation-disabled");
      batch.state = "pending";
      batch.lastAction = result.reason;
      batch.lastError = "";
      return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (result.skipped === "decision-changed") {
      clearCancelConfirmation(batch, "cancel-aborted-schedule-changed");
      batch.state = "pending";
      batch.lastAction = result.reason;
      batch.lastError = "";
      return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (result.skipped === "exposure" || outcome?.hasExposure) {
      clearCancelConfirmation(batch, "cancel-aborted-exposure");
      batch.state = "exposure-needs-action";
      batch.lastAction = "Valor casou durante o cancelamento · lote mantido para proteção";
      batch.lastError = "";
      return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (result.skipped === "cancelled" || (outcome?.allKnown && outcome.allCancelled)) {
      clearCancelConfirmation(batch, "cancel-accepted");
      markLiquidityReread(batch.stateKey || batchStateKey(batch));
      batch.state = "cancelled-unmatched";
      batch.lastAction = finalWindow
        ? "Janela final iniciada · lote cancelado sem casamento"
        : "Odd correu · lote cancelado sem casamento";
      batch.lastError = "";
      return { cancelled: true, changed: true, message: batch.lastAction };
    }
    batch.state = "cancel-confirmation-unknown";
    batch.lastAction = result.sent
      ? "Cancelamento enviado · aguardando confirmação no GET"
      : "Cancelamento aguardando ofertas exatas no GET";
    return { cancelled: false, changed: true, wait: true, message: batch.lastAction };
  } catch (error) {
    if (!deleteAttempted || error?.definite !== false) {
      clearCancelConfirmation(batch, deleteAttempted ? "cancel-rejected" : "cancel-aborted-before-send");
      batch.state = "pending";
      batch.nextCancelAfter = Date.now() + 8_000;
    } else {
      batch.mutation = {
        ...batch.mutation,
        phase: "confirmation-unknown",
        failedAt: Date.now()
      };
    }
    batch.lastError = deleteAttempted && error?.definite === false
      ? `Cancelamento sem confirmação: ${errorMessage(error)}`
      : `Cancelamento não enviado: ${errorMessage(error)}`;
    return { cancelled: false, changed: true, wait: true, message: batch.lastError };
  }
}

function validateRepricePlans(batch, updates, offers) {
  for (const plan of updates || []) {
    if (!(Number(plan.newStake) > 0) || Number(plan.newStake) > Number(plan.currentStake) + 0.009) {
      return { ok: false, reason: "proteção tentou aumentar ou zerar a stake restante" };
    }
    const exact = strictExactOfferForLeg(offers, batch, plan.leg).exact;
    if (!exact) return { ok: false, reason: "oferta exata não apareceu no GET final" };
    const state = classifyOffer(exact);
    if (state !== "open" && state !== "partial") {
      return { ok: false, reason: `oferta mudou para ${state} antes do PUT` };
    }
    const id = offerId(exact) || betId(exact);
    const expectedId = offerId(plan.exact) || betId(plan.exact);
    const odds = offerOdds(exact);
    const remaining = offerRemaining(exact);
    if (textId(id) !== textId(expectedId)) {
      return { ok: false, reason: "identificador da oferta mudou antes do PUT" };
    }
    if (Math.abs(odds - Number(plan.currentOdds)) > 0.0001) {
      return { ok: false, reason: "odd atual mudou antes do PUT" };
    }
    if (!Number.isFinite(remaining) || Math.abs(remaining - Number(plan.currentStake)) > 0.009) {
      return { ok: false, reason: "stake restante mudou antes do PUT" };
    }
  }
  return { ok: true };
}

function repricePlansStillExecutable(updates, quote) {
  for (const plan of updates || []) {
    const freshLeg = freshLegForRunner(quote, plan?.leg?.runnerId);
    const top = normalizedBackLevels(freshLeg).slice(0, PROTECTION_PRICE_DEPTH)[0];
    if (!top || Number(top.odds) + 0.0001 < Number(plan.newOdds)) return false;
    if (Number(top.cumulativeLiquidity) + 0.009 < Number(plan.newStake)) return false;
  }
  return true;
}

async function maybeAcceptMovedOdd(
  config,
  settings,
  batch,
  offers,
  token,
  inplayInfo = null,
  snapshot = null,
  persistMutationIntent = null,
  deps = {}
) {
  const readFreshMarket = deps.getFreshMarketQuote || getFreshMarketQuote;
  const readInplay = deps.fetchInplayInfo || fetchInplayInfo;
  const readStrictInplay = deps.fetchInplayInfoStrict || deps.fetchInplayInfo || fetchInplayInfoStrict;
  const readAllOffers = deps.listAllOffers || listAllOffers;
  const readLatestSettings = deps.readSettings || readSettings;
  const readBatchOffers = deps.listOffersForBatches || listOffersForBatches;
  const mutateExchange = deps.withExchangeMutationLock || withExchangeMutationLock;
  const updateOffer = deps.updateOfferOnce || updateOfferOnce;
  const now = Date.now();
  // O reconciliador já entrega um GET fresco e conjunto das ofertas. Resolve
  // primeiro qualquer PUT inconclusivo sem esperar outro book de mercado; um
  // lote antigo em hold não pode atrasar as demais exposições urgentes.
  if (batch.pendingReprice || batch.repriceConfirmationUnknown) {
    const confirmationStates = pendingLegStates(batch, Array.isArray(offers) ? offers : []);
    confirmationStates.forEach((state) => {
      if (state.pendingReprice?.ambiguous) return;
      state.leg.matchedStake = roundMoney(state.matchedStake);
      state.leg.matchedOdds = state.matchedOdds;
      state.leg.remainingStake = roundMoney(
        state.state === "open" || state.state === "partial" ? state.remaining : 0
      );
      state.leg.matched = state.state === "matched";
    });
    const confirmation = reconcileUnknownReprice(batch, confirmationStates, now);
    return {
      changed: Boolean(confirmation.changed),
      message: confirmation.reason || "aguardando GET confirmar a proteção anterior"
    };
  }
  if (!settings.enabled) return { changed: false, reason: "execução automática desligada" };
  if (!settings.prelive) return { changed: false, reason: "filtro pré-live desligado" };
  if (now - Number(batch.lastRepriceCheckAt || 0) < FAST_RECONCILE_INTERVAL_MS) return { changed: false };
  batch.lastRepriceCheckAt = now;
  if (now < Number(batch.nextEditAfter || 0) || now - Number(batch.lastEditAt || 0) < OFFER_EDIT_MIN_INTERVAL_MS) {
    return { changed: false };
  }
  // Refaz ofertas e book imediatamente antes de qualquer PUT. O snapshot do
  // começo do ciclo pode ter mudado enquanto as outras partidas eram lidas.
  const fresh = await readFreshMarket(
    config,
    token,
    batch.eventId,
    batch.kind,
    null,
    true,
    batch.marketId,
    PROTECTION_PRICE_DEPTH
  ).catch(() => null);
  if (!fresh?.quote) return { changed: false, reason: "mercado atual indisponível para proteção" };
  const reuseSnapshot = snapshot
    && Date.now() - Number(snapshot.at || 0) <= SNAPSHOT_REUSE_MAX_AGE_MS
    && Array.isArray(snapshot.offers);
  const latestInplay = reuseSnapshot && snapshot.inplay instanceof Map
    ? snapshot.inplay
    : await readInplay(config, token).catch(() => new Map());
  const latestOffers = reuseSnapshot
    ? snapshot.offers
    : await readAllOffers(config, token).catch(() => null);
  if (!latestOffers) return { changed: false, reason: "não foi possível confirmar as ofertas antes da proteção" };
  const currentInplay = latestInplay?.get?.(batch.eventId) || inplayInfo;

  let states = pendingLegStates(batch, latestOffers);
  states.forEach((state) => {
    state.leg.matchedStake = roundMoney(state.matchedStake);
    state.leg.matchedOdds = state.matchedOdds;
    state.leg.remainingStake = roundMoney(
      state.state === "open" || state.state === "partial" ? state.remaining : 0
    );
    state.leg.matched = state.state === "matched";
  });
  const unknownDecision = reconcileUnknownReprice(batch, states, Date.now());
  if (unknownDecision.wait) {
    const message = unknownDecision.reason || "aguardando confirmação da proteção anterior";
    const changed = batch.lastAction !== message;
    batch.lastAction = message;
    return { changed, message };
  }
  const preliveState = evaluatePreliveState(fresh.event, currentInplay, Date.now());
  if (preliveState.ok && Number.isFinite(preliveState.startAt)) {
    batch.eventStartAt = preliveState.startAt;
  }

  const mode = pendingRepriceMode(batch, preliveState);
  if (mode === "blocked") {
    return {
      changed: false,
      reason: preliveState.ok
        ? "minuto final sem nenhuma exposição casada"
        : preliveState.reason
    };
  }
  if (mode === "wait") {
    const message = "Perna aberta · aguardando casamento ou o minuto final";
    const changed = batch.state !== "waiting-final-protection" || batch.lastAction !== message;
    batch.state = "waiting-final-protection";
    batch.lastAction = message;
    return { changed, message };
  }

  const matchedOnly = matchedOnlyBatchEconomics(states, settings.commission);
  const planned = buildRepricePlans(states, fresh.quote, settings, mode, matchedOnly);
  if (!planned.ok) {
    const message = `Proteção requer ação manual: ${planned.reason}`;
    const changed = batch.state !== "exposure-needs-action" || batch.lastAction !== message;
    batch.state = "exposure-needs-action";
    batch.lastAction = message;
    return { changed, message };
  }
  const { unresolved, projections, mutations } = planned;
  if (!unresolved.length) return { changed: false };

  const economics = planned.economics || projectedBatchEconomics(states, projections, settings.commission);
  if (!repriceEconomicsAllowed(economics, settings, mode, matchedOnly)) {
    const message = "Proteção automática bloqueada: cruzar as odds aumentaria a pior exposição atual";
    const changed = batch.state !== "exposure-needs-action" || batch.lastAction !== message;
    batch.state = "exposure-needs-action";
    batch.lastAction = message;
    return { changed, message };
  }
  if (!mutations.length) {
    applyBatchEconomics(batch, economics);
    const result = economics.netProfit < 0
      ? `prejuízo projetado nesta atualização USD ${money(-economics.netProfit)}`
      : `resultado líquido projetado USD ${money(economics.netProfit)}`;
    const message = `Proteção ativa: ordens já estão na melhor odd executável · ${result} · aguardando casamento`;
    const changed = batch.state !== "force-waiting" || batch.lastAction !== message;
    batch.state = "force-waiting";
    batch.lastAction = message;
    return { changed, message };
  }
  // Na proteção final, todas as pernas ainda abertas/parciais seguem no mesmo
  // PUT, mesmo quando apenas uma delas teve a odd alterada. Isso evita deixar
  // uma terceira exposição para um ciclo posterior.
  const updates = repriceUpdatesForMode(mode, projections, mutations);
  const pendingAttempt = {
    at: Date.now(),
    mode,
    offers: updates.map((plan) => ({
      id: offerId(plan.exact) || betId(plan.exact),
      runnerId: plan.leg.runnerId,
      currentOdds: plan.currentOdds,
      odds: plan.newOdds,
      currentStake: plan.currentStake,
      stake: plan.newStake,
      matchedBefore: plan.state.matchedStake
    }))
  };

  const payload = buildMatchbookUpdatePayload(updates);
  const applyIntent = persistMutationIntent || (async (target, updater) => {
    mergePersistedBatchState(target, updater({ ...target }));
    return { ok: true, batch: target };
  });
  let putAttempted = false;
  try {
    // Último gate: nunca força após início/live.
    const latestSettings = await readLatestSettings(true);
    if (!latestSettings.enabled) return { changed: false, reason: "execução automática desligada" };
    if (!latestSettings.prelive) return { changed: false, reason: "filtro pré-live desligado" };
    const submitState = evaluatePreliveState(fresh.event, currentInplay, Date.now());
    const submitMode = pendingRepriceMode(batch, submitState);
    if (submitMode === "blocked") return { changed: false, reason: submitState.reason };
    if (mode === "force" && submitMode !== "force") {
      return { changed: false, reason: "janela de proteção não confirmada" };
    }
    const attemptId = crypto.randomUUID?.() || `${Date.now()}:${Math.random()}`;
    const intent = await applyIntent(batch, (current) => ({
      ...current,
      state: "reprice-confirmation-unknown",
      repriceConfirmationUnknown: true,
      pendingReprice: pendingAttempt,
      mutation: {
        ...current.mutation,
        kind: "offers-put",
        phase: "dispatching",
        attemptId,
        sentAt: Date.now(),
        payloadProof: pendingAttempt
      }
    }));
    if (!intent?.ok) {
      return {
        changed: false,
        reason: "Proteção bloqueada: o lote mudou antes do PUT"
      };
    }

    const response = await mutateExchange(async () => {
      // A fila também contém POST/DELETE. Revalida current-odds e remaining
      // depois de esperar nela, imediatamente antes do PUT oficial.
      const [finalSettings, finalOffers, finalFresh] = await Promise.all([
        readLatestSettings(true),
        readBatchOffers(config, token, { [batch.id]: batch }),
        readFreshMarket(
          config,
          token,
          batch.eventId,
          batch.kind,
          null,
          true,
          batch.marketId,
          PROTECTION_PRICE_DEPTH
        ).then((value) => value ? { ...value, quoteReadAt: Date.now() } : null).catch(() => null)
      ]);
      if (!finalSettings.enabled || !finalSettings.prelive) {
        return { skipped: true, reason: "execução automática desligada antes do PUT" };
      }
      const validation = validateRepricePlans(batch, updates, finalOffers);
      if (!validation.ok) return { skipped: true, reason: validation.reason };
      if (!finalFresh?.quote || !repricePlansStillExecutable(updates, finalFresh.quote)) {
        return { skipped: true, reason: "odd ou liquidez mudou antes do PUT" };
      }
      // A leitura live vem por último: se ela demorar, o book perde a validade
      // e o PUT é abortado em vez de sair com preço ou fase antigos.
      const finalInplay = await readStrictInplay(config, token).catch(() => null);
      if (!(finalInplay instanceof Map)) {
        return { skipped: true, reason: "status in-play indisponível antes do PUT" };
      }
      if (Date.now() - Number(finalFresh.quoteReadAt || 0) > QUOTE_REUSE_MAX_AGE_MS) {
        return { skipped: true, reason: "book expirou durante a checagem in-play antes do PUT" };
      }
      const finalPrelive = evaluatePreliveState(
        finalFresh.event,
        finalInplay.get(textId(batch.eventId)) || currentInplay,
        Date.now()
      );
      const finalStates = pendingLegStates(batch, finalOffers);
      const finalHasExposure = hasMatchedExposure(batch) || finalStates.some((state) =>
        Number(state.matchedStake || 0) >= 0.009 ||
        state.state === "matched" ||
        state.state === "partial"
      );
      const finalMode = pendingRepriceMode(batch, finalPrelive, finalHasExposure);
      if (finalMode !== mode) {
        return {
          skipped: true,
          reason: finalPrelive.reason || "janela de fechamento no minuto final mudou"
        };
      }
      putAttempted = true;
      const dispatchWindow = {
        notBefore: finalPrelive.startAt - PENDING_ENTRY_DEADLINE_LEAD_MS,
        notAfter: finalPrelive.startAt
      };
      return updateOffer(config, token, payload, dispatchWindow);
    }, "protection");
    if (response.skipped) {
      delete batch.repriceConfirmationUnknown;
      delete batch.pendingReprice;
      batch.state = "pending";
      batch.mutation = {
        ...batch.mutation,
        phase: "aborted-stale-offer",
        confirmedAt: Date.now()
      };
      batch.lastAction = `Proteção recalculando: ${response.reason}`;
      return { changed: true, message: batch.lastAction, didPut: false };
    }
    const delays = offerItems(response.body).map((offer) => Number(offer?.delay || 0)).filter(Number.isFinite);
    const waitSeconds = Math.max(1, ...delays) + 3;
    updates.forEach((plan) => {
      const totalStake = plan.state.matchedStake + plan.newStake;
      const payout = plan.state.matchedStake * plan.state.matchedOdds + plan.newStake * plan.newOdds;
      plan.leg.repricedFrom = plan.currentOdds;
      plan.leg.odds = totalStake > 0 ? payout / totalStake : plan.newOdds;
      plan.leg.stake = roundMoney(totalStake);
      plan.leg.repriceCount = Number(plan.leg.repriceCount || 0) + 1;
    });
    applyBatchEconomics(batch, economics);
    batch.lastEditAt = Date.now();
    batch.nextEditAfter = batch.lastEditAt + waitSeconds * 1_000;
    batch.state = "force-reprice-sent";
    batch.pendingReprice = { ...pendingAttempt, at: batch.lastEditAt };
    // HTTP 2xx confirma o recebimento do PUT, não que os novos valores já foram
    // aplicados após o delay. Mantém a barreira até um GET provar o alvo ou o
    // casamento integral da oferta anterior.
    batch.repriceConfirmationUnknown = true;
    batch.mutation = {
      ...batch.mutation,
      phase: "response-confirmed",
      confirmedAt: batch.lastEditAt
    };
    if (mode === "force") {
      batch.forcedCloseRequested = true;
      batch.forcedCloseAt = batch.lastEditAt;
      batch.forcedLoss = Math.max(0, roundMoney(-economics.netProfit));
    }
    batch.lastError = "";
    const result = economics.netProfit < 0
      ? `prejuízo projetado nesta atualização USD ${money(-economics.netProfit)}`
      : `resultado líquido USD ${money(economics.netProfit)}`;
    const oddsLabel = updates.map((plan) => `${plan.currentOdds.toFixed(2)}→${plan.newOdds.toFixed(2)}`).join(" / ");
    const message = `Fechamento no minuto final enviado ${oddsLabel} · ${result} · aguardando confirmação`;
    batch.lastAction = message;
    return { changed: true, message, didPut: true };
  } catch (error) {
    batch.lastEditAt = Date.now();
    if (putAttempted && error?.definite === false) {
      batch.repriceConfirmationUnknown = true;
      batch.state = "reprice-confirmation-unknown";
      batch.pendingReprice = { ...pendingAttempt, at: batch.lastEditAt };
      batch.mutation = {
        ...batch.mutation,
        phase: "confirmation-unknown",
        failedAt: batch.lastEditAt
      };
      batch.lastError = `Proteção enviada sem confirmação: ${errorMessage(error)}; não será repetida automaticamente`;
    } else {
      delete batch.repriceConfirmationUnknown;
      delete batch.pendingReprice;
      batch.state = "pending";
      batch.mutation = {
        ...batch.mutation,
        phase: putAttempted ? "rejected" : "aborted-before-send",
        failedAt: batch.lastEditAt
      };
      batch.nextEditAfter = batch.lastEditAt + 8_000;
      batch.lastError = `Odd não atualizada: ${errorMessage(error)}`;
    }
    return {
      changed: true,
      message: batch.lastError,
      didPut: putAttempted && error?.definite === false
    };
  }
}

function exactFinalAdjustmentCandidates(batch, adjustment, offers) {
  const ownerRef = textId(adjustment?.ownerCustomerRef);
  if (!ownerRef) return [];
  return (offers || []).filter((offer) =>
    customerRefOf(offer) === ownerRef &&
    eventIdOf(offer) === textId(batch?.eventId) &&
    marketIdOf(offer) === textId(batch?.marketId) &&
    runnerIdOf(offer) === textId(adjustment?.runnerId) &&
    normalize(offer?.side || offer?.type).includes(expectedOfferSide(adjustment))
  );
}

function isActiveFinalAdjustment(adjustment) {
  const state = String(adjustment?.offerState || "");
  return Boolean(adjustment && !adjustment.matched && state !== "matched" && state !== "cancelled");
}

function activeFinalAdjustment(batch) {
  const adjustments = batch?.finalReview?.adjustments || [];
  for (let index = adjustments.length - 1; index >= 0; index--) {
    const adjustment = adjustments[index];
    if (isActiveFinalAdjustment(adjustment)) return adjustment;
  }
  return null;
}

function legacyAdjustmentByProof(batch, proof) {
  const adjustments = batch?.finalReview?.adjustments || [];
  const preparedId = textId(proof?.offerId);
  if (preparedId) {
    const byId = adjustments.find((item) =>
      textId(item?.offerId) === preparedId || textId(item?.betId) === preparedId
    );
    if (byId) return byId;
  }
  const customerRef = textId(proof?.customerRef);
  if (!customerRef) return null;
  return adjustments.find((item) =>
    textId(item?.ownerCustomerRef) === customerRef &&
    textId(item?.runnerId) === textId(proof?.runnerId) &&
    expectedOfferSide(item) === proof?.side
  ) || null;
}

function hasLegacyFinalReview(batch) {
  const review = batch?.finalReview;
  return Boolean(
    review &&
    typeof review === "object" &&
    (Array.isArray(review.baseFills) || Array.isArray(review.adjustments))
  );
}

async function retireLegacyFinalReview(
  config,
  settings,
  batch,
  offers,
  token,
  persistMutationIntent = null,
  deps = {}
) {
  const removeOffers = deps.deleteOffersOnce || deleteOffersOnce;
  const readBatchOffers = deps.listOffersForBatches || listOffersForBatches;
  const mutateExchange = deps.withExchangeMutationLock || withExchangeMutationLock;
  const readLatestSettings = deps.readSettings || readSettings;
  const enabled = (value) => value?.enabled !== false && value?.prelive !== false;

  refreshFinalAdjustmentStates(batch, offers || []);
  const acceptedCleanup = batch?.legacyFinalCleanup;
  if (acceptedCleanup?.phase === "delete-accepted-awaiting-get") {
    const acceptedProof = acceptedCleanup.targetProof || { offerId: acceptedCleanup.offerId };
    const acceptedTarget = legacyAdjustmentByProof(batch, acceptedProof);
    const acceptedExact = acceptedTarget
      ? strictExactOfferForLeg(offers || [], batch, acceptedTarget).exact
      : null;
    if (!acceptedTarget || !acceptedExact) {
      batch.lastAction = "Cancelamento legado aceito · oferta ausente no GET, aguardando confirmação segura";
      batch.legacyFinalCleanup = {
        ...acceptedCleanup,
        phase: "delete-accepted-awaiting-get",
        absentReads: Number(acceptedCleanup.absentReads || 0) + 1,
        nextAttemptAt: Date.now() + 30_000
      };
      return { terminal: false, changed: true, wait: true, message: batch.lastAction };
    }
    if (acceptedTarget && acceptedExact && isActiveFinalAdjustment(acceptedTarget)) {
      batch.lastAction = "Cancelamento legado aceito · aguardando a exchange retirar a oferta";
      batch.legacyFinalCleanup = {
        ...acceptedCleanup,
        nextAttemptAt: Date.now() + 5_000
      };
      return { terminal: false, changed: true, wait: true, message: batch.lastAction };
    }
    delete batch.legacyFinalCleanup;
    if (!activeFinalAdjustment(batch)) {
      return { terminal: true, changed: true, message: "Ajuste legado cancelado/encerrado" };
    }
    batch.lastAction = "Ajuste legado encerrado · verificando outros ajustes antigos";
    return { terminal: false, changed: true, wait: false, message: batch.lastAction };
  }
  let adjustment = activeFinalAdjustment(batch);
  if (!adjustment) {
    return { terminal: true, changed: true, message: "Ajuste legado encerrado" };
  }

  let exact = strictExactOfferForLeg(offers || [], batch, adjustment).exact;
  if (!exact) {
    const candidates = exactFinalAdjustmentCandidates(batch, adjustment, offers || []);
    if (candidates.length === 1) {
      adjustment.offerId = offerId(candidates[0]) || adjustment.offerId;
      adjustment.betId = betId(candidates[0]) || adjustment.betId;
      exact = strictExactOfferForLeg(offers || [], batch, adjustment).exact;
    }
  }
  batch.state = "legacy-final-cleanup";
  batch.lastAction = "Equalização retirada · encerrando somente o ajuste legado já enviado";
  batch.lastError = "";
  if (!enabled(settings)) {
    batch.legacyFinalCleanup = {
      ...(batch.legacyFinalCleanup || {}),
      nextAttemptAt: Date.now() + 30_000,
      phase: "paused"
    };
    return { terminal: false, changed: true, wait: true, message: batch.lastAction };
  }
  if (!exact) {
    batch.legacyFinalCleanup = {
      ...(batch.legacyFinalCleanup || {}),
      nextAttemptAt: Date.now() + 30_000,
      phase: "offer-not-found"
    };
    batch.lastError = "Ajuste legado ainda não pôde ser identificado com segurança";
    return { terminal: false, changed: true, wait: true, message: batch.lastError };
  }

  const state = classifyOffer(exact);
  if (state === "matched" || state === "cancelled") {
    refreshFinalAdjustmentStates(batch, [exact]);
    if (!activeFinalAdjustment(batch)) {
      return { terminal: true, changed: true, message: "Ajuste legado encerrado na exchange" };
    }
    delete batch.legacyFinalCleanup;
    batch.lastAction = "Ajuste legado encerrado · verificando outros ajustes antigos";
    return { terminal: false, changed: true, wait: false, message: batch.lastAction };
  }
  const id = offerId(exact) || betId(exact);
  if (!id) {
    batch.lastError = "Ajuste legado sem ID exato para cancelamento";
    return { terminal: false, changed: true, wait: true, message: batch.lastError };
  }
  if (Date.now() < Number(batch?.legacyFinalCleanup?.nextAttemptAt || 0)) {
    return { terminal: false, changed: false, wait: true, message: batch.lastAction };
  }

  const targetProof = {
    offerId: id,
    customerRef: textId(adjustment.ownerCustomerRef),
    runnerId: textId(adjustment.runnerId),
    side: expectedOfferSide(adjustment)
  };
  const cleanupIntent = {
    phase: "delete-dispatching",
    offerId: id,
    targetProof,
    preparedAt: Date.now(),
    nextAttemptAt: Date.now() + 5_000
  };
  const applyIntent = persistMutationIntent || (async (target, updater) => {
    replaceBatchContents(target, updater({ ...target }));
    return { ok: true, batch: target };
  });
  const intent = await applyIntent(batch, (current) => ({
    ...current,
    state: "legacy-final-cleanup",
    legacyFinalCleanup: cleanupIntent,
    mutation: {
      ...current.mutation,
      kind: "legacy-final-delete",
      phase: "dispatching",
      preparedAt: cleanupIntent.preparedAt,
      payloadProof: targetProof
    }
  }));
  if (!intent?.ok) {
    return { terminal: false, changed: false, wait: true, message: "Ajuste legado mudou antes do cancelamento" };
  }

  let deleteAttempted = false;
  try {
    const result = await mutateExchange(async () => {
      const latestSettings = await readLatestSettings(true);
      if (!enabled(latestSettings)) return { skipped: "disabled" };
      let target = legacyAdjustmentByProof(batch, targetProof);
      if (!target || !isActiveFinalAdjustment(target)) return { targetTerminal: true, offers: [] };
      const targetBatch = {
        ...batch,
        finalReview: { ...batch.finalReview, adjustments: [target] }
      };
      const latestOffers = await readBatchOffers(config, token, { [batch.id]: targetBatch });
      refreshFinalAdjustmentStates(batch, latestOffers);
      const current = legacyAdjustmentByProof(batch, targetProof);
      if (!current || !isActiveFinalAdjustment(current)) {
        return { targetTerminal: true, offers: latestOffers };
      }
      const currentExact = strictExactOfferForLeg(latestOffers, batch, current).exact;
      if (!currentExact) return { skipped: "unknown", offers: latestOffers };
      const currentState = classifyOffer(currentExact);
      if (currentState === "matched" || currentState === "cancelled") {
        return { targetTerminal: true, offers: latestOffers };
      }
      const currentId = offerId(currentExact) || betId(currentExact);
      if (!currentId) return { skipped: "unknown", offers: latestOffers };
      deleteAttempted = true;
      await removeOffers(config, token, [currentId]);
      let confirmedOffers = null;
      try {
        confirmedOffers = await readBatchOffers(config, token, { [batch.id]: targetBatch });
      } catch {
        // O WAL permanece até um GET posterior confirmar o cancelamento.
      }
      return { sent: true, deleteAccepted: true, offers: confirmedOffers };
    }, "protection");

    if (Array.isArray(result.offers)) refreshFinalAdjustmentStates(batch, result.offers);
    if (result.deleteAccepted) {
      const preparedTarget = legacyAdjustmentByProof(batch, targetProof);
      const preparedExact = preparedTarget && Array.isArray(result.offers)
        ? strictExactOfferForLeg(result.offers, batch, preparedTarget).exact
        : null;
      const remainingAdjustment = activeFinalAdjustment(batch);
      if (!remainingAdjustment) {
        delete batch.legacyFinalCleanup;
        return { terminal: true, changed: true, message: "Ajuste legado cancelado/encerrado" };
      }
      if (!isActiveFinalAdjustment(preparedTarget)) {
        delete batch.legacyFinalCleanup;
        batch.lastAction = "Ajuste legado encerrado · verificando outros ajustes antigos";
        return { terminal: false, changed: true, wait: false, message: batch.lastAction };
      }
      batch.legacyFinalCleanup = {
        ...cleanupIntent,
        phase: "delete-accepted-awaiting-get",
        deleteAcceptedAt: Date.now(),
        absentReads: Array.isArray(result.offers) && !preparedExact ? 1 : 0,
        nextAttemptAt: Date.now() + (Array.isArray(result.offers) && !preparedExact ? 30_000 : 5_000)
      };
      batch.lastAction = Array.isArray(result.offers) && !preparedExact
        ? "Cancelamento legado aceito · oferta ausente no GET, aguardando confirmação segura"
        : "Cancelamento legado aceito · aguardando confirmação no GET";
      return { terminal: false, changed: true, wait: true, message: batch.lastAction };
    }
    const remainingAdjustment = activeFinalAdjustment(batch);
    if (!remainingAdjustment) {
      delete batch.legacyFinalCleanup;
      return { terminal: true, changed: true, message: "Ajuste legado cancelado/encerrado" };
    }
    const preparedTarget = legacyAdjustmentByProof(batch, targetProof);
    if (result.targetTerminal || !isActiveFinalAdjustment(preparedTarget)) {
      delete batch.legacyFinalCleanup;
      batch.lastAction = "Ajuste legado encerrado · verificando outros ajustes antigos";
      return { terminal: false, changed: true, wait: false, message: batch.lastAction };
    }
    batch.legacyFinalCleanup = {
      ...cleanupIntent,
      phase: result.skipped || (result.sent ? "delete-confirmation-pending" : "waiting")
    };
    batch.lastAction = result.skipped === "disabled"
      ? "Cancelamento do ajuste legado pausado com a execução automática"
      : "Cancelamento do ajuste legado enviado · aguardando confirmação no GET";
    return { terminal: false, changed: true, wait: true, message: batch.lastAction };
  } catch (error) {
    batch.legacyFinalCleanup = {
      ...cleanupIntent,
      phase: deleteAttempted && error?.definite === false ? "delete-confirmation-unknown" : "delete-retry",
      nextAttemptAt: Date.now() + (deleteAttempted && error?.definite === false ? 30_000 : 8_000)
    };
    batch.lastError = deleteAttempted && error?.definite === false
      ? `Cancelamento do ajuste legado sem confirmação: ${errorMessage(error)}`
      : `Cancelamento do ajuste legado não enviado: ${errorMessage(error)}`;
    return { terminal: false, changed: true, wait: true, message: batch.lastError };
  }
}

function reconciliationBatchUrgency(batch, offers, nowMs = Date.now()) {
  if (!batch) return 0;
  const mutationUnknown = Boolean(
    batch.pendingReprice ||
    batch.pendingCancel ||
    batch.cancelConfirmationUnknown ||
    batch.repriceConfirmationUnknown ||
    batch?.finalReview?.confirmationUnknown ||
    batch?.finalReview?.repriceConfirmationUnknown ||
    [
      "sending",
      "confirmation-unknown",
      "cancel-confirmation-unknown",
      "reprice-confirmation-unknown",
      "final-adjustment-confirmation-pending",
      "final-adjustment-confirmation-unknown",
      "final-adjustment-reprice-confirmation-unknown"
    ].includes(String(batch.state || ""))
  );
  if (mutationUnknown) return 1_000;

  const startAt = Number(batch.eventStartAt || 0);
  const atDeadline = startAt > 0 && startAt - Number(nowMs) <= PENDING_ENTRY_DEADLINE_LEAD_MS;
  if (hasLegacyFinalReview(batch)) {
    return activeFinalAdjustment(batch) ? 850 : 400;
  }

  const states = Array.isArray(batch.legs) ? pendingLegStates(batch, offers || []) : [];
  const complete = states.length > 0 && states.every((state) =>
    state.state === "matched" ||
    (Number(state.matchedStake || 0) >= 0.009 && Number(state.remaining || 0) <= 0.009)
  );
  const exposed = !complete && (
    hasMatchedExposure(batch) ||
    states.some((state) =>
      Number(state.matchedStake || 0) >= 0.009 ||
      state.state === "matched" ||
      state.state === "partial"
    )
  );
  if (exposed) return atDeadline ? 900 : 800;
  if (atDeadline) return complete ? 500 : 700;
  return complete ? 200 : 150;
}

async function reconcileBatches(
  config,
  settings,
  batches,
  offers,
  bookGuards,
  token,
  inplay = new Map(),
  persist = true,
  deps = {}
) {
  const cancelUnmatched = deps.maybeCancelUnmatchedBrokenTriangle || maybeCancelUnmatchedBrokenTriangle;
  const acceptMovedOdd = deps.maybeAcceptMovedOdd || maybeAcceptMovedOdd;
  const retireFinalReview = deps.retireLegacyFinalReview || retireLegacyFinalReview;
  let changed = Object.keys(bookGuards || {}).length > 0;
  for (const stateKey of Object.keys(bookGuards || {})) delete bookGuards[stateKey];
  const effects = [];
  const guardOwners = {};
  const commitRevisions = snapshotBatchRevisions(batches);
  const persistMutationIntent = async (batch, updater) => {
    if (persist) {
      mergePersistedBatchState(batch, updater({ ...batch }));
      return { ok: true, batch };
    }
    const expectedRevision = Number(commitRevisions[batch.id] ?? batchRevision(batch));
    const patched = await patchPersistedBatch(
      batch.id,
      (current) => updater({ ...current, ...batch, revision: batchRevision(current) }),
      expectedRevision
    );
    if (patched?.batch) {
      mergePersistedBatchState(batch, patched.batch);
      commitRevisions[batch.id] = batchRevision(batch);
    }
    return patched;
  };
  const now = Date.now();
  const snapshot = { offers, inplay, at: now };
  const finishMatchedBatch = (batchId, batch, requiredCount = batch.legs.length) => {
    batch.state = "matched";
    batch.matchedCount = requiredCount;
    batch.matchedAt ||= now;
    batch.checkedAt = now;
    batch.lastAction = "";
    batch.lastError = "";
    effects.push({
      batchId,
      final: true,
      entry: entryFromBatch(batch, batch.lastAction),
      reportBatch: batch,
      notification: settings.enabled ? {
        title: `${config.appName} · entrada concluída`,
        message: `${batch.eventName} · ${marketLabel(batch.kind, batch.line)}`,
        kind: "matched"
      } : null
    });
    delete batches[batchId];
    changed = true;
  };
  // Detecta assinaturas antigas ambíguas antes que o primeiro lote sem IDs
  // possa se apropriar da única oferta por ordem de iteração.
  const signatureConflicts = quarantineAmbiguousEntrySignatures(batches, offers);
  if (signatureConflicts.changed) changed = true;
  const aliasConflicts = quarantineAmbiguousOfferAliases(batches, offers);
  if (aliasConflicts.changed) changed = true;
  for (const [batchId, batch] of Object.entries(batches)) {
    const claimedElsewhere = claimedOfferIdsByOtherBatches(batches, batchId);
    if (rebindOwnedOffers(batch, offers, claimedElsewhere)) changed = true;
  }
  const quarantined = quarantineDuplicateOfferClaims(batches, offers);
  if (quarantined.changed) changed = true;
  const fingerprintConflicts = quarantineObservedFingerprintConflicts(batches, offers);
  if (fingerprintConflicts.changed) changed = true;
  const orderedBatches = Object.entries(batches).sort((left, right) =>
    reconciliationBatchUrgency(right[1], offers, now) -
      reconciliationBatchUrgency(left[1], offers, now) ||
    Number(left[1]?.eventStartAt || Number.POSITIVE_INFINITY) -
      Number(right[1]?.eventStartAt || Number.POSITIVE_INFINITY) ||
    Number(left[1]?.submittedAt || 0) - Number(right[1]?.submittedAt || 0)
  );
  for (const [batchId, batch] of orderedBatches) {
    const stale = now - Number(batch.submittedAt || 0) > BATCH_MAX_AGE_MS;
    if (batch.state === "sending") {
      const allOwnedIdsKnown = batch.legs.every((leg) => textId(leg.offerId) || textId(leg.betId));
      if (allOwnedIdsKnown) {
        batch.state = "accepted";
        batch.lastError = "";
        batch.mutation = { ...batch.mutation, phase: "accepted-via-get", confirmedAt: now };
      } else if (batch.mutation?.kind === "entry-post" && batch.mutation?.phase === "prepared") {
        batch.state = "entry-not-sent";
        batch.lastAction = "Reserva recuperada antes do POST · mercado liberado para nova leitura";
        effects.push({ batchId, final: true, entry: entryFromBatch(batch, batch.lastAction) });
        delete batches[batchId];
        changed = true;
        continue;
      } else {
        batch.state = "confirmation-unknown";
        batch.lastAction = "POST interrompido · aguardando identificação exata das três ofertas";
        batch.lastError = batch.lastAction;
        batch.mutation = {
          ...batch.mutation,
          phase: "confirmation-unknown",
          recoveredAt: now
        };
        effects.push({ batchId, entry: entryFromBatch(batch, batch.lastAction) });
        batches[batchId] = batch;
        changed = true;
        continue;
      }
    }

    const identityConflicts = trackedBatchOrders(batch).filter((leg) => leg?.identityConflict === true);
    if (identityConflicts.length) {
      batch.state = "confirmation-unknown";
      batch.checkedAt = now;
      batch.lastAction = "Conflito de identidade · aguardando oferta exclusiva; nenhuma mutação será enviada";
      batch.lastError = batch.lastAction;
      batch.mutation = {
        ...batch.mutation,
        phase: "identity-conflict",
        identityConflictAt: Number(batch?.mutation?.identityConflictAt || now)
      };
      effects.push({ batchId, entry: entryFromBatch(batch, batch.lastAction) });
      batches[batchId] = batch;
      changed = true;
      continue;
    }

    if (hasLegacyFinalReview(batch)) {
      batch.checkedAt = now;
      const retired = await retireFinalReview(
        config,
        settings,
        batch,
        offers,
        token,
        persistMutationIntent,
        deps
      );
      if (!retired.terminal) {
        effects.push({
          batchId,
          entry: entryFromBatch(batch, retired.message || batch.lastAction || "Encerrando ajuste legado")
        });
        batches[batchId] = batch;
        changed = true;
        continue;
      }
      const frozenBaseValid = validFinalBaseFills(batch);
      const originalStates = pendingLegStates(batch, offers);
      const originalsComplete = frozenBaseValid || (
        originalStates.length === batch.legs.length &&
        originalStates.every((state) => state.exactValid && state.state === "matched")
      );
      if (originalsComplete) {
        const legacyEconomics = matchedExposureForBatch(batch, offers, settings.commission);
        normalizeLegacySettledOrders(batch, offers);
        if (legacyEconomics) applyBatchEconomics(batch, legacyEconomics);
        finishMatchedBatch(batchId, batch, batch.legs.length);
        continue;
      }
      // Snapshot legado malformado não pode apagar o acompanhamento das três
      // ordens originais. Após drenar ajustes antigos, retoma o reconciliador
      // normal sem impedir que novos lotes sejam enviados.
      delete batch.finalReview;
      delete batch.legacyFinalCleanup;
      batch.state = "accepted";
      batch.lastAction = "Ajuste legado encerrado · retomando confirmação das entradas originais";
      batch.lastError = "";
      changed = true;
    }

    // Um PUT sem resposta precisa ser resolvido antes de qualquer decisão 3/3.
    // O GET pode já trazer o último fragmento casado; nesse caso primeiro fixa
    // o novo alvo contábil do PUT e somente o ciclo seguinte encerra o lote.
    if (batch.pendingReprice || batch.repriceConfirmationUnknown) {
      const confirmation = await acceptMovedOdd(
        config,
        settings,
        batch,
        offers,
        token,
        inplay?.get?.(batch.eventId) || null,
        snapshot,
        persistMutationIntent,
        deps
      );
      const message = confirmation.message || confirmation.reason ||
        "aguardando GET confirmar a proteção anterior";
      batch.lastAction = message;
      effects.push({ batchId, entry: entryFromBatch(batch, message) });
      batches[batchId] = batch;
      changed = true;
      continue;
    }

    const runnerIds = batch.legs.map((leg) => textId(leg.runnerId));
    const totals = matchedBackTotals(offers, batch.eventId, batch.marketId, runnerIds);
    const legStates = pendingLegStates(batch, offers);
    const requiredCount = batch.legs.length;
    let matchedCount = 0;
    batch.legs.forEach((leg, index) => {
      const reconciledState = legStates[index];
      const strict = reconciledState.strict;
      const exact = strict.exact;
      const baseline = Number(leg.matchedBaseline);
      const requested = legTargetStake(leg);
      // Só a oferta individual comprovadamente pertencente a esta perna pode
      // concluir o lote. Totais agregados incluem ofertas de outros lotes,
      // extensões ou apps e não constituem prova de identidade — inclusive
      // para registros legados sem IDs persistidos.
      const matched = exact ? reconciledState.state === "matched" : false;
      leg.matched = matched;
      leg.offerState = exact ? reconciledState.state : (strict.candidate ? "invalid" : "unknown");
      leg.matchedTotal = roundMoney(totals[index]);
      leg.matchedStake = exact
        ? roundMoney(reconciledState.matchedStake)
        : (matched ? requested : roundMoney(reconciledState.matchedStake));
      leg.matchedOdds = exact
        ? reconciledState.matchedOdds
        : Number(leg.matchedOdds || leg.odds || 0);
      leg.remainingStake = exact
        ? roundMoney(
            reconciledState.state === "open" || reconciledState.state === "partial"
              ? reconciledState.remaining
              : 0
          )
        : Math.max(0, roundMoney(requested - leg.matchedStake));
      if (matched && leg.matchedStake > 0) {
        if (leg.matchedOdds >= 1.01) leg.odds = leg.matchedOdds;
      }
      if (matched) matchedCount++;
    });

    batch.matchedCount = matchedCount;
    if (!batch.firstMatchedAt && batch.legs.some((leg) => Number(leg.matchedStake || 0) >= 0.009 || leg.matched)) {
      batch.firstMatchedAt = now;
    }
    batch.checkedAt = now;
    if (matchedCount === requiredCount) {
      const actualEconomics = matchedOnlyBatchEconomics(
        pendingLegStates(batch, offers),
        settings.commission
      );
      if (actualEconomics) applyBatchEconomics(batch, actualEconomics);
      finishMatchedBatch(batchId, batch, requiredCount);
      continue;
    } else {
      const unmatchedCancel = await cancelUnmatched(
        config,
        settings,
        batch,
        offers,
        token,
        persistMutationIntent
      );
      if (unmatchedCancel.cancelled) {
        effects.push({
          batchId,
          final: true,
          entry: entryFromBatch(batch, unmatchedCancel.message)
        });
        delete batches[batchId];
        changed = true;
        continue;
      }
      if (unmatchedCancel.wait) {
        const cancelLabel = unmatchedCancel.message || batch.lastAction || batch.lastError ||
          "Aguardando confirmação do cancelamento";
        effects.push({ batchId, entry: entryFromBatch(batch, cancelLabel) });
        batches[batchId] = batch;
        changed = true;
        continue;
      }
      let repriceMessage = "";
      const repriced = await acceptMovedOdd(
        config,
        settings,
        batch,
        offers,
        token,
        inplay?.get?.(batch.eventId) || null,
        snapshot,
        persistMutationIntent,
        deps
      );
      if (repriced.changed) {
        changed = true;
        if (repriced.didPut) snapshot.at = 0;
      }
      repriceMessage = repriced.message || "";
      if (
        stale && !repriced.changed &&
        batch.state !== "force-waiting" &&
        batch.state !== "reprice-confirmation-unknown" &&
        batch.state !== "force-reprice-sent"
      ) {
        batch.state = "exposure-needs-action";
        batch.lastError = "Lote pendente há mais de 24h; acompanhamento mantido até confirmação real";
      }
      const label = batch.state === "confirmation-unknown"
        ? "Envio sem confirmação"
        : batch.state === "reprice-confirmation-unknown"
          ? "Proteção enviada sem confirmação — aguardando GET antes de recalcular"
        : batch.state === "exposure-needs-action"
          ? batch.lastAction || "Exposição pendente — acompanhamento mantido"
          : repriceMessage || batch.lastAction || `${matchedCount}/${requiredCount} backs casados`;
      effects.push({ batchId, entry: entryFromBatch(batch, label) });
      batches[batchId] = batch;
      changed = true;
    }
  }
  if (changed && persist) {
    const local = await chrome.storage.local.get({ surebetReconciliationEffects: {} });
    const outbox = local.surebetReconciliationEffects &&
      typeof local.surebetReconciliationEffects === "object"
      ? { ...local.surebetReconciliationEffects }
      : {};
    for (const effect of effects) {
      if (!effect.final) continue;
      const effectId = reconciliationEffectId(effect);
      outbox[effectId] = { ...effect, effectId, createdAt: Number(effect.createdAt || Date.now()) };
    }
    await chrome.storage.local.set({
      surebetBatches: batches,
      surebetBookGuards: bookGuards,
      surebetReconciliationEffects: outbox
    });
    await applyReconciliationEffects(config, effects, effects.map((effect) => effect.batchId));
    await drainReconciliationEffectOutbox(config);
  }
  return { batches, bookGuards, effects, guardOwners, commitRevisions };
}

function attachCreatedOfferIds(legs, body) {
  const created = offerItems(body);
  let attached = 0;
  legs.forEach((leg) => {
    const ownerRef = textId(leg?.ownerCustomerRef);
    const candidates = created.filter((offer) => {
      const observedRef = customerRefOf(offer);
      if (!(offerId(offer) || betId(offer))) return false;
      if (runnerIdOf(offer) !== textId(leg.runnerId)) return false;
      if (!normalize(offer?.side || "back").includes("back")) return false;
      if (ownerRef && observedRef && observedRef !== ownerRef) return false;
      return observedRef === ownerRef || offerEntryFingerprintCompatible(offer, leg);
    });
    if (candidates.length !== 1) return;
    const found = candidates[0];
    const oid = offerId(found);
    const bid = betId(found);
    if (oid) leg.offerId = oid;
    if (bid) leg.betId = bid;
    if (leg.offerId || leg.betId) {
      leg.identityConfirmed = true;
      leg.identitySource = customerRefOf(found) ? "customer-ref" : "entry-signature";
      attached++;
    }
  });
  return attached;
}

function buildReportPayload(config, batch) {
  const legs = trackedBatchOrders(batch);
  return {
    kind: "surebet",
    operationId: batch.id,
    eventId: batch.eventId,
    eventName: batch.eventName,
    marketName: marketLabel(batch.kind, batch.line),
    scoreLabel: batch.phase === "live" ? `Live ${batch.minute >= 0 ? `${batch.minute}'` : ""}`.trim() : "Pré-live",
    layOdds: Math.max(0, ...legs.map((leg) => Number(leg.odds || 0))),
    stake: batch.totalStake,
    liability: batch.totalStake,
    expectedProfit: batch.netProfit,
    realizedProfit: batch.netProfit,
    appProduct: config.product,
    surebetLegs: legs.map((leg) => ({
      selection: leg.name,
      venue: config.venue,
      side: expectedOfferSide(leg),
      odds: leg.odds,
      stake: leg.stake
    })),
    source: "extensao",
    event: {
      type: Number(batch.netProfit || 0) < 0 ? "red" : "green",
      stake: batch.totalStake,
      profit: batch.netProfit
    }
  };
}

async function sendReportPayload(config, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REPORT_TIMEOUT_MS);
  try {
    const response = await fetch(`${config.panel}/api/indications`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify(payload)
    });
    await response.text();
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

function withReportOutboxLock(task) {
  const next = reportOutboxQueue.catch(() => undefined).then(task);
  reportOutboxQueue = next.catch(() => undefined);
  return next;
}

async function flushReportOutbox(config) {
  if (reportFlushPromise) return reportFlushPromise;
  reportFlushPromise = withReportOutboxLock(async () => {
    const local = await chrome.storage.local.get({ surebetReportOutbox: {} });
    const outbox = local.surebetReportOutbox && typeof local.surebetReportOutbox === "object"
      ? { ...local.surebetReportOutbox }
      : {};
    const now = Date.now();
    const due = Object.values(outbox)
      .filter((item) => Number(item?.nextAttemptAt || 0) <= now)
      .sort((a, b) => Number(a?.createdAt || 0) - Number(b?.createdAt || 0))
      .slice(0, 3);
    let changed = false;
    for (const item of due) {
      const operationId = textId(item?.operationId);
      if (!operationId || !item?.payload) continue;
      const sent = await sendReportPayload(config, item.payload);
      if (sent) {
        delete outbox[operationId];
      } else {
        const attempts = Number(item.attempts || 0) + 1;
        outbox[operationId] = {
          ...item,
          attempts,
          lastAttemptAt: Date.now(),
          nextAttemptAt: Date.now() + Math.min(5 * 60_000, 5_000 * (2 ** Math.min(attempts, 6)))
        };
      }
      changed = true;
    }
    if (changed) await chrome.storage.local.set({ surebetReportOutbox: outbox });
    return { pending: Object.keys(outbox).length };
  }).catch(() => ({ pending: -1 })).finally(() => {
    reportFlushPromise = null;
  });
  return reportFlushPromise;
}

async function enqueueReportOutbox(config, batch) {
  const operationId = textId(batch?.id);
  if (!operationId) return { pending: -1 };
  await withReportOutboxLock(async () => {
    const local = await chrome.storage.local.get({ surebetReportOutbox: {} });
    const outbox = local.surebetReportOutbox && typeof local.surebetReportOutbox === "object"
      ? { ...local.surebetReportOutbox }
      : {};
    const previous = outbox[operationId] || {};
    outbox[operationId] = {
      operationId,
      payload: buildReportPayload(config, batch),
      createdAt: Number(previous.createdAt || Date.now()),
      attempts: Number(previous.attempts || 0),
      nextAttemptAt: 0
    };
    await chrome.storage.local.set({ surebetReportOutbox: outbox });
  });
  return { queued: true };
}

async function report(config, batch) {
  const queued = await enqueueReportOutbox(config, batch);
  if (!queued?.queued) return { pending: -1 };
  // Se este enqueue esperou um flush anterior, aguarda o `finally` dele
  // liberar o marcador antes de iniciar o flush da operação recém-gravada.
  const previousFlush = reportFlushPromise;
  if (previousFlush) await previousFlush;
  return flushReportOutbox(config);
}

async function notify(title, message, kind = "sent") {
  try {
    const settings = await readSettings();
    if (settings.soundAlerts) {
      for (const tab of await matchbookTabs()) {
        try {
          await chrome.tabs.sendMessage(tab.id, { type: "SMB_PLAY_SOUND", kind });
        } catch {
          // Painel pode estar ausente nesta aba.
        }
      }
    }
  } catch {
    // Som não altera o fluxo de ordens.
  }
  try {
    await chrome.notifications.create({
      type: "basic",
      iconUrl: chrome.runtime.getURL("icons/icon128.png"),
      title,
      message
    });
  } catch {
    // Notificação não altera o fluxo de ordens.
  }
}

function normalize(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function textId(value) {
  return value === null || value === undefined ? "" : String(value);
}

function marketLabel(kind, line = null) {
  return "Match Odds";
}

function apiError(body, status) {
  const message = body?.message || body?.error || body?.errors?.[0]?.message || body?.errors?.[0]?.msg;
  return `Ticklay HTTP ${status}${message ? `: ${String(message)}` : ""}`;
}

function errorMessage(error) {
  return String(error?.message || error || "Erro desconhecido");
}

function roundMoney(value) {
  const numeric = Number(value);
  const tolerance = Math.sign(numeric) * Number.EPSILON * Math.max(1, Math.abs(numeric)) * 4;
  return Math.round((numeric + tolerance) * 100) / 100;
}

function floorMoney(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return numeric;
  const scaled = numeric * 100;
  const tolerance = Number.EPSILON * Math.max(1, Math.abs(scaled)) * 128;
  return Math.floor(scaled + tolerance) / 100;
}

function money(value) {
  return roundMoney(value).toFixed(2).replace(".", ",");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

self.installSurebetWorker = installSurebetWorker;
self.__SUREBET_TICKLAY_TEST__ = Object.freeze({
  pageHasMore,
  marketKind,
  extractMarketQuote,
  makeOpportunity,
  validBatch,
  calculateOrder,
  applyBatchCentSignature,
  findBatchCentSignature,
  buildEntryPayload,
  entryPayloadProof,
  ticklayPlacementFromResponse,
  visibleL1Liquidity,
  classifyOffer,
  offerOdds,
  offerMatchedOdds,
  offerStake,
  offerMatchedSize,
  matchedBackTotals,
  isSurebetLegMatched,
  reconciledLegMatched,
  reconciledBatchLegMatched,
  readMatchbookHeaderBalance,
  readCurrentMatchbookHeaderBalance,
  parseMatchbookBalanceText,
  extractBalance,
  executableBalanceForCycle,
  mutationHttpFailureIsDefinite,
  normalizeBookGuards,
  eventPhase,
  parseEventStart,
  ticklayDateToIso,
  collectionValues,
  normalizeTicklayBody,
  normalizeTicklayEvent,
  eventRoot,
  eventCompetitionName,
  evaluatePreliveState,
  evaluatePreliveEligibility,
  classifyKnownEvents,
  liquidityQueueKey,
  calculateLiquidityQueueMetrics,
  catalogWindow,
  eventInCatalogWindow,
  catalogPageEntirelyAfterHorizon,
  quoteFreshEnough,
  syncLiquidityQueueState,
  summarizeLiquidityQueue,
  recordLiquidityQueueSample,
  planLiquidityQueueReads,
  nextLiquidityQueueDelay,
  transientBookReadError,
  parseRetryAfterMs,
  retryWaitMsForError,
  resetTicklayRateLimit,
  noteTicklayRateLimit,
  ticklayRateLimitActiveNow,
  noteCycleRateLimit,
  currentBookConcurrency,
  rateLimitedScanDelay,
  summarizeBookReads,
  successScanLastError,
  getJson,
  endpointUrl,
  isTicklayMarketRead,
  readSelectedBooks,
  opportunityKey,
  opportunityStateKey,
  quoteBookFingerprint,
  quoteBookVersion,
  markLiquidityReread,
  consumeLiquidityReread,
  shouldRereadLiquidityOnEntry,
  normalizedBackLevels,
  normalizedLayLevels,
  inplayMapFromBody,
  fetchInplayInfoStrict,
  validateFinalEntryBook,
  withExchangeMutationLock,
  fixedOrderEconomics,
  pendingRepriceMode,
  repriceEconomicsAllowed,
  batchRevision,
  snapshotBatchRevisions,
  normalizeBatchCentSequences,
  batchSequenceFloor,
  entryRequiresFinalBookReread,
  readNextBatchSequence,
  usedStakeCentsByRunner,
  batchCentSequenceSnapshot,
  rollbackBatchCentReservation,
  reserveBatch,
  removePersistedBatch,
  patchPersistedBatch,
  mergeReconciliationResult,
  applyReconciliationEffects,
  drainReconciliationEffectOutbox,
  drainReconciliationEffectsAndInvalidate,
  runFallbackAlarmCycle,
  sameExecutionFrame,
  executePageRequestInFrame,
  pageRequest,
  readFinalEntryBookOnce,
  allTrackedLegOffersPresent,
  customerRefOf,
  offerIdentityIds,
  offerIdentityKey,
  observedOfferTotalStake,
  offerEntryFingerprintCompatible,
  isExactBackOfferForLeg,
  strictExactOfferForLeg,
  rebindOwnedOffers,
  claimedOfferIdsByOtherBatches,
  duplicateOfferClaimDenials,
  quarantineDuplicateOfferClaims,
  immutableEntrySignatureKey,
  quarantineAmbiguousOfferAliases,
  quarantineObservedFingerprintConflicts,
  quarantineAmbiguousEntrySignatures,
  pendingLegStates,
  entryOddsByRunner,
  sameEntryOdds,
  batchMutationNeedsConfirmation,
  entryBatchPeers,
  entryBatchPeerSnapshot,
  priorBatchResolvedForEntry,
  evaluateEntryBatchGate,
  readEntryBatchGate,
  reconcileUnknownReprice,
  projectedBatchEconomics,
  matchedOnlyBatchEconomics,
  economicsFromGross,
  batchReconciliationDue,
  nextBatchReconciliationDelay,
  originalLegFullyMatched,
  batchHasUnmatchedOriginalLeg,
  countPendingOriginalBatches,
  repricePlansStillExecutable,
  buildRepricePlans,
  repriceUpdatesForMode,
  triangleStillSurebet,
  unmatchedExactOfferIds,
  inspectCancelOutcome,
  maybeCancelUnmatchedBrokenTriangle,
  maybeAcceptMovedOdd,
  validateRepricePlans,
  reconciliationBatchUrgency,
  reconcileBatches,
  retireLegacyFinalReview,
  entryFromBatch,
  normalizedEntryTotal,
  upsertEntry,
  setStatus,
  attachCreatedOfferIds,
  buildReportPayload,
  flushReportOutbox,
  report,
  executableOddForStake,
  normalizeAccountCommission,
  authenticatedAccountInfo,
  readMatchbookAccount,
  buildMatchbookUpdatePayload,
  deleteOffersOnce
});
