const GUEST_TOKEN = "577717_e8a11c8e70edcbd95c5e9db17d0f6f4";
const MIN_STAKE = 1;
const L1_USABLE_RATIO = 0.85;
const BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const PRELIVE_OPEN_LEAD_MS = 20 * 60 * 1_000;
const PRELIVE_CLOSE_LEAD_MS = 5 * 60 * 1_000;
const PRELIVE_FORCE_LEAD_MS = 4 * 60 * 1_000;
const ENTRY_FRESH_PRICE_DEPTH = 1;
const ENTRY_CONFIRMATION_DELAY_MS = 220;
const ENTRY_MIN_TOP_LIQUIDITY_RETENTION = 0.8;
const CORRECTION_PRICE_DEPTH = 2;
const OFFER_EDIT_MIN_INTERVAL_MS = 750;
const CORRECTION_INTERVAL_MS = 750;
const REQUEST_TIMEOUT_MS = 12_000;
const REPORT_TIMEOUT_MS = 5_000;
const HEADER_BALANCE_MIN_INTERVAL_MS = 6_000;
const HEADER_BALANCE_TRADE_CACHE_MS = 1_500;
const SNAPSHOT_REUSE_MAX_AGE_MS = 2_000;
const CATALOG_REFRESH_INTERVAL_MS = 30_000;
const INPLAY_REFRESH_INTERVAL_MS = 1_000;
const HOT_SCAN_MIN_INTERVAL_MS = 100;
const HOT_SCAN_MAX_INTERVAL_MS = 250;
const HOT_PRELIVE_LOOKAHEAD_MS = 25 * 60 * 1_000;
const HOT_LIVE_MINUTE_FROM = 40;
const HOT_LIVE_MINUTE_TO = 55;
const HOT_QUEUE_MAX_EVENTS = 18;
const HOT_BOOK_CONCURRENCY = 6;

const FIXED_OPERATIONAL_SETTINGS = Object.freeze({
  commission: 4.5,
  minRoi: 0.05
});

const DEFAULTS = Object.freeze({
  enabled: false,
  prelive: true,
  soundAlerts: true,
  preliveBankPct: 100,
  ...FIXED_OPERATIONAL_SETTINGS
});

let running = false;
let correctionRunning = false;
let lastBalanceVia = "";
let lastHeaderRead = { at: 0, value: null };
let continuousTimer = null;
let correctionTimer = null;
let balanceRefreshPromise = null;
let lastBalancePublishAt = 0;
let reportFlushPromise = null;
let reportOutboxQueue = Promise.resolve();
let discoveryCatalog = { events: [], pages: 0, refreshedAt: 0 };
let discoveryInplay = { map: new Map(), refreshedAt: 0 };
let hotQueueCursor = 0;
let nextEntryScanDelayMs = 2_000;
const keepalivePorts = new Set();
const entryMutationBatchIds = new Set();

function remoteControl() {
  const control = self.__SBEM_CONTROL__;
  if (!control) throw new Error("Módulo de controle remoto não carregado");
  return control;
}

function controlOperationFromBatch(batch, message = "") {
  return {
    operationId: String(batch?.id || ""),
    eventId: String(batch?.eventId || ""),
    eventName: String(batch?.eventName || ""),
    marketId: String(batch?.marketId || ""),
    marketName: marketLabel(batch?.kind, batch?.line),
    minute: Number.isFinite(Number(batch?.minute)) ? Number(batch.minute) : null,
    entryMode: String(batch?.entryMode || batch?.phase || ""),
    eventStartAt: Number.isFinite(Number(batch?.eventStartAt)) ? Number(batch.eventStartAt) : null,
    totalStake: Number.isFinite(Number(batch?.totalStake)) ? Number(batch.totalStake) : null,
    expectedProfit: Number.isFinite(Number(batch?.netProfit)) ? Number(batch.netProfit) : null,
    realizedProfit: batch?.state === "matched" && Number.isFinite(Number(batch?.netProfit))
      ? Number(batch.netProfit)
      : null,
    legs: (Array.isArray(batch?.legs) ? batch.legs : []).map((leg) => ({
      runnerId: String(leg?.runnerId || ""),
      selection: String(leg?.name || leg?.result || ""),
      odds: Number.isFinite(Number(leg?.odds)) ? Number(leg.odds) : null,
      stake: Number.isFinite(Number(leg?.stake)) ? Number(leg.stake) : null,
      matchedStake: Number.isFinite(Number(leg?.matchedStake)) ? Number(leg.matchedStake) : null,
      remainingStake: Number.isFinite(Number(leg?.remainingStake)) ? Number(leg.remainingStake) : null
    })),
    message: String(message || batch?.lastError || batch?.lastAction || "")
  };
}

async function authorizeMutation(config, action, batch, settings, message) {
  const local = await chrome.storage.local.get({ surebetBatches: {} });
  const decision = await remoteControl().authorize(
    config,
    action,
    controlOperationFromBatch(batch, message),
    {
      pendingCount: Object.keys(local.surebetBatches || {}).length,
      running: true,
      localEnabled: settings.enabled
    }
  );
  if (!decision.allowed) throw new Error(decision.reason || "Ação bloqueada pelo controle remoto");
  const permitId = String(decision.permit?.permitId || "");
  await remoteControl().commitMutation(config, {
    permitId,
    action,
    operation: controlOperationFromBatch(batch, message)
  });
  batch.controlPermitId = permitId;
  batch.controlAction = action;
  return decision;
}

async function auditBatch(config, batch, status, message, action = null) {
  await remoteControl().queueAudit(config, {
    permitId: batch?.controlPermitId || null,
    action: action || batch?.controlAction || "open_batch",
    status,
    operation: controlOperationFromBatch(batch, message)
  });
}

function installSurebetWorker(config) {
  const alarmName = `surebet-${config.venue}-fallback`;
  void remoteControl().ensureDeviceId();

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
    await chrome.storage.sync.remove(["live", "liveBankPct"]);
    const local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    const valid = Object.fromEntries(
      Object.entries(local.surebetBatches || {}).filter(([, batch]) => validBatch(batch))
    );
    const guards = normalizeBookGuards(local.surebetBookGuards);
    await chrome.storage.local.set({ surebetBatches: valid, surebetBookGuards: guards });
    await chrome.storage.local.remove(["executed", "lastError", "status"]);
  });

  chrome.runtime.onStartup.addListener(createAlarm);

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === alarmName) {
      void scan(config, "alarme");
      scheduleCorrection(config, 0);
    }
  });

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === "SBEL_GET_STATE") {
      void Promise.all([
        chrome.storage.sync.get(DEFAULTS),
        chrome.storage.local.get({
          surebetStatus: {},
          surebetEntries: [],
          surebetOpportunities: [],
          surebetBatches: {},
          surebetBookGuards: {},
          surebetProtectionStatus: {}
        })
      ]).then(([settings, local]) => reply({
        ok: true,
        settings,
        status: local.surebetStatus || {},
        entries: local.surebetEntries || [],
        opportunities: local.surebetOpportunities || [],
        pending: Object.keys(local.surebetBatches || {}).length,
        protection: local.surebetProtectionStatus || {},
        control: remoteControl().displayState()
      }));
      return true;
    }
    if (message?.type === "SBEL_SET_SETTINGS") {
      void (async () => {
        const patch = message.patch || {};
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
      message?.type === "SBEL_SCAN_NOW"
    ) {
      scan(config, "manual")
        .then((result) => reply({ ok: true, result }))
        .catch((error) => reply({ ok: false, error: errorMessage(error) }));
      return true;
    }
    return false;
  });

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== "surebet-betespecial-mixed-keepalive") return;
    keepalivePorts.add(port);
    const tick = () => {
      void (async () => {
        const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
        if (!running) scheduleContinuous(config, 0);
        scheduleCorrection(config, 0);
        if (settings.enabled) void publishFreshHeaderBalance(config);
        void flushReportOutbox(config);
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
    if (keepalivePorts.size && !correctionRunning && !correctionTimer) {
      scheduleCorrection(config, 0);
    }
  }, 1_000);

  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab?.id || !/betespecial\.bet\.br/i.test(tab.url || "")) {
      await chrome.tabs.create({ url: config.web });
      return;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "SBEL_SHOW_PANEL" });
    } catch {
      await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["content/inject.css"] });
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/panel.js"] });
    }
  });
}

function scheduleContinuous(config, delayMs = 250) {
  if (!keepalivePorts.size || running || continuousTimer) return;
  continuousTimer = setTimeout(async () => {
    continuousTimer = null;
    const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
    if (!settings.enabled || running || !keepalivePorts.size) return;
    await scan(config, "contínuo");
  }, Math.max(0, delayMs));
}

function scheduleCorrection(config, delayMs = CORRECTION_INTERVAL_MS) {
  if (!keepalivePorts.size || correctionRunning || correctionTimer) return;
  correctionTimer = setTimeout(async () => {
    correctionTimer = null;
    await runCorrectionEngine(config, "proteção paralela");
  }, Math.max(0, delayMs));
}

async function mergeCorrectionResult(originalIds, batches, bookGuards) {
  const local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
  const mergedBatches = { ...(local.surebetBatches || {}) };
  for (const batchId of originalIds) {
    if (batches[batchId]) mergedBatches[batchId] = batches[batchId];
    else delete mergedBatches[batchId];
  }
  const mergedGuards = { ...(local.surebetBookGuards || {}), ...(bookGuards || {}) };
  await chrome.storage.local.set({ surebetBatches: mergedBatches, surebetBookGuards: mergedGuards });
  return mergedBatches;
}

async function runCorrectionEngine(config, trigger = "proteção") {
  if (correctionRunning) return { skipped: true, reason: "motor de correção em andamento" };
  correctionRunning = true;
  const startedAt = Date.now();
  try {
    const local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    const allBatches = normalizeBatches(local.surebetBatches);
    const batches = Object.fromEntries(Object.entries(allBatches).filter(([batchId, batch]) =>
      !entryMutationBatchIds.has(batchId) &&
      !(batch?.state === "sending" && Date.now() - Number(batch?.submittedAt || 0) < 30_000)
    ));
    const originalIds = Object.keys(batches);
    if (!originalIds.length) {
      await chrome.storage.local.set({
        surebetProtectionStatus: {
          active: false,
          message: "Sem lote pendente",
          pending: 0,
          checkedAt: Date.now(),
          durationMs: Date.now() - startedAt
        }
      });
      return { pending: 0 };
    }

    const session = await findSession();
    if (!session.token) throw new Error(`${config.label} desconectada para proteção`);
    await ensureApiCookies(config, session.token);
    const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
    const lease = await remoteControl().acquireLease(config, {
      force: true,
      pendingCount: originalIds.length,
      running: true,
      localEnabled: settings.enabled
    });
    settings.remoteProtectionAllowed = remoteControl().allowsProtection(lease);
    const [offers, inplay] = await Promise.all([
      listAllOffers(config, session.token),
      fetchInplayInfo(config, session.token)
    ]);
    const snapshot = { at: Date.now(), offers, inplay };
    const result = await reconcileBatches(
      config,
      settings,
      batches,
      offers,
      normalizeBookGuards(local.surebetBookGuards),
      session.token,
      inplay,
      false,
      snapshot
    );
    const merged = await mergeCorrectionResult(originalIds, result.batches, result.bookGuards);
    await chrome.storage.local.set({
      surebetProtectionStatus: {
        active: Object.keys(merged).length > 0,
        message: Object.keys(merged).length
          ? "Proteção/equalização acompanhando as pernas pendentes"
          : "Todos os lotes confirmados",
        pending: Object.keys(merged).length,
        checkedAt: Date.now(),
        durationMs: Date.now() - startedAt,
        trigger,
        lastError: ""
      }
    });
    return { pending: Object.keys(merged).length };
  } catch (error) {
    await chrome.storage.local.set({
      surebetProtectionStatus: {
        active: true,
        message: "Proteção aguardando nova leitura",
        checkedAt: Date.now(),
        durationMs: Date.now() - startedAt,
        trigger,
        lastError: errorMessage(error)
      }
    });
    return { error: errorMessage(error) };
  } finally {
    correctionRunning = false;
    scheduleCorrection(config, Number(config.correctionIntervalMs || CORRECTION_INTERVAL_MS));
  }
}

async function persistBatch(batch) {
  const local = await chrome.storage.local.get({ surebetBatches: {} });
  const batches = { ...(local.surebetBatches || {}), [batch.id]: batch };
  await chrome.storage.local.set({ surebetBatches: batches });
  return batches;
}

async function removePersistedBatch(batchId) {
  const local = await chrome.storage.local.get({ surebetBatches: {} });
  const batches = { ...(local.surebetBatches || {}) };
  delete batches[batchId];
  await chrome.storage.local.set({ surebetBatches: batches });
  return batches;
}

async function hasPendingStateKey(stateKey) {
  const local = await chrome.storage.local.get({ surebetBatches: {} });
  return Object.values(local.surebetBatches || {}).some((batch) => batchStateKey(batch) === stateKey);
}

function refreshDue(lastAt, intervalMs, nowMs = Date.now()) {
  return !Number.isFinite(Number(lastAt)) || Number(lastAt) <= 0 ||
    Number(nowMs) - Number(lastAt) >= Math.max(100, Number(intervalMs) || 0);
}

async function discoverySnapshot(config, token, forceCatalog = false) {
  const now = Date.now();
  const catalogInterval = Number(config.catalogRefreshIntervalMs || CATALOG_REFRESH_INTERVAL_MS);
  const inplayInterval = Number(config.inplayRefreshIntervalMs || INPLAY_REFRESH_INTERVAL_MS);
  const catalogDue = forceCatalog || !Number(discoveryCatalog.refreshedAt) ||
    refreshDue(discoveryCatalog.refreshedAt, catalogInterval, now);
  const inplayDue = refreshDue(discoveryInplay.refreshedAt, inplayInterval, now);

  const [catalogResult, inplayResult] = await Promise.all([
    catalogDue ? listAllEvents(config, token).catch((error) => {
      if (!Number(discoveryCatalog.refreshedAt)) throw error;
      return null;
    }) : Promise.resolve(null),
    inplayDue ? fetchInplayInfo(config, token).catch(() => null) : Promise.resolve(null)
  ]);

  if (catalogResult && Array.isArray(catalogResult.events)) {
    discoveryCatalog = { ...catalogResult, refreshedAt: Date.now() };
  }
  if (inplayResult instanceof Map) {
    discoveryInplay = { map: inplayResult, refreshedAt: Date.now() };
  }
  return {
    events: discoveryCatalog.events,
    pages: discoveryCatalog.pages,
    catalogRefreshed: Boolean(catalogResult),
    catalogAgeMs: Math.max(0, Date.now() - Number(discoveryCatalog.refreshedAt || 0)),
    inplay: discoveryInplay.map
  };
}

function hotEventDescriptor(event, inplay, nowMs = Date.now()) {
  const eventId = textId(event?.id);
  if (!eventId) return null;
  const state = evaluatePreliveState(event, inplay, nowMs);
  if (state.ok) {
    return { event, eventId, state, entryReady: true, priority: 0 };
  }
  const phase = eventPhase(event, inplay);
  // O catálogo mantém uma margem até 25 minutos para não depender de uma nova
  // página no segundo exato em que abre a janela. O book pré-live, porém, só é
  // relido quando a entrada já está autorizada entre 20 e 5 minutos.
  if (phase.kind === "prelive") return null;
  const minute = Number(phase.minute);
  if (Number.isFinite(minute) && minute >= HOT_LIVE_MINUTE_FROM && minute <= HOT_LIVE_MINUTE_TO) {
    return { event, eventId, state, entryReady: false, priority: 1, minute };
  }
  return null;
}

function selectHotQueue(events, inplay, nowMs = Date.now(), maxEvents = HOT_QUEUE_MAX_EVENTS, cursor = 0) {
  const candidatesById = new Map();
  const addCandidate = (descriptor) => {
    if (!descriptor) return;
    const previous = candidatesById.get(descriptor.eventId);
    if (!previous || (descriptor.entryReady && !previous.entryReady) || descriptor.priority < previous.priority) {
      candidatesById.set(descriptor.eventId, descriptor);
    }
  };
  for (const event of Array.isArray(events) ? events : []) {
    const eventId = textId(event?.id);
    const descriptor = hotEventDescriptor(event, inplay?.get?.(eventId), nowMs);
    addCandidate(descriptor);
  }
  // Jogos no intervalo já começaram e, por isso, não pertencem ao catálogo
  // pré-live recortado. O feed ao vivo é a fonte de IDs; o book completo do
  // evento é buscado diretamente depois pela fila quente.
  if (inplay && typeof inplay.entries === "function") {
    for (const [eventIdValue, item] of inplay.entries()) {
      const eventId = textId(eventIdValue || item?.eventId || item?.["event-id"] || item?.id);
      if (!eventId) continue;
      const feedEvent = { ...(item || {}), id: eventId, live: true };
      addCandidate(hotEventDescriptor(feedEvent, item, nowMs));
    }
  }
  const candidates = [...candidatesById.values()];
  candidates.sort((left, right) => left.priority - right.priority ||
    Math.abs(Number(left.state?.leadMs || 0)) - Math.abs(Number(right.state?.leadMs || 0)) ||
    left.eventId.localeCompare(right.eventId));
  const limit = Math.max(1, Math.floor(Number(maxEvents) || HOT_QUEUE_MAX_EVENTS));
  if (candidates.length <= limit) return { selected: candidates, total: candidates.length, nextCursor: 0 };
  const ready = candidates.filter((candidate) => candidate.entryReady);
  const warm = candidates.filter((candidate) => !candidate.entryReady);
  const rotate = (items, count, startCursor) => {
    if (!items.length || count <= 0) return { items: [], nextCursor: 0 };
    const start = Math.max(0, Math.floor(Number(startCursor) || 0)) % items.length;
    const selected = Array.from(
      { length: Math.min(count, items.length) },
      (_, index) => items[(start + index) % items.length]
    );
    return { items: selected, nextCursor: (start + selected.length) % items.length };
  };
  if (ready.length >= limit) {
    const rotated = rotate(ready, limit, cursor);
    return { selected: rotated.items, total: candidates.length, nextCursor: rotated.nextCursor };
  }
  const rotatedWarm = rotate(warm, limit - ready.length, cursor);
  return {
    selected: [...ready, ...rotatedWarm.items],
    total: candidates.length,
    nextCursor: rotatedWarm.nextCursor
  };
}

async function mapConcurrent(items, concurrency, task) {
  const output = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      output[index] = await task(items[index], index);
    }
  });
  await Promise.all(workers);
  return output;
}

function hotScanDelay(hotCount, opportunityCount, config = {}) {
  if (Number(opportunityCount) > 0) return Number(config.hotScanMinIntervalMs || HOT_SCAN_MIN_INTERVAL_MS);
  if (Number(hotCount) > 0) return Number(config.hotScanMaxIntervalMs || HOT_SCAN_MAX_INTERVAL_MS);
  return Number(config.scanIntervalMs || 2_000);
}

async function scanAfterCurrent(config, trigger) {
  const deadline = Date.now() + 120_000;
  while (running && Date.now() < deadline) await delay(100);
  if (running) return { skipped: true, reason: "ciclo anterior não terminou" };
  return scan(config, trigger);
}

async function scan(config, trigger) {
  if (running) return { skipped: true, reason: "ciclo em andamento" };
  running = true;
  const startedAt = Date.now();
  let lastRejection = "";
  let observedBalance = -1;
  let cycleSucceeded = false;

  try {
    const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
    const pendingAtCycleStart = Object.keys(
      (await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches || {}
    ).length;
    const remoteLease = await remoteControl().acquireLease(config, {
      // Reutiliza somente lease ainda válida durante a leitura rápida. A
      // autorização imediatamente anterior ao POST força nova consulta ao ADM.
      force: false,
      pendingCount: pendingAtCycleStart,
      running: true,
      localEnabled: settings.enabled
    });
    if (!settings.enabled && (trigger === "keepalive" || trigger === "alarme")) {
      await setStatus({
        message: "Execução automática desligada",
        lastError: "",
        lastRejection: "",
        trigger,
        pending: Object.keys((await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches || {}).length
      });
      return { skipped: true, reason: "execução desligada" };
    }
    await setStatus({
      message: "Atualizando descoberta e fila de eventos quentes…",
      scanning: true,
      scanStartedAt: startedAt,
      trigger,
      lastError: ""
    });
    if (pendingAtCycleStart > 0) {
      scheduleCorrection(config, 0);
      await setStatus({
        message: "Proteção exclusiva: existe lote pendente neste aparelho",
        scanning: false,
        pending: pendingAtCycleStart,
        lastError: ""
      });
      return { skipped: true, reason: "lote local pendente" };
    }
    if (!remoteControl().allowsNewEntries(remoteLease)) {
      throw new Error(remoteLease.reason || "Novas entradas bloqueadas pelo controle remoto");
    }
    const session = await findSession();
    if (!session.token) {
      throw new Error(`${config.label} desconectada: entre na exchange no mesmo navegador`);
    }
    await ensureApiCookies(config, session.token);

    const discovery = await discoverySnapshot(config, session.token, trigger === "manual");
    const catalog = { events: discovery.events, pages: discovery.pages };
    const inplay = discovery.inplay;

    const hotQueue = selectHotQueue(
      catalog.events,
      inplay,
      Date.now(),
      Number(config.hotQueueMaxEvents || HOT_QUEUE_MAX_EVENTS),
      hotQueueCursor
    );
    hotQueueCursor = hotQueue.nextCursor;
    const [refreshedHot, scannedBalance] = await Promise.all([
      mapConcurrent(
        hotQueue.selected,
        HOT_BOOK_CONCURRENCY,
        async (hot) => {
          const fresh = await getFreshMarketQuote(
            config,
            session.token,
            hot.eventId,
            "match-odds",
            null,
            false,
            ENTRY_FRESH_PRICE_DEPTH
          ).catch(() => null);
          return fresh ? { hot, fresh } : null;
        }
      ),
      fetchBalance(config, session.token)
    ]);
    observedBalance = scannedBalance;

    const eligible = [];
    for (const refreshed of refreshedHot) {
      if (!refreshed?.fresh?.event) continue;
      const event = refreshed.fresh.event;
      const eventId = textId(event?.id);
      if (!eventId) continue;
      const entryState = evaluatePreliveState(event, inplay.get(eventId), Date.now());
      if (!entryState.ok || !settings.prelive) continue;
      const phase = { ...eventPhase(event, inplay.get(eventId)), kind: entryState.entryMode };
      phase.startAt = entryState.startAt;
      phase.leadMs = entryState.leadMs;
      phase.minute = entryState.minute ?? phase.minute;
      eligible.push({ event, phase, prefetchedQuote: refreshed.fresh.quote });
    }

    const opportunities = [];
    let markets = 0;
    const seenOpportunityKeys = new Set();

    for (const item of eligible) {
      const quote = item.prefetchedQuote || extractMarketQuote(item.event, "match-odds");
      if (!quote) continue;
      markets++;
      const opportunity = makeOpportunity(item.event, item.phase, "match-odds", quote, settings);
      if (opportunity && !seenOpportunityKeys.has(opportunity.key)) {
        opportunity.hotSnapshot = { event: item.event, quote };
        seenOpportunityKeys.add(opportunity.key);
        opportunities.push(opportunity);
      }
    }

    await chrome.storage.local.set({
      surebetOpportunities: opportunities.slice(0, 100).map(serializeOpportunity)
    });
    nextEntryScanDelayMs = hotScanDelay(hotQueue.total, opportunities.length, config);

    let local = await chrome.storage.local.get({ surebetBatches: {}, surebetBookGuards: {} });
    let batches = normalizeBatches(local.surebetBatches);
    let bookGuards = normalizeBookGuards(local.surebetBookGuards);
    let offers = [];
    let offersReliable = true;

    if (Object.keys(batches).length || (settings.enabled && opportunities.length)) {
      try {
        offers = await listAllOffers(config, session.token);
      } catch (error) {
        offersReliable = false;
        lastRejection = `Ofertas pendentes não puderam ser confirmadas: ${errorMessage(error)}`;
      }
    }

    // O scanner apenas descobre e envia novas oportunidades. A confirmação,
    // proteção e equalização dos lotes existentes pertencem ao motor paralelo.
    if (Object.keys(batches).length) scheduleCorrection(config, 0);
    const pendingStateKeys = new Set(Object.values(batches).map(batchStateKey));
    let balance = observedBalance;
    const cycleReferenceBalance = observedBalance;
    let committedThisCycle = 0;
    let placedCount = 0;

    Object.assign(settings, sanitizeSettings(await chrome.storage.sync.get(DEFAULTS)));

    if (settings.enabled && opportunities.length) {
      if (!(balance >= 0)) throw new Error("Saldo executável indisponível na BetEspecial");
      if (!offersReliable) throw new Error(lastRejection || "Não foi possível confirmar as ofertas abertas");
    }

    for (const candidate of opportunities) {
      Object.assign(settings, sanitizeSettings(await chrome.storage.sync.get(DEFAULTS)));
      if (!settings.enabled) break;
      if (pendingStateKeys.has(candidate.stateKey)) continue;

      const latestExternalBalance = await fetchBalance(config, session.token).catch(() => -1);
      if (latestExternalBalance >= 0) {
        observedBalance = latestExternalBalance;
        balance = executableBalanceForCycle(
          cycleReferenceBalance,
          latestExternalBalance,
          committedThisCycle
        );
      }

      const fresh = await getFreshMarketQuote(
          config,
          session.token,
          candidate.eventId,
          "match-odds"
        ).catch(() => null);
      const freshQuote = fresh?.quote;
      if (!freshQuote) {
        lastRejection = `${candidate.eventName}: mercado sem todas as cotações Back atuais`;
        continue;
      }
      if (!quoteMarketOpen(freshQuote)) {
        lastRejection = `${candidate.eventName}: Match Odds suspenso ou fechado`;
        continue;
      }
      const freshState = evaluatePreliveState(
        fresh.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      if (!freshState.ok) {
        lastRejection = `${candidate.eventName}: ${freshState.reason}`;
        continue;
      }

      const freshKey = opportunityKey(candidate.eventId, candidate.kind, freshQuote);
      const freshStateKey = opportunityStateKey(candidate.eventId, candidate.kind, freshQuote);
      if (pendingStateKeys.has(freshStateKey) || await hasPendingStateKey(freshStateKey)) continue;
      const guard = bookGuards[freshStateKey];
      const guardDecision = evaluateBookGuard(guard, freshQuote, Date.now());
      if (!guardDecision.allow) {
        lastRejection = `${candidate.eventName}: aguardando atualização real da liquidez após o último lote`;
        continue;
      }
      if (guard) {
        delete bookGuards[freshStateKey];
        await chrome.storage.local.set({ surebetBookGuards: bookGuards });
      }

      const entryQuote = entryTopLayerQuote(freshQuote);
      const preliminaryCalculation = calculateOrder(entryQuote, balance, candidate.phase.kind, settings);
      if (!preliminaryCalculation.ok) {
        lastRejection = `${candidate.eventName}: ${preliminaryCalculation.reason}`;
        continue;
      }

      // A primeira foto apenas identifica o candidato. A entrada só é montada
      // depois de uma segunda leitura estável da primeira camada.
      await delay(ENTRY_CONFIRMATION_DELAY_MS);
      const confirmed = await getFreshMarketQuote(
        config,
        session.token,
        candidate.eventId,
        "match-odds",
        null,
        false,
        ENTRY_FRESH_PRICE_DEPTH
      ).catch(() => null);
      const confirmedQuote = entryTopLayerQuote(confirmed?.quote);
      if (!confirmedQuote || !entryQuoteStable(entryQuote, confirmedQuote)) {
        lastRejection = `${candidate.eventName}: primeira camada oscilou antes da confirmação`;
        continue;
      }
      const calculation = calculateOrder(confirmedQuote, balance, candidate.phase.kind, settings);
      if (!calculation.ok) {
        lastRejection = `${candidate.eventName}: ${calculation.reason}`;
        continue;
      }
      const finalState = evaluatePreliveState(
        confirmed.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      if (!finalState.ok) {
        lastRejection = `${candidate.eventName}: ${finalState.reason}`;
        continue;
      }

      const marketId = confirmedQuote.marketId;
      const baseline = matchedBackTotals(
        offers,
        candidate.eventId,
        marketId,
        calculation.legs.map((leg) => leg.runnerId)
      );
      calculation.legs.forEach((leg, index) => {
        leg.matchedBaseline = baseline[index];
      });

      const batchId = `${freshKey}:${Date.now()}:${crypto.randomUUID?.() || Math.random()}`;
      calculation.legs.forEach((leg) => { leg.ownerCustomerRef = batchId; });
      const batch = {
        id: batchId,
        key: freshKey,
        stateKey: freshStateKey,
        product: config.product,
        venue: config.venue,
        eventId: candidate.eventId,
        eventName: candidate.eventName,
        marketId,
        kind: candidate.kind,
        line: candidate.line,
        phase: candidate.phase.kind,
        entryMode: finalState.entryMode || candidate.phase.kind,
        minute: candidate.phase.minute,
        eventStartAt: Number.isFinite(finalState.startAt) ? finalState.startAt : Number.NaN,
        legs: calculation.legs,
        totalStake: calculation.totalStake,
        netProfit: calculation.netProfit,
        roi: calculation.roi,
        bookFingerprint: quoteBookFingerprint(confirmedQuote),
        bookVersion: quoteBookVersion(confirmedQuote),
        submittedAt: Date.now(),
        requiresExactConfirmation: true,
        state: "sending"
      };

      batches[batchId] = batch;
      pendingStateKeys.add(freshStateKey);
      entryMutationBatchIds.add(batchId);
      await persistBatch(batch);

      const payload = {
        "odds-type": "DECIMAL",
        "exchange-type": "back-lay",
        "customer-ref": batchId,
        offers: calculation.legs.map((leg) => ({
          "runner-id": leg.runnerId,
          "event-id": candidate.eventId,
          "market-id": marketId,
          side: "back",
          odds: leg.odds,
          stake: leg.stake,
          "keep-in-play": candidate.phase.kind === "halftime"
        }))
      };

      // O armazenamento local acima protege contra outro ciclo concorrente.
      // Antes da mutação real, confirma novamente as condições de janela.
      const submitFresh = await getFreshMarketQuote(
        config,
        session.token,
        candidate.eventId,
        "match-odds",
        null,
        false,
        ENTRY_FRESH_PRICE_DEPTH
      ).catch(() => null);
      const submitQuote = entryTopLayerQuote(submitFresh?.quote);
      const submitState = evaluatePreliveState(
        submitFresh?.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      const submitSettings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
      const submitCalculation = submitQuote
        ? calculateOrder(submitQuote, balance, candidate.phase.kind, submitSettings)
        : { ok: false, reason: "book final indisponível" };
      const finalBookSafe = submitQuote &&
        entryQuoteStable(confirmedQuote, submitQuote) &&
        submitCalculation.ok &&
        entryPlanStillExecutable(calculation, submitQuote);
      if (!submitSettings.enabled || !submitSettings.prelive || !submitState.ok || !finalBookSafe) {
        delete batches[batchId];
        pendingStateKeys.delete(freshStateKey);
        entryMutationBatchIds.delete(batchId);
        await removePersistedBatch(batchId);
        const reason = !submitSettings.enabled
          ? "execução automática desligada antes do envio"
            : !submitSettings.prelive
            ? "filtro de entrada desligado antes do envio"
            : !submitState.ok
              ? submitState.reason
              : submitCalculation.reason || "primeira camada mudou antes do POST";
        lastRejection = `${candidate.eventName}: ${reason}`;
        continue;
      }

      try {
        await authorizeMutation(
          config,
          "open_batch",
          batch,
          submitSettings,
          `Entrada ${candidate.phase.kind} confirmada imediatamente antes do POST`
        );
      } catch (error) {
        delete batches[batchId];
        pendingStateKeys.delete(freshStateKey);
        entryMutationBatchIds.delete(batchId);
        await removePersistedBatch(batchId);
        lastRejection = `${candidate.eventName}: controle remoto recusou a entrada: ${errorMessage(error)}`;
        continue;
      }

      let placed;
      try {
        placed = await postOffersOnce(config, session.token, payload);
      } catch (error) {
        entryMutationBatchIds.delete(batchId);
        if (error?.definite !== false) {
          delete batches[batchId];
          pendingStateKeys.delete(freshStateKey);
          await removePersistedBatch(batchId);
        } else {
          batches[batchId].state = "confirmation-unknown";
          batches[batchId].lastError = errorMessage(error);
          await persistBatch(batches[batchId]);
          await upsertEntry(entryFromBatch(batches[batchId], "Envio sem confirmação"));
        }
        await auditBatch(
          config,
          batch,
          error?.definite === false ? "confirmation-unknown" : "failed",
          errorMessage(error),
          "open_batch"
        );
        lastRejection = `${candidate.eventName}: ${errorMessage(error)}`;
        continue;
      }
      entryMutationBatchIds.delete(batchId);

      const attachedOfferIds = attachCreatedOfferIds(batch.legs, placed.body);
      batch.legs.forEach((leg) => { leg.ownerCustomerRef = batchId; });
      batch.state = attachedOfferIds === batch.legs.length ? "accepted" : "confirmation-unknown";
      if (attachedOfferIds !== batch.legs.length) {
        batch.lastError = "A exchange aceitou o lote sem identificar todas as ofertas; bloqueio mantido até conferência manual";
      }
      batch.acceptedAt = Date.now();
      batches[batchId] = batch;
      await persistBatch(batch);
      await chrome.storage.local.set({
        lastOrder: `${candidate.eventName} · ${marketLabel(candidate.kind, candidate.line)} · R$ ${money(calculation.totalStake)}`
      });
      scheduleCorrection(config, 0);
      await upsertEntry(entryFromBatch(batch, `Aguardando ${batch.legs.length} backs`));
      await auditBatch(
        config,
        batch,
        attachedOfferIds === batch.legs.length ? "accepted" : "confirmation-unknown",
        attachedOfferIds === batch.legs.length
          ? "Lote aceito pela BetEspecial"
          : "Lote aceito sem identificação de todas as ofertas",
        "open_batch"
      );

      committedThisCycle = roundMoney(committedThisCycle + calculation.totalStake);
      balance = executableBalanceForCycle(
        cycleReferenceBalance,
        observedBalance,
        committedThisCycle
      );
      placedCount++;

      await notify(
        `${config.appName} · entrada enviada`,
        `${candidate.eventName} · ${marketLabel(candidate.kind, candidate.line)} · R$ ${money(calculation.totalStake)} · lucro líquido R$ ${money(calculation.netProfit)}`,
        "sent"
      );
    }

    if (placedCount > 0) await delay(400);
    const closingBalance = await fetchBalance(config, session.token).catch(() => -1);
    if (closingBalance >= 0) observedBalance = closingBalance;
    const durationMs = Date.now() - startedAt;
    const message = settings.enabled
      ? `${config.label} ativa · books quentes em ${nextEntryScanDelayMs} ms`
      : "Auto desligado · monitoramento sem notificações";
    await setStatus({
      message,
      lastError: "",
      lastRejection,
      lastScanAt: Date.now(),
      trigger,
      durationMs,
      events: catalog.events.length,
      pages: catalog.pages,
      hotEvents: hotQueue.total,
      hotEventsRead: hotQueue.selected.length,
      catalogAgeMs: discovery.catalogAgeMs,
      catalogRefreshed: discovery.catalogRefreshed,
      nextScanMs: nextEntryScanDelayMs,
      markets,
      opportunities: opportunities.length,
      placed: placedCount,
      pending: Object.keys((await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches || {}).length,
      balance: observedBalance,
      balanceVia: lastBalanceVia,
      balanceReadAt: observedBalance >= 0 ? Date.now() : 0,
      scanning: false
    });
    cycleSucceeded = true;
    return {
      events: catalog.events.length,
      hotEvents: hotQueue.total,
      hotEventsRead: hotQueue.selected.length,
      markets,
      opportunities: opportunities.length,
      placedCount,
      nextScanMs: nextEntryScanDelayMs
    };
  } catch (error) {
    const header = await readCurrentBetEspecialHeaderBalance();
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
    scheduleContinuous(config, cycleSucceeded ? nextEntryScanDelayMs : config.scanIntervalMs);
  }
}

function sanitizeSettings(raw) {
  const bankPct = Number(raw?.preliveBankPct);
  return {
    enabled: Boolean(raw.enabled),
    prelive: raw.prelive !== false,
    soundAlerts: raw.soundAlerts !== false,
    preliveBankPct: Number.isFinite(bankPct) ? Math.min(100, Math.max(1, Math.round(bankPct))) : 100,
    ...FIXED_OPERATIONAL_SETTINGS
  };
}

async function setStatus(next) {
  const current = await chrome.storage.local.get({ surebetStatus: {} });
  const status = { ...current.surebetStatus, ...next };
  await chrome.storage.local.set({ surebetStatus: status });
  for (const tab of await betespecialTabs()) {
    try { await chrome.tabs.sendMessage(tab.id, { type: "SBEL_STATUS", status }); } catch { /* painel pode estar ausente */ }
  }
}

async function publishFreshHeaderBalance(config, force = false) {
  const now = Date.now();
  if (!force && now - lastBalancePublishAt < HEADER_BALANCE_MIN_INTERVAL_MS) return balanceRefreshPromise;
  if (balanceRefreshPromise) return balanceRefreshPromise;
  lastBalancePublishAt = now;
  balanceRefreshPromise = (async () => {
    const header = await readCurrentBetEspecialHeaderBalance();
    if (!header?.ok) return null;
    const readAt = Date.now();
    lastBalanceVia = header.via;
    await chrome.storage.local.set({
      betespecialBalance: header.balance,
      betespecialBalanceAt: readAt,
      betespecialBalanceVia: header.via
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

function batchStateKey(batch) {
  if (batch?.stateKey) return String(batch.stateKey);
  const rawLine = batch?.line;
  const line = rawLine !== null && rawLine !== undefined && rawLine !== "" && Number.isFinite(Number(rawLine))
    ? Number(rawLine).toFixed(2)
    : "";
  return `${textId(batch?.eventId)}:${textId(batch?.marketId)}:${String(batch?.kind || "match-odds")}:${line}`;
}

function normalizeBookGuards(raw) {
  const now = Date.now();
  const result = {};
  for (const [key, guard] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    const matchedAt = Number(guard?.matchedAt || 0);
    const startAt = Number(guard?.eventStartAt || 0);
    if (!key || !matchedAt) continue;
    // Não libera por relógio: um endpoint cacheado pode continuar exibindo a
    // mesma liquidez por minutos. A guarda só deixa de ser necessária quando
    // o próprio evento chega ao início; no fluxo ao vivo, exige mudança real.
    if (startAt > 0 && now >= startAt) continue;
    result[key] = guard;
  }
  return result;
}

function isGuestToken(value) {
  return !value || value === GUEST_TOKEN || value.length < 12;
}

async function findSession() {
  const domains = [
    "betespecial.bet.br",
    ".betespecial.bet.br",
    "mexchange.betespecial.bet.br",
    "mexchange-api.betespecial.bet.br"
  ];
  const cookies = [];
  for (const domain of domains) {
    try {
      cookies.push(...await chrome.cookies.getAll({ domain }));
    } catch {
      // Tenta os demais domínios.
    }
  }

  const looksLikeSession = (cookie) => {
    if (isGuestToken(cookie?.value)) return false;
    if (cookie.name === "session-token") return true;
    if (/^session[-_]?token$/i.test(cookie.name)) return true;
    if (/session/i.test(cookie.name) && cookie.value.length > 12) return true;
    return /^\d{3,}_[a-f0-9]{8,}$/i.test(cookie.value);
  };
  const hit = cookies.find(looksLikeSession);
  if (hit) {
    await chrome.storage.local.set({ betespecialSessionToken: hit.value, betespecialSessionAt: Date.now() });
    return { token: hit.value, via: `cookie:${hit.name}` };
  }

  const tabSession = await findSessionInTab();
  if (tabSession.token) {
    await chrome.storage.local.set({ betespecialSessionToken: tabSession.token, betespecialSessionAt: Date.now() });
    return tabSession;
  }

  const saved = await chrome.storage.local.get({ betespecialSessionToken: "", betespecialSessionAt: 0 });
  if (!isGuestToken(saved.betespecialSessionToken) && Date.now() - saved.betespecialSessionAt < 12 * 60 * 60 * 1_000) {
    return { token: saved.betespecialSessionToken, via: "cache local" };
  }
  return { token: "", via: "" };
}

async function findSessionInTab() {
  const tabs = await betespecialTabs();
  for (const tab of tabs) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => {
          let token = "";
          try {
            const match = String(document.cookie || "").match(/(?:^|;\s*)session-token=([^;]+)/i);
            if (match) token = decodeURIComponent(match[1]);
          } catch {
            // Cookie HttpOnly pode não aparecer aqui.
          }
          try {
            for (let i = 0; !token && i < localStorage.length; i++) {
              const key = localStorage.key(i) || "";
              if (!/session/i.test(key)) continue;
              const value = String(localStorage.getItem(key) || "").replace(/^"|"$/g, "");
              if (value.length > 12 && value.length < 300) token = value;
            }
          } catch {
            // Alguns frames bloqueiam localStorage.
          }
          return { token, href: location.href };
        }
      });
      const hit = results.map((result) => result.result).find((value) => !isGuestToken(value?.token));
      if (hit) return { token: hit.token, via: hit.href };
    } catch {
      // Tenta a próxima aba.
    }
  }
  return { token: "", via: "" };
}

async function ensureApiCookies(config, token) {
  for (const url of [`${config.api}/`, `${config.web}/`, `${config.site}/`]) {
    try {
      await chrome.cookies.set({ url, name: "session-token", value: token, path: "/", secure: true });
    } catch {
      // O request também envia Authorization.
    }
  }
}

async function betespecialTabs() {
  try {
    const tabs = await chrome.tabs.query({
      url: [
        "https://betespecial.bet.br/*",
        "https://www.betespecial.bet.br/*",
        "https://mexchange.betespecial.bet.br/*"
      ]
    });
    return tabs.filter((tab) => Number.isInteger(tab.id));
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

async function directRequest(url, _token, options = {}) {
  const method = options.method || "GET";
  const headers = {
    Accept: "application/json",
    "Cache-Control": "no-cache",
    Origin: "https://mexchange.betespecial.bet.br",
    Referer: "https://mexchange.betespecial.bet.br/",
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
    if (!response.ok) throw new ApiError(apiError(body, response.status), response.status, true);
    return { status: response.status, body };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    const reason = error?.name === "AbortError" ? "tempo limite de rede" : errorMessage(error);
    throw new ApiError(`Falha de rede: ${reason}`, 0, false);
  } finally {
    clearTimeout(timeout);
  }
}

async function pageRequest(url, options = {}) {
  const method = options.method || "GET";
  const isMutation = !/^(GET|HEAD)$/i.test(method);
  const required = options.requiredContext || null;
  const tabs = await betespecialTabs();
  let lastError = null;
  for (const tab of tabs.filter((item) => !required || item.id === required.tabId)) {
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      const frames = probe
        .filter((entry) => /(?:mexchange|betespecial)\.bet\.br/i.test(entry.result?.href || ""))
        .filter((entry) => !required || entry.frameId === required.frameId)
        .sort((a, b) => frameScore(a.result?.href) - frameScore(b.result?.href));
      for (const frame of frames) {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [frame.frameId] },
          world: "MAIN",
          func: async (requestUrl, requestMethod, rawBody, timeoutMs) => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), timeoutMs);
            try {
              const response = await fetch(requestUrl, {
                method: requestMethod,
                credentials: "include",
                cache: "no-store",
                headers: {
                  Accept: "application/json",
                  ...(rawBody ? { "Content-Type": "application/json" } : {})
                },
                body: rawBody || undefined,
                signal: controller.signal
              });
              const text = await response.text();
              let body = null;
              try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text.slice(0, 500) }; }
              return { reached: true, ok: response.ok, status: response.status, body };
            } catch (error) {
              return { reached: false, error: String(error?.message || error) };
            } finally {
              clearTimeout(timeout);
            }
          },
          args: [url, method, options.body || "", REQUEST_TIMEOUT_MS]
        });
        const result = results[0]?.result;
        if (!result?.reached) {
          lastError = new ApiError(
            `Não foi possível confirmar o envio: ${result?.error || "falha no frame BetEspecial"}`,
            0,
            isMutation ? false : true
          );
          if (isMutation) throw lastError;
          continue;
        }
        if (!result.ok) {
          lastError = new ApiError(apiError(result.body, result.status), result.status, true);
          if (isMutation) throw lastError;
          continue;
        }
        return {
          status: result.status,
          body: result.body,
          transport: { tabId: tab.id, frameId: frame.frameId }
        };
      }
    } catch (error) {
      if (error instanceof ApiError) {
        lastError = error;
        if (isMutation) throw error;
        continue;
      }
      // Nunca tenta um segundo frame/aba após iniciar uma mutação. Uma resposta
      // perdida não autoriza repetir POST, PUT ou DELETE.
      if (isMutation) {
        throw new ApiError(`Envio sem confirmação: ${errorMessage(error)}`, 0, false);
      }
    }
  }
  throw lastError || new ApiError("Nenhuma aba BetEspecial autenticada disponível", 0, true);
}

function frameScore(href) {
  const value = String(href || "");
  return (/mexchange\./i.test(value) ? 0 : 4) + (/\/exchange|\/b\//i.test(value) ? 0 : 1);
}

async function getJson(config, token, pathOrUrl) {
  const url = /^https?:/i.test(pathOrUrl) ? pathOrUrl : `${config.api}${pathOrUrl}`;
  let lastError = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return (await directRequest(url, token)).body;
    } catch (error) {
      lastError = error;
      try {
        return (await pageRequest(url)).body;
      } catch (pageError) {
        lastError = pageError.status ? pageError : error;
      }
      if (attempt === 0) await delay(250);
    }
  }
  throw lastError || new Error("Falha ao consultar a BetEspecial");
}

async function postOffersOnce(config, token, payload) {
  const url = `${config.api}/offers`;
  const tabs = await betespecialTabs();
  if (tabs.length) {
    const proof = await pageRequest(`${url}?offset=0&per-page=1`);
    return pageRequest(url, {
      method: "POST",
      body: JSON.stringify(payload),
      requiredContext: proof.transport
    });
  }
  return directRequest(url, token, { method: "POST", body: JSON.stringify(payload) });
}

async function updateOfferOnce(config, token, payload) {
  const url = `${config.api}/offers`;
  const tabs = await betespecialTabs();
  if (tabs.length) {
    const proof = await pageRequest(`${url}?offset=0&per-page=1`);
    return pageRequest(url, {
      method: "PUT",
      body: JSON.stringify(payload),
      requiredContext: proof.transport
    });
  }
  return directRequest(url, token, { method: "PUT", body: JSON.stringify(payload) });
}

function analyzeCatalogPage(page, nowMs, previousStartAt = Number.NaN, orderingValid = true) {
  const relevant = [];
  let lastStartAt = Number(previousStartAt);
  let validOrder = Boolean(orderingValid);
  let passedUpperBound = false;

  for (const event of Array.isArray(page) ? page : []) {
    const startAt = eventStartAt(event);
    if (!Number.isFinite(startAt)) {
      validOrder = false;
      continue;
    }
    if (Number.isFinite(lastStartAt) && startAt < lastStartAt) validOrder = false;
    lastStartAt = startAt;
    const leadMs = startAt - Number(nowMs);
    if (leadMs > PRELIVE_CLOSE_LEAD_MS && leadMs <= HOT_PRELIVE_LOOKAHEAD_MS) {
      relevant.push(event);
    }
    if (leadMs > HOT_PRELIVE_LOOKAHEAD_MS) passedUpperBound = true;
  }

  return {
    relevant,
    lastStartAt,
    orderingValid: validOrder,
    // Só é seguro encerrar cedo depois de validar toda a página e a transição
    // da página anterior. Campo ausente ou regressão desabilita o atalho.
    canStop: validOrder && passedUpperBound
  };
}

async function listAllEvents(config, token, nowMs = Date.now()) {
  // Descoberta pré-live recortada: a API já ordena por início. Mantém somente
  // 25:00–05:01 e encerra a paginação após ultrapassar o limite, desde que a
  // ordenação observada seja válida. O intervalo vem separadamente do in-play.
  const pageSize = 100;
  const events = [];
  const seenEvents = new Set();
  const seenPages = new Set();
  let offset = 0;
  let pages = 0;
  let catalogEventsSeen = 0;
  let previousStartAt = Number.NaN;
  let orderingValid = true;
  let stoppedAtUpperBound = false;

  while (true) {
    const params = new URLSearchParams({
      offset: String(offset),
      "per-page": String(pageSize),
      "sport-ids": "15",
      "sort-by": "start",
      "sort-direction": "asc",
      "en-market-names": "Match Odds",
      "market-types": "one_x_two",
      "odds-type": "DECIMAL"
    });
    const body = await getJson(config, token, `/events?${params}`);
    const page = eventItems(body);
    if (!page.length) break;
    const fingerprint = page.map((event) => textId(event?.id) || "?").join("|");
    if (!fingerprint || seenPages.has(fingerprint)) break;
    seenPages.add(fingerprint);
    pages++;
    catalogEventsSeen += page.length;
    const analyzed = analyzeCatalogPage(page, nowMs, previousStartAt, orderingValid);
    previousStartAt = analyzed.lastStartAt;
    orderingValid = analyzed.orderingValid;
    for (const event of analyzed.relevant) {
      const id = textId(event?.id);
      if (!id || seenEvents.has(id)) continue;
      seenEvents.add(id);
      events.push(event);
    }
    if (analyzed.canStop) {
      stoppedAtUpperBound = true;
      break;
    }
    if (!pageHasMore(body, offset, page.length)) break;
    const nextOffset = offset + page.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  return { events, pages, catalogEventsSeen, orderingValid, stoppedAtUpperBound };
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

async function fetchInplayInfo(config, token) {
  const map = new Map();
  try {
    const body = await getJson(config, token, `${config.site}/client/api/jumper/feedSports/inplay-info`);
    const items = Array.isArray(body) ? body : eventItems(body);
    for (const item of items) {
      const id = textId(item?.eventId || item?.["event-id"] || item?.id);
      if (id) map.set(id, item);
    }
  } catch {
    // O catálogo principal funciona sem o enriquecimento live.
  }
  return map;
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
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)) return Number.NaN;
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

function evaluatePreliveState(event, inplay, nowMs = Date.now()) {
  const phase = eventPhase(event, inplay);
  const status = normalize(phase.status);
  const halftime = /(?:^|\s)(?:ht|half\s*time|halftime|intervalo|interval|break)(?:\s|$)/.test(status);
  const suspended = /suspend|paus/.test(status) && !halftime;
  const ended = /\b(?:finish(?:ed)?|ended|encerrado|settled|closed|final)\b/.test(status);
  if (suspended) {
    return { ok: false, live: phase.kind === "live", suspended: true, ended: false, reason: "mercado/evento suspenso; proteção aguardando reabertura", startAt: eventStartAt(event), leadMs: Number.NaN, minute: Number(phase.minute), entryMode: null };
  }
  if (ended) {
    return { ok: false, live: phase.kind === "live", suspended: false, ended: true, reason: "evento encerrado", startAt: eventStartAt(event), leadMs: Number.NaN, minute: Number(phase.minute), entryMode: null };
  }
  const startAt = eventStartAt(event);
  const leadMs = Number.isFinite(startAt) ? startAt - Number(nowMs) : Number.NaN;
  const minute = Number(phase.minute);

  if (phase.kind === "prelive") {
    if (!Number.isFinite(leadMs)) {
      return { ok: false, live: false, suspended: false, ended: false, reason: "horário do evento indisponível", startAt, leadMs, minute, entryMode: null };
    }
    const ok = leadMs <= PRELIVE_OPEN_LEAD_MS && leadMs > PRELIVE_CLOSE_LEAD_MS;
    return {
      ok,
      live: false,
      suspended: false,
      ended: false,
      reason: ok ? "" : "pré-live permitido somente entre 20:00 e 05:01 antes do início",
      startAt,
      leadMs,
      minute,
      entryMode: ok ? "prelive" : null
    };
  }

  if (halftime) {
    return { ok: true, live: true, suspended: false, ended: false, reason: "", startAt, leadMs, minute, entryMode: "halftime" };
  }
  return { ok: false, live: true, suspended: false, ended: false, reason: "entrada live permitida somente durante a pausa do intervalo", startAt, leadMs, minute, entryMode: null };
}

function evaluatePreliveEligibility(event, inplay, nowMs = Date.now()) {
  return evaluatePreliveState(event, inplay, nowMs);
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

async function getFreshMarketQuote(config, token, eventId, kind, seedEvent = null, allowPartial = false, priceDepth = ENTRY_FRESH_PRICE_DEPTH) {
  if (!eventId) return null;
  let quote = seedEvent ? extractMarketQuote(seedEvent, kind, allowPartial) : null;
  if (quote) return { event: seedEvent, quote };

  const event = eventRoot(await getJson(
    config,
    token,
    `/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=${Math.max(1, Number(priceDepth || ENTRY_FRESH_PRICE_DEPTH))}`
  ));
  quote = extractMarketQuote(event, kind, allowPartial);
  return quote ? { event, quote } : null;
}

function eventRoot(body) {
  return body?.event || body?.data?.event || body?.data || body || {};
}

function marketKind(market) {
  const name = normalize(market?.["name-original"] || market?.name);
  if (name === "match odds" || name === "resultado da partida") return "match-odds";
  return "";
}

function extractMarketQuote(event, kind, allowPartial = false) {
  const market = (Array.isArray(event?.markets) ? event.markets : []).find((candidate) => marketKind(candidate) === kind);
  if (!market || !Array.isArray(market.runners) || market.runners.length !== 3) return null;
  const result = {
    marketId: textId(market.id),
    marketStatus: String(market?.status || market?.state || ""),
    marketLive: Boolean(market?.live || market?.["in-running-flag"] || market?.inRunning)
  };
  let teamIndex = 0;

  for (const runner of market.runners) {
    const name = String(runner?.name || "");
    const key = /(draw|empate)/i.test(name) ? "draw" : (teamIndex++ === 0 ? "home" : "away");
    const grouped = new Map();
    for (const price of Array.isArray(runner?.prices) ? runner.prices : []) {
      if (normalize(price?.side) !== "back") continue;
      const odds = Number(price?.odds ?? price?.price ?? 0);
      const liquidity = Number(
        price?.["available-amount"] ?? price?.availableAmount ?? price?.available_amount ?? price?.size ?? 0
      );
      if (!(odds > 1.01) || !(liquidity > 0)) continue;
      const levelKey = odds.toFixed(4);
      const current = grouped.get(levelKey) || { odds, liquidity: 0 };
      current.liquidity = roundMoney(current.liquidity + liquidity);
      grouped.set(levelKey, current);
    }
    const levels = [...grouped.values()].sort((left, right) => right.odds - left.odds);
    const best = levels[0];
    if (!result.marketId || !textId(runner?.id)) return null;
    if (!best && !allowPartial) return null;
    result[key] = {
      result: key,
      name,
      runnerId: textId(runner.id),
      marketId: result.marketId,
      odds: best?.odds ?? Number.NaN,
      liquidity: best?.liquidity ?? 0,
      availableLiquidity: roundMoney(levels.reduce((sum, level) => sum + level.liquidity, 0)),
      levels,
      bookVersion: String(runner?.["last-price-update-time"] || runner?.lastPriceUpdateTime || "")
    };
  }
  return result.home && result.draw && result.away ? result : null;
}

function quoteLegs(quote) {
  return [quote?.home, quote?.draw, quote?.away].filter(Boolean);
}

function entryTopLayerQuote(quote) {
  if (!quote) return null;
  const result = { ...quote };
  for (const key of ["home", "draw", "away"]) {
    const leg = quote[key];
    const top = normalizedBackLevels(leg)[0];
    if (!leg || !top || !(top.odds > 1.01) || !(top.liquidity >= MIN_STAKE)) return null;
    result[key] = {
      ...leg,
      odds: top.odds,
      liquidity: top.liquidity,
      availableLiquidity: top.liquidity,
      levels: [{ odds: top.odds, liquidity: top.liquidity }]
    };
  }
  return result;
}

function entryQuoteStable(previous, current) {
  if (!previous || !current || textId(previous.marketId) !== textId(current.marketId)) return false;
  const before = quoteLegs(previous);
  const after = quoteLegs(current);
  if (before.length !== 3 || after.length !== 3) return false;
  return before.every((leg, index) => {
    const next = after[index];
    const sameRunner = textId(leg.runnerId) === textId(next?.runnerId);
    const sameOdds = Math.abs(Number(leg.odds) - Number(next?.odds)) < 0.0001;
    const retained = Number(next?.liquidity || 0) + 0.009 >=
      Number(leg?.liquidity || 0) * ENTRY_MIN_TOP_LIQUIDITY_RETENTION;
    return sameRunner && sameOdds && retained;
  });
}

function entryPlanStillExecutable(calculation, quote) {
  if (!calculation?.ok || !quote) return false;
  const byRunner = new Map(quoteLegs(quote).map((leg) => [textId(leg.runnerId), leg]));
  return calculation.legs.every((leg) => {
    const current = byRunner.get(textId(leg.runnerId));
    return current && Math.abs(Number(current.odds) - Number(leg.odds)) < 0.0001 &&
      Number(current.liquidity || 0) + 0.009 >= Number(leg.stake || 0);
  });
}

function quoteMarketOpen(quote) {
  const status = normalize(quote?.marketStatus);
  if (/suspend|paus|closed|close|ended|finish|settled|void|cancel/.test(status)) return false;
  return true;
}

function makeOpportunity(event, phase, kind, quote, settings) {
  const eventId = textId(event?.id);
  const legs = quoteLegs(quote);
  const odds = legs.map((leg) => Number(leg?.odds));
  const liquidity = legs.map((leg) => Number(leg?.availableLiquidity ?? leg?.liquidity));
  if (legs.length !== 3 || !quoteMarketOpen(quote)) return null;
  if (!eventId || odds.some((odd) => !(odd > 1.01)) || liquidity.some((amount) => !(amount >= MIN_STAKE))) {
    return null;
  }
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  if (!(divisor < 1)) return null;
  const netRoi = (1 / divisor - 1) * (1 - settings.commission / 100) * 100;
  if (netRoi + 1e-9 < settings.minRoi) return null;
  return {
    key: opportunityKey(eventId, kind, quote),
    stateKey: opportunityStateKey(eventId, kind, quote),
    eventId,
    eventName: String(event?.name || "Partida"),
    kind,
    line: Number.isFinite(Number(quote.line)) ? Number(quote.line) : null,
    phase,
    quote,
    theoreticalRoi: Math.floor(netRoi * 100) / 100
  };
}

function serializeOpportunity(opportunity) {
  const legs = quoteLegs(opportunity.quote);
  return {
    key: opportunity.key,
    eventId: opportunity.eventId,
    eventName: opportunity.eventName,
    marketId: opportunity.quote.marketId,
    kind: opportunity.kind,
    line: opportunity.line,
    phase: opportunity.phase.kind,
    minute: opportunity.phase.minute,
    roi: opportunity.theoreticalRoi,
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
    eventId: batch.eventId,
    eventName: batch.eventName,
    marketId: batch.marketId,
    kind: batch.kind,
    line: batch.line !== null && batch.line !== undefined && Number.isFinite(Number(batch.line))
      ? Number(batch.line)
      : null,
    phase: batch.phase,
    minute: batch.minute,
    status,
    matchedCount: Number(batch.matchedCount || 0),
    totalStake: Number(batch.totalStake || 0),
    netProfit: Number(batch.netProfit || 0),
    roi: Number(batch.roi || 0),
    submittedAt: Number(batch.submittedAt || Date.now()),
    acceptedAt: Number(batch.acceptedAt || 0),
    checkedAt: Number(batch.checkedAt || 0),
    matchedAt: Number(batch.matchedAt || 0),
    lastError: batch.lastError || "",
    legs: (batch.legs || []).map((leg) => ({
      result: leg.result,
      name: leg.name,
      runnerId: leg.runnerId,
      odds: Number(leg.odds || 0),
      stake: Number(leg.stake || 0),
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

async function upsertEntry(entry) {
  const local = await chrome.storage.local.get({ surebetEntries: [] });
  const entries = Array.isArray(local.surebetEntries) ? local.surebetEntries : [];
  const index = entries.findIndex((current) => current?.id === entry.id);
  if (index >= 0) entries[index] = { ...entries[index], ...entry };
  else entries.unshift(entry);
  entries.sort((a, b) => Number(b.submittedAt || 0) - Number(a.submittedAt || 0));
  await chrome.storage.local.set({ surebetEntries: entries.slice(0, 150) });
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
    return `${textId(leg?.runnerId)}:${levels.map((level) => (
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

function evaluateBookGuard(guard, quote, nowMs = Date.now()) {
  if (!guard) return { allow: true, reason: "sem guarda" };
  const currentVersion = quoteBookVersion(quote);
  const previousVersion = Number(guard.bookVersion || 0);
  if (currentVersion > previousVersion) return { allow: true, reason: "book atualizado" };
  const fingerprint = quoteBookFingerprint(quote);
  if (fingerprint && fingerprint !== guard.bookFingerprint) {
    return { allow: true, reason: "liquidez alterada" };
  }
  return { allow: false, reason: "snapshot ainda não mudou" };
}

function normalizedBackLevels(leg) {
  const source = Array.isArray(leg?.levels) && leg.levels.length
    ? leg.levels
    : [{ odds: leg?.odds, liquidity: leg?.liquidity }];
  const grouped = new Map();
  for (const raw of source) {
    const odds = Number(raw?.odds || 0);
    const liquidity = Number(raw?.liquidity || 0);
    if (!(odds > 1.01) || !(liquidity > 0)) continue;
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

function fixedOrderEconomics(legs, commission) {
  const totalStake = roundMoney(legs.reduce((sum, leg) => sum + Number(leg?.stake || 0), 0));
  if (!(totalStake > 0) || legs.length !== 3) return null;
  let grossProfit = Infinity;
  for (const leg of legs) {
    const payout = Number(leg?.stake || 0) * Number(leg?.odds || 0);
    grossProfit = Math.min(grossProfit, payout - totalStake);
  }
  grossProfit = Math.floor(grossProfit * 100) / 100;
  const netProfit = grossProfit > 0
    ? Math.floor(grossProfit * (1 - Number(commission || 0) / 100) * 100) / 100
    : grossProfit;
  const roi = Math.floor((netProfit / totalStake) * 10_000) / 100;
  return { totalStake, grossProfit, netProfit, roi };
}

function pendingRepriceMode(batch, liveState) {
  const matchedCount = Math.max(
    Number(batch?.matchedCount || 0),
    Array.isArray(batch?.legs) ? batch.legs.filter((leg) => leg?.matched).length : 0
  );
  const hasPartialExposure = Array.isArray(batch?.legs) &&
    batch.legs.some((leg) => Number(leg?.matchedStake || 0) >= 0.009);
  const hasExposure = matchedCount > 0 || hasPartialExposure;
  if (liveState?.suspended || liveState?.ended) return "blocked";
  if (batch?.phase === "halftime") {
    if (hasExposure) return "force";
    return liveState?.entryMode === "halftime" && liveState?.ok ? "safe" : "blocked";
  }
  if (batch?.phase === "prelive") {
    if (hasExposure && Number(liveState?.leadMs) <= PRELIVE_FORCE_LEAD_MS) return "force";
    if (Number(liveState?.leadMs) > PRELIVE_FORCE_LEAD_MS) return "safe";
    return "blocked";
  }
  return hasExposure ? "force" : "blocked";
}

function repriceEconomicsAllowed(economics, settings, mode, matchedOnly = null) {
  if (!economics) return false;
  if (mode === "force") {
    return Boolean(matchedOnly) && economics.netProfit > matchedOnly.netProfit + 0.009;
  }
  const roi = Number.isFinite(Number(economics.roiRaw)) ? Number(economics.roiRaw) : Number(economics.roi);
  return economics.netProfit > 0 && roi + 1e-9 >= Number(settings?.minRoi || 0);
}

function usableL1(liquidity) {
  const visible = Number(liquidity);
  if (!(visible > 0)) return 0;
  return Math.floor(visible * L1_USABLE_RATIO * 100) / 100;
}

function calculateOrder(quote, balance, phase, settings) {
  const legs = quoteLegs(quote);
  if (legs.length !== 3) {
    return { ok: false, reason: "Match Odds precisa ter três seleções complementares" };
  }
  if (legs.some((leg) => !leg?.runnerId)) {
    return { ok: false, reason: "as três seleções Back atuais são obrigatórias" };
  }
  const ladders = legs.map(normalizedBackLevels);
  if (ladders.some((levels) => !levels.length || usableL1(levels[0].liquidity) < MIN_STAKE)) {
    return { ok: false, reason: "primeira camada sem folga de liquidez para as três pernas" };
  }

  const requestedBudget = Math.floor(Number(balance) * Number(settings.preliveBankPct)) / 100;
  if (!(requestedBudget >= legs.length * MIN_STAKE)) {
    return { ok: false, reason: `banca calculada abaixo de R$ ${money(legs.length * MIN_STAKE)}` };
  }

  const fallbackKeys = ["home", "draw", "away"];
  const selected = ladders.map((levels) => levels[0]);
  const odds = selected.map((level) => level.odds);
  const usable = selected.map((level) => usableL1(level.liquidity));
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  if (!(divisor < 1)) return { ok: false, reason: "a primeira camada já não forma surebet" };
  if (usable.some((amount) => amount < MIN_STAKE)) {
    return { ok: false, reason: "primeira camada sem folga de liquidez para as três pernas" };
  }
  let budget = requestedBudget;
  for (let index = 0; index < selected.length; index++) {
    budget = Math.min(budget, usable[index] * odds[index] * divisor);
  }
  budget = Math.floor(budget * 100) / 100;
  if (!(budget >= legs.length * MIN_STAKE)) {
    return { ok: false, reason: "primeira camada sem liquidez para as três stakes mínimas" };
  }
  const calculated = [];
  for (let index = 0; index < legs.length; index++) {
    const stake = Math.min(
      Math.floor((budget / (odds[index] * divisor)) * 100) / 100,
      Math.floor(usable[index] * 100) / 100
    );
    if (stake < MIN_STAKE) break;
    calculated.push({
      result: legs[index].result || fallbackKeys[index],
      name: legs[index].name || fallbackKeys[index],
      runnerId: legs[index].runnerId,
      odds: odds[index],
      bestOdds: odds[index],
      stake,
      liquidity: selected[index].liquidity,
      usableLiquidity: usable[index],
      topLiquidity: selected[index].liquidity,
      depthLevels: 1
    });
  }
  const economics = calculated.length === 3
    ? fixedOrderEconomics(calculated, settings.commission)
    : null;
  if (!economics || !(economics.netProfit > 0) || economics.roi + 1e-9 < settings.minRoi) {
    return { ok: false, reason: `primeira camada abaixo do ROI líquido mínimo de ${settings.minRoi.toFixed(2)}%` };
  }
  const best = { calculated, economics, divisor };

  const liquidityScale = Math.min(1, best.economics.totalStake / requestedBudget);
  return {
    ok: true,
    legs: best.calculated,
    totalStake: best.economics.totalStake,
    requestedBudget: roundMoney(requestedBudget),
    netProfit: best.economics.netProfit,
    grossProfit: best.economics.grossProfit,
    roi: best.economics.roi,
    adjustedForLiquidity: liquidityScale < 0.999999,
    liquidityScale: Math.floor(liquidityScale * 10_000) / 10_000
  };
}

function parseBrlToken(token) {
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

function parseBetEspecialBalanceText(raw) {
  const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!/R\$/i.test(text)) return null;
  const patterns = [
    /R\$\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)/i,
    /R\$\s*(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)/i,
    /(?:^|[^A-Za-z0-9])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)\s*R\$/i,
    /(?:^|[^A-Za-z0-9])(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)\s*R\$/i
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match) continue;
    const amount = parseBrlToken(match[1]);
    if (amount !== null) return amount;
  }
  return null;
}

async function readBetEspecialHeaderBalance(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const parseBrl = (raw) => {
          const text = String(raw || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
          if (!/R\$/i.test(text)) return null;
          const patterns = [
            /R\$\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)/i,
            /R\$\s*(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)/i,
            /(?:^|[^A-Za-z0-9])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)\s*R\$/i,
            /(?:^|[^A-Za-z0-9])(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)\s*R\$/i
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
        const moneyPattern = /(?:R\$\s*[\d.,]+|[\d.,]+\s*R\$)/i;
        const candidates = [];
        const parseFromRoot = (root) => {
          if (!root) return;
          for (const element of root.querySelectorAll("*")) {
            if (element.closest?.("#surebet-betespecial-mixed-root-host")) continue;
            const ownText = Array.from(element.childNodes || [])
              .filter((node) => node.nodeType === 3)
              .map((node) => String(node.textContent || ""))
              .join(" ");
            const texts = [ownText, String(element.textContent || "")]
              .map((value) => value.replace(/\s+/g, " ").trim())
              .filter((value, index, all) => value && all.indexOf(value) === index);
            let balance = null;
            let text = "";
            for (const candidateText of texts) {
              if (candidateText.length > 48 || !moneyPattern.test(candidateText)) continue;
              const parsed = parseBrl(candidateText);
              if (!Number.isFinite(parsed)) continue;
              balance = parsed;
              text = candidateText;
              break;
            }
            if (!Number.isFinite(balance) || balance < 0 || balance > 5_000_000) continue;
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            if (
              rect.width <= 0 || rect.height <= 0 || rect.top < 0 || rect.top > 130 ||
              style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0
            ) continue;
            const labeled = /saldo|balance|wallet|header/i.test(
              `${element.className || ""} ${element.id || ""} ${element.parentElement?.className || ""}`
            );
            const pure = /^(?:saldo(?:\s+dispon[ií]vel)?\s+)?(?:R\$\s*)?[\d.,]+(?:\s*R\$)?$/i.test(text);
            candidates.push({
              balance: Math.round(balance * 100) / 100,
              text,
              top: rect.top,
              right: rect.right,
              labeled,
              pure
            });
          }
        };
        document.querySelectorAll(
          "header, nav, [class*='header' i], [class*='Header'], [class*='balance' i], [class*='wallet' i], [class*='saldo' i], [class*='toolbar' i], [class*='topbar' i], [class*='TopBar']"
        ).forEach(parseFromRoot);
        if (!candidates.length) {
          const seen = new Set();
          for (let x = 12; x < innerWidth; x += 56) {
            for (const node of document.elementsFromPoint(x, 22)) {
              if (seen.has(node) || node.id === "surebet-betespecial-mixed-root-host") continue;
              seen.add(node);
              parseFromRoot(node);
            }
          }
        }
        candidates.sort((a, b) => {
          if (a.pure !== b.pure) return a.pure ? -1 : 1;
          if (a.labeled !== b.labeled) return a.labeled ? -1 : 1;
          if (a.text.length !== b.text.length) return a.text.length - b.text.length;
          const rightA = innerWidth - a.right;
          const rightB = innerWidth - b.right;
          return a.top - b.top || rightA - rightB;
        });
        return candidates[0] || null;
      }
    });
    const hit = results.map((result) => result.result).find((value) => value?.balance >= 0);
    return hit ? { ok: true, balance: hit.balance, via: "cabeçalho BetEspecial" } : null;
  } catch {
    return null;
  }
}

async function readCurrentBetEspecialHeaderBalance(force = false) {
  const now = Date.now();
  if (!force && lastHeaderRead.value?.ok && now - lastHeaderRead.at < HEADER_BALANCE_TRADE_CACHE_MS) {
    return lastHeaderRead.value;
  }
  const tabs = await betespecialTabs();
  tabs.sort((left, right) => {
    if (Boolean(left.active) !== Boolean(right.active)) return left.active ? -1 : 1;
    const leftMain = !/mexchange\./i.test(left.url || "");
    const rightMain = !/mexchange\./i.test(right.url || "");
    if (leftMain !== rightMain) return leftMain ? -1 : 1;
    return Number(right.lastAccessed || 0) - Number(left.lastAccessed || 0);
  });
  for (const tab of tabs) {
    const header = await readBetEspecialHeaderBalance(tab.id);
    if (header?.ok) {
      const value = { ...header, tabId: tab.id, pageUrl: tab.url || "" };
      lastHeaderRead = { at: Date.now(), value };
      return value;
    }
  }
  return null;
}

async function fetchBalance(config, token) {
  const mx = self.__BA_MEXCHANGE__;
  const header = await readCurrentBetEspecialHeaderBalance();
  const tab = (await betespecialTabs())[0];
  const pageUrl = header?.pageUrl || tab?.url || config.web;
  if (header?.ok) {
    lastBalanceVia = header.via;
    await chrome.storage.local.set({
      betespecialBalance: header.balance,
      betespecialBalanceAt: Date.now(),
      betespecialBalanceVia: header.via
    });
    return header.balance;
  }
  try {
    const result = await mx.fetchBalance(pageUrl, "betespecial");
    if (result?.ok && Number.isFinite(Number(result.balance))) {
      const balance = roundMoney(Number(result.balance));
      lastBalanceVia = result.via || result.path || "API Mexchange";
      await chrome.storage.local.set({
        betespecialBalance: balance,
        betespecialBalanceAt: Date.now(),
        betespecialBalanceVia: lastBalanceVia
      });
      return balance;
    }
  } catch {
    // Mantém abaixo os mesmos endpoints de fallback usados pelo app.
  }
  const paths = ["/account", "/members", "/funds", "/security/session", "/balances"];
  for (const path of paths) {
    try {
      const body = await getJson(config, token, path);
      const balance = extractBalance(body);
      if (balance !== null) {
        lastBalanceVia = `API ${path}`;
        await chrome.storage.local.set({
          betespecialBalance: balance,
          betespecialBalanceAt: Date.now(),
          betespecialBalanceVia: lastBalanceVia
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
    const body = await getJson(config, token, `/offers?offset=${offset}&per-page=${pageSize}`);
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
  return textId(offer?.id || offer?.["offer-id"] || offer?.offerId || offer?.offer_id);
}

function betId(offer) {
  return textId(offer?.["bet-id"] || offer?.betId || offer?.["order-id"] || offerId(offer));
}

function eventIdOf(offer) {
  return textId(offer?.["event-id"] || offer?.eventId || offer?.event_id);
}

function marketIdOf(offer) {
  return textId(offer?.["market-id"] || offer?.marketId || offer?.market_id);
}

function runnerIdOf(offer) {
  return textId(offer?.["runner-id"] || offer?.runnerId || offer?.runner_id || offer?.["selection-id"] || offer?.selectionId || offer?.selection_id);
}

function customerRefOf(offer) {
  return textId(offer?.["customer-ref"] || offer?.customerRef || offer?.customer_ref);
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

function offerMatchedSize(offer) {
  for (const key of [
    "stake-matched", "stakeMatched", "size-matched", "sizeMatched",
    "matched-size", "matchedSize", "matched-stake", "matchedStake"
  ]) {
    const value = Number(offer?.[key]);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return 0;
}

function classifyOffer(offer) {
  const status = normalize(offer?.status || offer?.state);
  const remaining = offerRemaining(offer);
  const matched = offerMatchedSize(offer);
  if (/cancel|void|fail|laps|dead|withdraw|closed|delet|remov|expir|anulado/.test(status)) return "cancelled";
  if (Number.isFinite(remaining) && remaining >= 0.01) return matched >= 0.01 ? "partial" : "open";
  if (Number.isFinite(remaining) && remaining < 0.01 && matched >= 0.01) return "matched";
  if (/unmatched|partial/.test(status)) return status.includes("partial") && matched >= 0.01 ? "partial" : "open";
  if (/^(open|edited|delayed|pending|active|created|live|waiting)$/.test(status)) return "open";
  const filled = /^(matched|filled|executed|settled|complete)$/.test(status) || status.endsWith("_matched") || status.startsWith("matched_");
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
  if (exact) {
    return classifyOffer(exact) === "matched" ||
      offerMatchedSize(exact) + 0.009 >= Number(requestedStake || 0);
  }
  return isSurebetLegMatched(baseline, requestedStake, matchedNow);
}

function reconciledBatchLegMatched(batch, strict, baseline, requestedStake, matchedNow) {
  const exactRequired = batch?.requiresExactConfirmation === true || strict?.hasExpectedIds;
  if (exactRequired) {
    return strict?.exact
      ? reconciledLegMatched(strict.exact, baseline, requestedStake, matchedNow)
      : false;
  }
  return reconciledLegMatched(null, baseline, requestedStake, matchedNow);
}

function offerOdds(offer) {
  for (const key of [
    "decimal-odds", "decimalOdds", "odds", "price", "current-odds", "currentOdds",
    "avg-decimal-odds-matched", "avgDecimalOddsMatched", "average-odds-matched", "averageOddsMatched"
  ]) {
    const value = Number(offer?.[key]);
    if (value > 1.01) return value;
  }
  return Number.NaN;
}

function offerMatchedOdds(offer, fallback = Number.NaN) {
  for (const key of [
    "avg-decimal-odds-matched", "avgDecimalOddsMatched",
    "average-odds-matched", "averageOddsMatched",
    "odds-matched", "oddsMatched", "matched-odds", "matchedOdds"
  ]) {
    const value = Number(offer?.[key]);
    if (value > 1.01) return value;
  }
  const current = offerOdds(offer);
  return current > 1.01 ? current : Number(fallback);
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

function exactOfferForLeg(offers, leg, runnerId) {
  const expectedIds = [textId(leg?.offerId), textId(leg?.betId)].filter(Boolean);
  if (!expectedIds.length) return null;
  return offers.find((offer) => {
    const ids = [offerId(offer), betId(offer)];
    return expectedIds.some((id) => ids.includes(id)) &&
      (!runnerIdOf(offer) || runnerIdOf(offer) === runnerId);
  }) || null;
}

function isExactBackOfferForLeg(offer, batch, leg) {
  if (!offer || !(offerId(offer) || betId(offer))) return false;
  return eventIdOf(offer) === textId(batch?.eventId) &&
    marketIdOf(offer) === textId(batch?.marketId) &&
    runnerIdOf(offer) === textId(leg?.runnerId) &&
    normalize(offer?.side || offer?.type).includes("back");
}

function strictExactOfferForLeg(offers, batch, leg) {
  const hasExpectedIds = Boolean(textId(leg?.offerId) || textId(leg?.betId));
  const candidate = exactOfferForLeg(offers, leg, textId(leg?.runnerId));
  const exact = isExactBackOfferForLeg(candidate, batch, leg) ? candidate : null;
  return { hasExpectedIds, candidate, exact };
}

function pendingLegStates(batch, offers) {
  return batch.legs.map((leg) => {
    const strict = strictExactOfferForLeg(offers, batch, leg);
    const exact = strict.exact;
    const exactValid = Boolean(exact);
    const state = exactValid ? classifyOffer(exact) : (leg.matched ? "matched" : "missing");
    let matchedStake = exactValid ? offerMatchedSize(exact) : 0;
    if (state === "matched" && matchedStake < 0.009) matchedStake = Number(leg.stake || 0);
    if (!exactValid && leg.matched) matchedStake = Number(leg.stake || 0);
    const matchedOdds = exactValid
      ? offerMatchedOdds(exact, leg.odds)
      : Number(leg.odds || 0);
    const rawRemaining = exactValid ? offerRemaining(exact) : Number.NaN;
    const remaining = (state === "open" || state === "partial")
      ? (Number.isFinite(rawRemaining)
          ? Math.max(0, rawRemaining)
          : Math.max(0, Number(leg.stake || 0) - matchedStake))
      : 0;
    return {
      leg,
      exact,
      exactValid,
      state,
      matchedStake,
      matchedOdds,
      remaining,
      currentOdds: exactValid ? offerOdds(exact) : Number(leg.odds || 0)
    };
  });
}

function reconcileUnknownReprice(batch, states, nowMs = Date.now()) {
  if (!batch?.repriceConfirmationUnknown) return { wait: false, changed: false };
  const pending = batch.pendingReprice;
  if (!pending || !Array.isArray(pending.offers) || !pending.offers.length) {
    return { wait: true, changed: false, reason: "proteção anterior sem dados suficientes para reconciliação" };
  }
  let allApplied = true;
  let allKnown = true;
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
    const applied = state.state === "matched" ||
      state.currentOdds <= Number(target.odds) + 0.0001 ||
      state.matchedStake > Number(target.matchedBefore || 0) + 0.009 ||
      state.remaining + 0.009 < Number(target.stake || 0);
    if (!applied) allApplied = false;
  }
  const ageMs = Number(nowMs) - Number(pending.at || 0);
  if (allApplied || (allKnown && ageMs >= 15_000)) {
    delete batch.repriceConfirmationUnknown;
    delete batch.pendingReprice;
    if (batch.state === "reprice-confirmation-unknown") batch.state = "pending";
    batch.lastError = "";
    return { wait: false, changed: true, reason: allApplied ? "proteção confirmada no GET" : "GET confirmou estado atual; nova tentativa permitida" };
  }
  return { wait: true, changed: false, reason: "aguardando GET confirmar a proteção anterior" };
}

function projectedBatchEconomics(states, plans, commission) {
  const planByRunner = new Map(plans.map((plan) => [textId(plan.leg.runnerId), plan]));
  const rows = states.map((state) => {
    const plan = planByRunner.get(textId(state.leg.runnerId));
    const pendingStake = plan ? Number(plan.newStake || 0) : Number(state.remaining || 0);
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

function freshLegForRunner(quote, runnerId) {
  return quoteLegs(quote).find((leg) => textId(leg?.runnerId) === textId(runnerId)) || null;
}

function executableOddForStake(leg, stake) {
  const levels = normalizedBackLevels(leg);
  const selected = levels.find((level) => level.cumulativeLiquidity + 0.009 >= Number(stake));
  return selected ? selected.odds : Number.NaN;
}

function correctionSpread(economics) {
  const values = (economics?.outcomes || []).map((outcome) => Number(outcome.net)).filter(Number.isFinite);
  return values.length === 3 ? Math.max(...values) - Math.min(...values) : Number.POSITIVE_INFINITY;
}

function buildRepricePlans(states, quote, settings = FIXED_OPERATIONAL_SETTINGS, mode = "force", matchedOnly = null) {
  const unresolved = states.filter((state) => state.state !== "matched");
  const invalid = unresolved.find((state) =>
    !state.exactValid || (state.state !== "open" && state.state !== "partial") || !(state.remaining >= 0.009)
  );
  if (invalid) return { ok: false, reason: "oferta restante ausente, cancelada ou inválida" };
  if (!unresolved.length) return { ok: true, unresolved, projections: [], mutations: [] };

  const rows = unresolved.map((state) => {
    const freshLeg = freshLegForRunner(quote, state.leg.runnerId);
    const levels = normalizedBackLevels(freshLeg);
    if (!levels.length) return null;
    const cap = Math.max(0, Number(state.remaining || 0));
    const capOdds = executableOddForStake(freshLeg, cap);
    if (!(cap >= 0.009) || !(capOdds > 1.01) || !(state.currentOdds > 1.01)) return null;
    return {
      state,
      freshLeg,
      cap,
      minStake: Math.min(MIN_STAKE, cap),
      matchedPayout: Number(state.matchedStake || 0) * Number(state.matchedOdds || 0),
      maxPayout: Number(state.matchedStake || 0) * Number(state.matchedOdds || 0) + cap * capOdds
    };
  });
  if (rows.some((row) => !row)) return { ok: false, reason: "uma das pernas está sem liquidez Back suficiente para proteção" };

  const fixedPayouts = states
    .filter((state) => state.state === "matched")
    .map((state) => Number(state.matchedStake || 0) * Number(state.matchedOdds || 0))
    .filter((value) => value > 0);
  const lower = Math.max(0, ...states.map((state) => Number(state.matchedStake || 0) * Number(state.matchedOdds || 0)));
  const upperCandidates = rows.map((row) => row.maxPayout).concat(fixedPayouts);
  const upper = Math.max(lower, Math.min(...upperCandidates));
  const targets = new Set([lower, upper, ...fixedPayouts, ...rows.map((row) => row.maxPayout)]);
  for (let index = 0; index <= 64; index++) {
    targets.add(lower + (upper - lower) * (index / 64));
  }

  let best = null;
  for (const target of targets) {
    const plans = [];
    let valid = true;
    for (const row of rows) {
      let odds = Number(row.freshLeg.odds || 0);
      let stake = row.minStake;
      for (let iteration = 0; iteration < 5; iteration++) {
        const desired = Math.max(row.minStake, (Number(target) - row.matchedPayout) / odds);
        stake = Math.min(row.cap, Math.max(row.minStake, Math.round(desired * 100) / 100));
        odds = executableOddForStake(row.freshLeg, stake);
        if (!(odds > 1.01)) break;
      }
      if (!(odds > 1.01) || !(stake >= 0.009)) {
        valid = false;
        break;
      }
      plans.push({
        state: row.state,
        leg: row.state.leg,
        exact: row.state.exact,
        currentOdds: row.state.currentOdds,
        newOdds: odds,
        currentStake: row.state.remaining,
        newStake: stake,
        fullLiquidity: true
      });
    }
    if (!valid) continue;
    const economics = projectedBatchEconomics(states, plans, settings.commission);
    if (!repriceEconomicsAllowed(economics, settings, mode, matchedOnly)) continue;
    const spread = correctionSpread(economics);
    const candidate = { plans, economics, spread };
    if (
      !best ||
      economics.netProfit > best.economics.netProfit + 0.009 ||
      (Math.abs(economics.netProfit - best.economics.netProfit) <= 0.009 && spread < best.spread - 0.009) ||
      (Math.abs(economics.netProfit - best.economics.netProfit) <= 0.009 && Math.abs(spread - best.spread) <= 0.009 && economics.totalStake < best.economics.totalStake)
    ) best = candidate;
  }

  if (!best) return { ok: false, reason: "nenhuma correção melhora a pior exposição com a liquidez atual" };
  const projections = best.plans;
  const mutations = projections.filter((plan) =>
    Math.abs(plan.newOdds - plan.currentOdds) > 0.0001 ||
    Math.abs(plan.newStake - plan.currentStake) >= 0.009
  );
  return { ok: true, unresolved, projections, mutations, economics: best.economics, spread: best.spread };
}

function repriceUpdatesForMode(mode, projections, mutations) {
  return mode === "force" ? projections : mutations;
}

function buildCorrectionMutation(batch, updates, mode) {
  const pendingAttempt = {
    at: Date.now(),
    mode,
    offers: updates.map((plan) => ({
      id: offerId(plan.exact) || betId(plan.exact),
      runnerId: plan.leg.runnerId,
      currentOdds: plan.currentOdds,
      odds: plan.newOdds,
      stake: plan.newStake,
      matchedBefore: plan.state.matchedStake
    }))
  };
  const payload = {
    offers: updates.map((plan) => ({
      id: offerId(plan.exact) || betId(plan.exact),
      "event-id": batch.eventId,
      "market-id": batch.marketId,
      "runner-id": plan.leg.runnerId,
      "current-odds": plan.currentOdds,
      "new-odds": plan.newOdds,
      "current-stake": plan.currentStake,
      "new-stake": plan.newStake
    }))
  };
  return { pendingAttempt, payload };
}

function reconcileReplacementIntent(batch, offers) {
  const intent = batch?.replacementIntent;
  if (!intent || !Array.isArray(intent.items) || !intent.items.length) {
    return { wait: false, changed: false };
  }
  if (intent.state === "prepared" && !(Number(intent.sentAt) > 0)) {
    delete batch.replacementIntent;
    batch.state = "pending";
    batch.lastAction = "Intenção de reposição não enviada foi descartada; book será recalculado";
    return { wait: false, changed: true, reason: batch.lastAction };
  }
  let changed = false;
  for (const item of intent.items) {
    if (item.applied && item.offerId) continue;
    const candidates = offers.filter((offer) =>
      customerRefOf(offer) === intent.intentId &&
      eventIdOf(offer) === textId(batch.eventId) &&
      marketIdOf(offer) === textId(batch.marketId) &&
      runnerIdOf(offer) === textId(item.runnerId) &&
      normalize(offer?.side || offer?.type).includes("back")
    );
    if (candidates.length !== 1) continue;
    const id = offerId(candidates[0]) || betId(candidates[0]);
    if (!id) continue;
    const leg = batch.legs.find((candidate) => textId(candidate.runnerId) === textId(item.runnerId));
    if (!leg) continue;
    leg.retiredOfferIds = [...new Set([...(leg.retiredOfferIds || []), item.oldOfferId].filter(Boolean))];
    leg.offerId = offerId(candidates[0]) || id;
    leg.betId = betId(candidates[0]) || id;
    leg.ownerCustomerRef = intent.intentId;
    item.offerId = id;
    item.applied = true;
    changed = true;
  }
  if (intent.items.every((item) => item.applied && item.offerId)) {
    delete batch.replacementIntent;
    batch.state = "pending";
    batch.lastError = "";
    batch.lastAction = "Reposição identificada; conferindo casamento no próximo GET";
    return { wait: true, changed: true, reason: batch.lastAction };
  }
  return {
    wait: true,
    changed,
    reason: "Reposição enviada sem confirmação completa; aguardando customer-ref/IDs no GET"
  };
}

function rebindOwnedOffers(batch, offers) {
  let changed = false;
  for (const leg of batch?.legs || []) {
    if (strictExactOfferForLeg(offers, batch, leg).exact) continue;
    const ownerRef = textId(leg.ownerCustomerRef);
    if (!ownerRef) continue;
    const retired = new Set((leg.retiredOfferIds || []).map(textId));
    const candidates = offers.filter((offer) => {
      const id = offerId(offer) || betId(offer);
      return id && !retired.has(id) &&
        customerRefOf(offer) === ownerRef &&
        eventIdOf(offer) === textId(batch.eventId) &&
        marketIdOf(offer) === textId(batch.marketId) &&
        runnerIdOf(offer) === textId(leg.runnerId) &&
        normalize(offer?.side || offer?.type).includes("back");
    });
    if (candidates.length !== 1) continue;
    leg.offerId = offerId(candidates[0]) || betId(candidates[0]);
    leg.betId = betId(candidates[0]) || offerId(candidates[0]);
    changed = true;
  }
  return changed;
}

function observeTerminalReplacement(batch, states) {
  batch.terminalReplacementProofs = batch.terminalReplacementProofs || {};
  const ready = [];
  let waiting = false;
  for (const state of states) {
    if (!state.exactValid || state.state !== "cancelled") continue;
    const target = Number(state.leg?.stake || 0);
    const deficit = roundMoney(Math.max(0, target - Number(state.matchedStake || 0)));
    if (deficit < 0.009) continue;
    const key = textId(state.leg.runnerId);
    const fingerprint = `${offerId(state.exact) || betId(state.exact)}:${state.state}:${deficit.toFixed(2)}:${Number(state.matchedStake || 0).toFixed(2)}`;
    const previous = batch.terminalReplacementProofs[key];
    const count = previous?.fingerprint === fingerprint ? Number(previous.count || 0) + 1 : 1;
    batch.terminalReplacementProofs[key] = { fingerprint, count, checkedAt: Date.now() };
    if (count >= 2) ready.push({ state, deficit });
    else waiting = true;
  }
  return { ready, waiting };
}

async function replaceTerminalOffers(config, settings, batch, states, quote, token, mode) {
  if (batch.replacementIntent) return { changed: false, wait: true, reason: "reposição anterior aguardando confirmação" };
  const observed = observeTerminalReplacement(batch, states);
  if (observed.waiting && !observed.ready.length) {
    batch.state = "terminal-confirming";
    batch.lastAction = "Oferta terminal detectada; aguardando segundo GET exato antes da reposição";
    return { changed: true, wait: true, reason: batch.lastAction };
  }
  if (!observed.ready.length) return { changed: false, wait: false };
  if (observed.ready.some((item) => item.deficit + 0.009 < MIN_STAKE)) {
    batch.state = "exposure-needs-action";
    batch.lastAction = "Déficit terminal abaixo da stake mínima; trava mantida sem ampliar a exposição";
    return { changed: true, wait: true, reason: batch.lastAction };
  }

  const readyRunners = new Set(observed.ready.map((item) => textId(item.state.leg.runnerId)));
  const virtualStates = states.map((state) => {
    const terminal = observed.ready.find((item) => textId(item.state.leg.runnerId) === textId(state.leg.runnerId));
    if (!terminal) return state;
    const freshLeg = freshLegForRunner(quote, state.leg.runnerId);
    return {
      ...state,
      state: "open",
      exactValid: true,
      remaining: terminal.deficit,
      currentOdds: Number(freshLeg?.odds || state.currentOdds || state.leg.odds)
    };
  });
  const matchedOnly = matchedOnlyBatchEconomics(virtualStates, settings.commission);
  const planned = buildRepricePlans(virtualStates, quote, settings, mode, matchedOnly);
  if (!planned.ok) {
    batch.state = "exposure-needs-action";
    batch.lastAction = `Reposição aguardando plano seguro: ${planned.reason}`;
    return { changed: true, wait: true, reason: batch.lastAction };
  }
  const replacementPlans = planned.projections.filter((plan) => readyRunners.has(textId(plan.leg.runnerId)));
  if (!replacementPlans.length || replacementPlans.some((plan) => plan.newStake + 0.009 < MIN_STAKE)) {
    batch.state = "exposure-needs-action";
    batch.lastAction = "Reposição sem stake executável segura; trava mantida";
    return { changed: true, wait: true, reason: batch.lastAction };
  }

  const intentId = `${batch.id}:replacement:${Date.now()}`;
  batch.replacementIntent = {
    intentId,
    state: "prepared",
    createdAt: Date.now(),
    items: replacementPlans.map((plan) => ({
      runnerId: textId(plan.leg.runnerId),
      oldOfferId: offerId(plan.exact) || betId(plan.exact),
      odds: plan.newOdds,
      stake: plan.newStake,
      applied: false,
      offerId: ""
    }))
  };
  batch.state = "replacement-prepared";
  batch.lastAction = "Reposição terminal calculada e persistida antes do POST";
  await persistBatch(batch);

  try {
    await authorizeMutation(
      config,
      "protect_pending",
      batch,
      settings,
      "Reposição terminal confirmada imediatamente antes do POST"
    );
  } catch (error) {
    delete batch.replacementIntent;
    batch.state = "replacement-control-waiting";
    batch.lastAction = `Reposição aguardando controle remoto: ${errorMessage(error)}`;
    return { changed: true, wait: true, reason: batch.lastAction };
  }

  const payload = {
    "odds-type": "DECIMAL",
    "exchange-type": "back-lay",
    "customer-ref": intentId,
    offers: replacementPlans.map((plan) => ({
      "runner-id": plan.leg.runnerId,
      "event-id": batch.eventId,
      "market-id": batch.marketId,
      side: "back",
      odds: plan.newOdds,
      stake: plan.newStake,
      "keep-in-play": true
    }))
  };
  try {
    batch.replacementIntent.state = "sent";
    batch.replacementIntent.sentAt = Date.now();
    await persistBatch(batch);
    const response = await postOffersOnce(config, token, payload);
    const legs = replacementPlans.map((plan) => plan.leg);
    const attached = attachCreatedOfferIds(legs, response.body);
    legs.forEach((leg) => { leg.ownerCustomerRef = intentId; });
    batch.replacementIntent.items.forEach((item) => {
      const leg = legs.find((candidate) => textId(candidate.runnerId) === textId(item.runnerId));
      const id = textId(leg?.offerId || leg?.betId);
      if (id && id !== item.oldOfferId) {
        leg.retiredOfferIds = [...new Set([...(leg.retiredOfferIds || []), item.oldOfferId].filter(Boolean))];
        item.offerId = id;
        item.applied = true;
      }
    });
    if (attached === legs.length && batch.replacementIntent.items.every((item) => item.applied)) {
      delete batch.replacementIntent;
      batch.state = "pending";
      batch.lastAction = "Oferta terminal reposta; equalização continua no motor paralelo";
    } else {
      batch.state = "replacement-confirmation-unknown";
      batch.lastAction = "Reposição sem todos os IDs; não será repetida sem GET conclusivo";
    }
    await auditBatch(
      config,
      batch,
      attached === legs.length ? "accepted" : "confirmation-unknown",
      batch.lastAction,
      "protect_pending"
    );
    return { changed: true, wait: true, reason: batch.lastAction };
  } catch (error) {
    if (error?.definite === false) {
      batch.replacementIntent.state = "confirmation-unknown";
      batch.state = "replacement-confirmation-unknown";
      batch.lastAction = `Reposição sem confirmação: ${errorMessage(error)}; POST não será repetido`;
    } else {
      delete batch.replacementIntent;
      batch.state = "exposure-needs-action";
      batch.lastAction = `Reposição rejeitada: ${errorMessage(error)}; novo GET será exigido`;
    }
    await auditBatch(
      config,
      batch,
      error?.definite === false ? "confirmation-unknown" : "failed",
      batch.lastAction,
      "protect_pending"
    );
    return { changed: true, wait: true, reason: batch.lastAction };
  }
}

async function maybeAcceptMovedOdd(config, settings, batch, offers, token, inplayInfo = null, snapshot = null) {
  const now = Date.now();
  // Desligar novas entradas não abandona uma exposição já criada.
  if (now - Number(batch.lastRepriceCheckAt || 0) < 1_000) return { changed: false };
  batch.lastRepriceCheckAt = now;
  if (now < Number(batch.nextEditAfter || 0) || now - Number(batch.lastEditAt || 0) < OFFER_EDIT_MIN_INTERVAL_MS) {
    return { changed: false };
  }
  // Refaz ofertas e book imediatamente antes de qualquer PUT. O snapshot do
  // começo do ciclo pode ter mudado enquanto as outras partidas eram lidas.
  const fresh = await getFreshMarketQuote(
    config,
    token,
    batch.eventId,
    batch.kind,
    null,
    true,
    CORRECTION_PRICE_DEPTH
  ).catch(() => null);
  if (!fresh?.quote) return { changed: false, reason: "mercado atual indisponível para proteção" };
  if (!quoteMarketOpen(fresh.quote)) {
    const message = "Mercado suspenso; proteção aguardando reabertura e novo book";
    const changed = batch.state !== "market-suspended-waiting" || batch.lastAction !== message;
    batch.state = "market-suspended-waiting";
    batch.lastAction = message;
    return { changed, message };
  }
  // Estado live primeiro e ofertas por último: `remaining` precisa ser a
  // leitura mais próxima possível do PUT otimista.
  const reuseSnapshot = snapshot
    && Date.now() - Number(snapshot.at || 0) <= SNAPSHOT_REUSE_MAX_AGE_MS
    && Array.isArray(snapshot.offers);
  const latestInplay = reuseSnapshot && snapshot.inplay instanceof Map
    ? snapshot.inplay
    : await fetchInplayInfo(config, token).catch(() => new Map());
  const latestOffers = reuseSnapshot
    ? snapshot.offers
    : await listAllOffers(config, token).catch(() => null);
  if (!latestOffers) return { changed: false, reason: "não foi possível confirmar as ofertas antes da proteção" };
  const currentInplay = latestInplay?.get?.(batch.eventId) || inplayInfo;

  rebindOwnedOffers(batch, latestOffers);
  let states = pendingLegStates(batch, latestOffers);
  states.forEach((state) => {
    state.leg.matchedStake = roundMoney(state.matchedStake);
    state.leg.matchedOdds = state.matchedOdds;
    state.leg.remainingStake = roundMoney(state.remaining);
    if (state.state === "matched") state.leg.matched = true;
  });
  const unknownDecision = reconcileUnknownReprice(batch, states, Date.now());
  if (unknownDecision.wait) {
    const message = unknownDecision.reason || "aguardando confirmação da proteção anterior";
    const changed = batch.lastAction !== message;
    batch.lastAction = message;
    return { changed, message };
  }
  const replacementReconcile = reconcileReplacementIntent(batch, latestOffers);
  if (replacementReconcile.wait) {
    const message = replacementReconcile.reason;
    batch.lastAction = message;
    return { changed: replacementReconcile.changed, message };
  }
  const entryState = evaluatePreliveState(fresh.event, currentInplay, Date.now());
  const mode = pendingRepriceMode(batch, entryState);
  if (mode === "blocked") {
    return {
      changed: false,
      reason: entryState.ok ? "sem exposição casada para modo de força" : entryState.reason
    };
  }
  if (settings.remoteProtectionAllowed !== true) {
    const message = "Proteção aguardando liberação remota (use Drenar para impedir novas entradas e manter a proteção)";
    const changed = batch.state !== "protection-control-waiting" || batch.lastAction !== message;
    batch.state = "protection-control-waiting";
    batch.lastAction = message;
    return { changed, message };
  }
  if (!(Number(batch.eventStartAt) > 0) && Number(entryState.startAt) > 0) batch.eventStartAt = entryState.startAt;

  const replacement = await replaceTerminalOffers(config, settings, batch, states, fresh.quote, token, mode);
  if (replacement.wait) {
    const message = replacement.reason || "reposição terminal em andamento";
    batch.lastAction = message;
    return { changed: replacement.changed, message };
  }

  const matchedOnly = matchedOnlyBatchEconomics(states, settings.commission);
  const planned = buildRepricePlans(states, fresh.quote, settings, mode, matchedOnly);
  if (!planned.ok) {
    const message = mode === "force"
      ? `Proteção requer ação manual: ${planned.reason}`
      : `Odd não atualizada: ${planned.reason}`;
    const changed = batch.state !== "exposure-needs-action" || batch.lastAction !== message;
    batch.state = "exposure-needs-action";
    batch.lastAction = message;
    return { changed, message };
  }
  const { unresolved, projections, mutations } = planned;
  if (!unresolved.length) return { changed: false };

  let economics = planned.economics || projectedBatchEconomics(states, projections, settings.commission);
  if (!repriceEconomicsAllowed(economics, settings, mode, matchedOnly)) {
    if (mode === "force") {
      const message = "Proteção automática bloqueada: cruzar as odds aumentaria a pior exposição atual";
      const changed = batch.state !== "exposure-needs-action" || batch.lastAction !== message;
      batch.state = "exposure-needs-action";
      batch.lastAction = message;
      return { changed, message };
    }
      const message = economics?.netProfit < 0
        ? `Odd correu · prejuízo projetado R$ ${money(-economics.netProfit)} · proteção em revisão para manter limite de exposição`
        : "Odd correu e o ROI mínimo não foi mantido · proteção em revisão para evitar prejuízo";
    const changed = batch.state !== "waiting-final-protection" || batch.lastAction !== message;
    batch.state = "waiting-final-protection";
    batch.lastAction = message;
    return { changed, message };
  }
  if (!mutations.length) {
    if (mode === "force") {
      applyBatchEconomics(batch, economics);
      const result = economics.netProfit < 0
        ? `prejuízo projetado nesta atualização R$ ${money(-economics.netProfit)}`
        : `resultado líquido projetado R$ ${money(economics.netProfit)}`;
      const message = `Proteção ativa: ordens já estão na melhor odd executável · ${result} · aguardando casamento`;
      const changed = batch.state !== "force-waiting" || batch.lastAction !== message;
      batch.state = "force-waiting";
      batch.lastAction = message;
      return { changed, message };
    }
    return { changed: false };
  }
  // Na proteção final, todas as pernas ainda abertas/parciais seguem no mesmo
  // PUT, mesmo quando apenas uma delas teve a odd alterada. Isso evita deixar
  // uma terceira exposição para um ciclo posterior.
  let updates = repriceUpdatesForMode(mode, projections, mutations);
  let { pendingAttempt, payload } = buildCorrectionMutation(batch, updates, mode);
  try {
    // Último gate: refaz mercado, estado live e ofertas após todo o cálculo.
    // O PUT nunca usa o retrato que iniciou o ciclo.
    const latestSettings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
    const finalFresh = await getFreshMarketQuote(
      config,
      token,
      batch.eventId,
      batch.kind,
      null,
      true,
      CORRECTION_PRICE_DEPTH
    ).catch(() => null);
    const finalInplayMap = await fetchInplayInfo(config, token).catch(() => new Map());
    const finalOffers = await listAllOffers(config, token).catch(() => null);
    if (!finalFresh?.quote || !finalOffers || !quoteMarketOpen(finalFresh.quote)) {
      batch.state = "market-suspended-waiting";
      batch.lastAction = "Proteção aguardando reabertura, ofertas e book finais";
      return { changed: true, message: batch.lastAction };
    }
    const finalCurrentInplay = finalInplayMap?.get?.(batch.eventId) || currentInplay;
    const submitState = evaluatePreliveState(finalFresh.event, finalCurrentInplay, Date.now());
    const submitMode = pendingRepriceMode(batch, submitState);
    if (submitMode === "blocked") return { changed: false, reason: submitState.reason };
    if (mode === "force" && submitMode !== "force") {
      return { changed: false, reason: "janela de proteção não confirmada" };
    }
    const finalStates = pendingLegStates(batch, finalOffers);
    const finalMatchedOnly = matchedOnlyBatchEconomics(finalStates, latestSettings.commission);
    const finalPlanned = buildRepricePlans(
      finalStates,
      finalFresh.quote,
      latestSettings,
      submitMode,
      finalMatchedOnly
    );
    if (!finalPlanned.ok) {
      batch.state = "exposure-needs-action";
      batch.lastAction = `Proteção recalculada e aguardando: ${finalPlanned.reason}`;
      return { changed: true, message: batch.lastAction };
    }
    if (!finalPlanned.unresolved?.length) {
      return { changed: false, reason: "todas as pernas já foram casadas no GET final" };
    }
    economics = finalPlanned.economics || projectedBatchEconomics(
      finalStates,
      finalPlanned.projections,
      latestSettings.commission
    );
    updates = repriceUpdatesForMode(submitMode, finalPlanned.projections, finalPlanned.mutations);
    if (!updates.length) return { changed: false, reason: "book final já está equalizado" };
    ({ pendingAttempt, payload } = buildCorrectionMutation(batch, updates, submitMode));
    if (snapshot) snapshot.at = 0;
    await authorizeMutation(
      config,
      "protect_pending",
      batch,
      latestSettings,
      "Correção de odd e stake confirmada imediatamente antes do PUT"
    );
    const response = await updateOfferOnce(config, token, payload);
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
    batch.state = mode === "force" ? "force-reprice-sent" : "repriced";
    batch.pendingReprice = { ...pendingAttempt, at: batch.lastEditAt };
    if (mode === "force") {
      batch.forcedCloseRequested = true;
      batch.forcedCloseAt = batch.lastEditAt;
      batch.forcedLoss = Math.max(0, roundMoney(-economics.netProfit));
    }
    batch.lastError = "";
    const result = economics.netProfit < 0
      ? `prejuízo projetado nesta atualização R$ ${money(-economics.netProfit)}`
      : `resultado líquido R$ ${money(economics.netProfit)}`;
    const oddsLabel = updates.map((plan) => `${plan.currentOdds.toFixed(2)}→${plan.newOdds.toFixed(2)}`).join(" / ");
    const message = mode === "force"
      ? `Proteção enviada ${oddsLabel} · ${result} · aguardando confirmação`
      : `Odd atualizada ${oddsLabel} · ${result} · aguardando confirmação`;
    batch.lastAction = message;
    await auditBatch(config, batch, "accepted", message, "protect_pending");
    return { changed: true, message };
  } catch (error) {
    batch.lastEditAt = Date.now();
    if (error?.definite === false) {
      batch.repriceConfirmationUnknown = true;
      batch.state = "reprice-confirmation-unknown";
      batch.pendingReprice = { ...pendingAttempt, at: batch.lastEditAt };
      batch.lastError = `Proteção enviada sem confirmação: ${errorMessage(error)}; não será repetida automaticamente`;
    } else {
      batch.nextEditAfter = batch.lastEditAt + 8_000;
      batch.lastError = `Odd não atualizada: ${errorMessage(error)}`;
    }
    await auditBatch(
      config,
      batch,
      error?.definite === false ? "confirmation-unknown" : "failed",
      batch.lastError,
      "protect_pending"
    );
    return { changed: true, message: batch.lastError };
  }
}

async function reconcileBatches(config, settings, batches, offers, bookGuards, token, inplay = new Map(), persist = true, snapshot = null) {
  let changed = false;
  const now = Date.now();
  for (const [batchId, batch] of Object.entries(batches)) {
    const stale = now - Number(batch.submittedAt || 0) > BATCH_MAX_AGE_MS;

    const runnerIds = batch.legs.map((leg) => textId(leg.runnerId));
    const totals = matchedBackTotals(offers, batch.eventId, batch.marketId, runnerIds);
    const requiredCount = batch.legs.length;
    let matchedCount = 0;
    batch.legs.forEach((leg, index) => {
      const strict = strictExactOfferForLeg(offers, batch, leg);
      const exact = strict.exact;
      const baseline = Number(leg.matchedBaseline);
      const requested = Number(leg.stake);
      // Se a ordem exata existe, ela é a autoridade. O total agregado pode ter
      // aumentado por outra extensão/app operando a mesma conta e não pode
      // liberar este lote enquanto a ordem própria ainda estiver aberta.
      const matched = reconciledBatchLegMatched(
        batch,
        strict,
        baseline,
        requested,
        totals[index]
      );
      leg.matched = matched;
      leg.offerState = exact ? classifyOffer(exact) : (strict.candidate ? "invalid" : "unknown");
      leg.matchedTotal = roundMoney(totals[index]);
      leg.matchedStake = exact ? roundMoney(offerMatchedSize(exact)) : (matched ? requested : 0);
      leg.matchedOdds = exact ? offerMatchedOdds(exact, leg.odds) : Number(leg.odds || 0);
      leg.remainingStake = exact && Number.isFinite(offerRemaining(exact))
        ? roundMoney(Math.max(0, offerRemaining(exact)))
        : Math.max(0, roundMoney(requested - leg.matchedStake));
      if (matched && leg.matchedStake > 0) {
        leg.stake = leg.matchedStake;
        if (leg.matchedOdds > 1.01) leg.odds = leg.matchedOdds;
      }
      if (matched) matchedCount++;
    });

    batch.matchedCount = matchedCount;
    batch.checkedAt = now;
    if (matchedCount === requiredCount) {
      const actualEconomics = projectedBatchEconomics(
        pendingLegStates(batch, offers),
        [],
        settings.commission
      );
      if (actualEconomics) {
        applyBatchEconomics(batch, actualEconomics);
      }
      batch.matchedAt = now;
      batch.state = "matched";
      bookGuards[batchStateKey(batch)] = {
        stateKey: batchStateKey(batch),
        bookFingerprint: batch.bookFingerprint || "",
        bookVersion: Number(batch.bookVersion || 0),
        eventStartAt: Number(batch.eventStartAt || 0),
        matchedAt: now
      };
      const matchedLabel = batch.forcedCloseRequested && batch.netProfit < 0
        ? `${requiredCount} backs casados · proteção concluída · prejuízo R$ ${money(-batch.netProfit)}`
        : `${requiredCount} backs casados`;
      await upsertEntry(entryFromBatch(batch, matchedLabel));
      await report(config, batch);
      await auditBatch(config, batch, "completed", matchedLabel, batch.controlAction || "open_batch");
      delete batches[batchId];
      changed = true;
      if (settings.enabled) {
        await notify(
          `${config.appName} · ${requiredCount} backs casados`,
          `${batch.eventName} · ${marketLabel(batch.kind, batch.line)} · aguardando liquidez atualizada para nova entrada`,
          "matched"
        );
      }
    } else {
      let repriceMessage = "";
      const repriced = await maybeAcceptMovedOdd(
        config,
        settings,
        batch,
        offers,
        token,
        inplay?.get?.(batch.eventId) || null,
        snapshot
      );
      if (repriced.changed) changed = true;
      repriceMessage = repriced.message || "";
      if (
        stale && !repriced.changed &&
        batch.state !== "force-waiting" &&
        batch.state !== "reprice-confirmation-unknown" &&
        batch.state !== "force-reprice-sent"
      ) {
        batch.state = "exposure-needs-action";
        batch.lastError = "Lote pendente há mais de 24h; bloqueio mantido até confirmação real";
      }
      const label = batch.state === "confirmation-unknown"
        ? "Envio sem confirmação"
        : batch.state === "reprice-confirmation-unknown"
          ? "Proteção enviada sem confirmação — aguardando GET antes de recalcular"
        : batch.state === "exposure-needs-action"
          ? batch.lastAction || "Exposição pendente — bloqueio mantido"
          : repriceMessage || batch.lastAction || `${matchedCount}/${requiredCount} backs casados`;
      await upsertEntry(entryFromBatch(batch, label));
      batches[batchId] = batch;
      changed = true;
    }
  }
  if (changed && persist) await chrome.storage.local.set({ surebetBatches: batches, surebetBookGuards: bookGuards });
  return { batches, bookGuards };
}

function attachCreatedOfferIds(legs, body) {
  const created = offerItems(body);
  let attached = 0;
  legs.forEach((leg) => {
    const found = created.find((offer) => runnerIdOf(offer) === leg.runnerId);
    if (!found) return;
    const oid = offerId(found);
    const bid = betId(found);
    if (oid) leg.offerId = oid;
    if (bid) leg.betId = bid;
    if (leg.offerId || leg.betId) attached++;
  });
  return attached;
}

function buildReportPayload(config, batch) {
  const legs = Array.isArray(batch.legs) ? batch.legs : [];
  return {
    kind: "surebet",
    operationId: batch.id,
    eventId: batch.eventId,
    eventName: batch.eventName,
    marketName: marketLabel(batch.kind, batch.line),
    scoreLabel: batch.phase === "live" ? `Live ${batch.minute >= 0 ? `${batch.minute}'` : ""}`.trim() : "Pré-jogo",
    layOdds: Math.max(0, ...legs.map((leg) => Number(leg.odds || 0))),
    stake: batch.totalStake,
    liability: batch.totalStake,
    expectedProfit: batch.netProfit,
    realizedProfit: batch.netProfit,
    appProduct: config.product,
    surebetLegs: legs.map((leg) => ({
      selection: leg.name,
      venue: config.venue,
      odds: leg.odds,
      stake: leg.stake
    })),
    source: "extensao",
    event: { type: "green", stake: batch.totalStake, profit: batch.netProfit }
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

async function report(config, batch) {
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
  // Se este enqueue esperou um flush anterior, aguarda o `finally` dele
  // liberar o marcador antes de iniciar o flush da operação recém-gravada.
  const previousFlush = reportFlushPromise;
  if (previousFlush) await previousFlush;
  return flushReportOutbox(config);
}

async function notify(title, message, kind = "sent") {
  try {
    const settings = sanitizeSettings(await chrome.storage.sync.get(DEFAULTS));
    if (settings.soundAlerts) {
      for (const tab of await betespecialTabs()) {
        try {
          await chrome.tabs.sendMessage(tab.id, { type: "SBEL_PLAY_SOUND", kind });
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
      iconUrl: "icons/icon128.png",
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
  return `BetEspecial HTTP ${status}${message ? `: ${String(message)}` : ""}`;
}

function errorMessage(error) {
  return String(error?.message || error || "Erro desconhecido");
}

function roundMoney(value) {
  return Math.round(Number(value) * 100) / 100;
}

function money(value) {
  return roundMoney(value).toFixed(2).replace(".", ",");
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

self.installSurebetWorker = installSurebetWorker;
self.__SUREBET_BETESPECIAL_MIXED_TEST__ = Object.freeze({
  pageHasMore,
  marketKind,
  extractMarketQuote,
  quoteMarketOpen,
  entryTopLayerQuote,
  entryQuoteStable,
  entryPlanStillExecutable,
  makeOpportunity,
  validBatch,
  calculateOrder,
  classifyOffer,
  offerOdds,
  offerMatchedOdds,
  offerStake,
  offerMatchedSize,
  matchedBackTotals,
  isSurebetLegMatched,
  reconciledLegMatched,
  reconciledBatchLegMatched,
  readBetEspecialHeaderBalance,
  parseBetEspecialBalanceText,
  readCurrentBetEspecialHeaderBalance,
  extractBalance,
  executableBalanceForCycle,
  normalizeBookGuards,
  eventPhase,
  parseEventStart,
  evaluatePreliveState,
  evaluatePreliveEligibility,
  opportunityKey,
  opportunityStateKey,
  quoteBookFingerprint,
  quoteBookVersion,
  evaluateBookGuard,
  normalizedBackLevels,
  fixedOrderEconomics,
  pendingRepriceMode,
  repriceEconomicsAllowed,
  isExactBackOfferForLeg,
  strictExactOfferForLeg,
  pendingLegStates,
  reconcileUnknownReprice,
  projectedBatchEconomics,
  matchedOnlyBatchEconomics,
  buildRepricePlans,
  observeTerminalReplacement,
  reconcileReplacementIntent,
  rebindOwnedOffers,
  customerRefOf,
  repriceUpdatesForMode,
  entryFromBatch,
  attachCreatedOfferIds,
  buildReportPayload,
  flushReportOutbox,
  report,
  executableOddForStake,
  sanitizeSettings,
  usableL1,
  refreshDue,
  analyzeCatalogPage,
  hotEventDescriptor,
  selectHotQueue,
  hotScanDelay
});
