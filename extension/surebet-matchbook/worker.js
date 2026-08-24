const MIN_STAKE = 1;
const L1_USABLE_RATIO = 0.85;
const BATCH_MAX_AGE_MS = 24 * 60 * 60 * 1_000;
const PRELIVE_MIN_LEAD_MS = 10 * 60 * 1_000;
const FORCED_PROTECTION_LEAD_MS = 5 * 60 * 1_000;
const ENTRY_DISCOVERY_PRICE_DEPTH = 1;
const ENTRY_EXECUTION_PRICE_DEPTH = 1;
const ENTRY_CONFIRMATION_PRICE_DEPTH = 2;
const PROTECTION_PRICE_DEPTH = 2;
const MAX_BOOK_PRICE_DEPTH = 2;
const CATALOG_REFRESH_INTERVAL_MS = 30_000;
const INPLAY_REFRESH_INTERVAL_MS = 12_000;
const ACCOUNT_REFRESH_INTERVAL_MS = 30_000;
const BALANCE_REFRESH_INTERVAL_MS = 1_500;
const HEADER_BALANCE_MIN_INTERVAL_MS = 6_000;
const CATALOG_HORIZON_MS = 72 * 60 * 60 * 1_000;
const QUOTE_REUSE_MAX_AGE_MS = 1_500;
const SNAPSHOT_REUSE_MAX_AGE_MS = 2_000;
const INITIAL_AUXILIARY_SLOTS = 3;
const HOT_SCAN_MIN_INTERVAL_MS = 100;
const HOT_SCAN_MAX_INTERVAL_MS = 250;
const HOT_QUEUE_MAX_EVENTS = 18;
const HOT_BOOK_CONCURRENCY = 6;
const INITIAL_BOOK_BATCH_SIZE = 6;
const INITIAL_SCAN_INTERVAL_MS = 1_000;
const SLOW_BOOK_BATCH_SIZE = 6;
const MEDIUM_LIQUIDITY_SCAN_INTERVAL_MS = 2_000;
const SLOW_LIQUIDITY_SCAN_INTERVAL_MS = 12_000;
const NEAR_SUREBET_GAP_PCT = 1;
const BASE_SCAN_INTERVAL_MS = 5_000;
const OFFER_EDIT_MIN_INTERVAL_MS = 4_000;
const REQUEST_TIMEOUT_MS = 12_000;
const REPORT_TIMEOUT_MS = 5_000;
const DEFAULT_COMMISSION_PCT = 4.5;
const SHARED_ORDER_LOCK_NAME = "tips3x3-matchbook-new-entry";
const SHARED_ORDER_LOCK_TTL_MS = 30_000;

const FIXED_OPERATIONAL_SETTINGS = Object.freeze({
  preliveBankPct: 100,
  commission: DEFAULT_COMMISSION_PCT,
  minRoi: 0.01
});

const DEFAULTS = Object.freeze({
  enabled: false,
  prelive: true,
  soundAlerts: true,
  ...FIXED_OPERATIONAL_SETTINGS
});

let running = false;
let lastBalanceVia = "";
let continuousTimer = null;
let balanceRefreshPromise = null;
let lastBalancePublishAt = 0;
let reportFlushPromise = null;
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
    if (alarm.name === alarmName) void scan(config, "alarme");
  });

  chrome.runtime.onMessage.addListener((message, _sender, reply) => {
    if (message?.type === "SMB_GET_STATE") {
      void Promise.all([
        chrome.storage.sync.get(DEFAULTS),
        chrome.storage.local.get({
          surebetStatus: {},
          surebetEntries: [],
          surebetOpportunities: [],
          surebetBatches: {},
          surebetBookGuards: {}
        })
      ]).then(([settings, local]) => reply({
        ok: true,
        settings,
        status: local.surebetStatus || {},
        entries: local.surebetEntries || [],
        opportunities: local.surebetOpportunities || [],
        pending: Object.keys(local.surebetBatches || {}).length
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
    if (port.name !== "surebet-matchbook-keepalive") return;
    keepalivePorts.add(port);
    const tick = () => {
      void (async () => {
        const settings = await readSettings();
        if (!running && settings.enabled) scheduleContinuous(config, 0);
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
  }, 1_000);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    const patch = {};
    for (const [key, change] of Object.entries(changes)) patch[key] = change.newValue;
    rememberSettingsPatch(patch);
  });

  chrome.action.onClicked.addListener(async (tab) => {
    if (!tab?.id || !/matchbook\.bet\.br/i.test(tab.url || "")) {
      await chrome.tabs.create({ url: config.web });
      return;
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "SMB_SHOW_PANEL" });
    } catch {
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
    jobs.push(listAllEvents(config, token).then((catalog) => {
      catalogCache = { ...catalog, refreshedAt: Date.now() };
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
  const market = (Array.isArray(event?.markets) ? event.markets : [])
    .find((candidate) => marketKind(candidate) === kind);
  return textId(market?.id);
}

function classifyKnownEvents(events, inplay, nowMs = Date.now()) {
  const eligible = [];
  for (const event of events || []) {
    const eventId = textId(event?.id);
    if (!eventId) continue;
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

function usableL1(liquidity) {
  const visible = Number(liquidity);
  if (!(visible > 0)) return 0;
  return Math.floor(visible * L1_USABLE_RATIO * 100) / 100;
}

function calculateLiquidityQueueMetrics(
  quote,
  settings = FIXED_OPERATIONAL_SETTINGS,
  balance = -1,
  nearSurebetGapPct = NEAR_SUREBET_GAP_PCT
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
  const topLiquidity = legs.map((leg) => usableL1(leg?.liquidity));
  if (odds.some((odd) => !(odd > 1.01)) || topLiquidity.some((amount) => !(amount > 0))) {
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
  const commission = Number(settings?.commission || DEFAULT_COMMISSION_PCT);
  const netRoi = grossRoi > 0 ? grossRoi * (1 - commission / 100) : grossRoi;
  const capacities = topLiquidity.map((amount, index) => amount * odds[index] * divisor);
  const limitingIndex = capacities.reduce(
    (best, capacity, index) => capacity < capacities[best] ? index : best,
    0
  );
  const executableCapacity = Math.floor(capacities[limitingIndex] * 100) / 100;
  const minimumExecutableBudget = Math.max(
    legs.length * MIN_STAKE,
    ...odds.map((odd) => odd * divisor * MIN_STAKE)
  );
  const hasMinimumLiquidity = topLiquidity.every((amount) => amount >= MIN_STAKE) &&
    executableCapacity + 1e-9 >= minimumExecutableBudget;
  const minRoi = Number(settings?.minRoi || 0);
  const roiGap = Math.max(0, minRoi - netRoi);
  const proximityScore = Math.max(0, 1 - roiGap / Math.max(0.01, Number(nearSurebetGapPct) || 0.01));
  const nearSurebet = roiGap <= Number(nearSurebetGapPct) + 1e-9;
  const requestedBudgetRaw = Number(balance) >= 0
    ? Math.floor(Number(balance) * Number(settings?.preliveBankPct || 100)) / 100
    : minimumExecutableBudget;
  const requestedBudget = Math.max(minimumExecutableBudget, requestedBudgetRaw || 0);
  const capacityRatio = Math.max(0, Math.min(1, executableCapacity / requestedBudget));
  const isOpportunity = hasMinimumLiquidity && divisor < 1 && netRoi + 1e-9 >= minRoi;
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
      ? "perna limitante sem capacidade para três stakes"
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
    limitingLiquidity: topLiquidity[limitingIndex],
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
  readErrorTransient = false
) {
  const key = liquidityQueueKey(item);
  const metrics = calculateLiquidityQueueMetrics(
    readError ? null : quote,
    settings,
    balance,
    Number(config.nearSurebetGapPct) || NEAR_SUREBET_GAP_PCT
  );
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
  const previous = stateMap.get(key) || {};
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

async function readSelectedBooks(config, token, selected, kind, fastKeys = new Set()) {
  if (!selected.length) return [];
  return mapConcurrent(selected, HOT_BOOK_CONCURRENCY, async (item) => {
    const eventId = textId(item.event?.id);
    const priceDepth = fastKeys.has(liquidityQueueKey(item))
      ? ENTRY_CONFIRMATION_PRICE_DEPTH
      : ENTRY_DISCOVERY_PRICE_DEPTH;
    let fresh = null;
    let readError = "";
    let readErrorTransient = false;
    try {
      fresh = await getFreshMarketQuote(
        config,
        token,
        eventId,
        kind,
        null,
        false,
        item.marketIdHint,
        priceDepth
      );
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
        priceDepth,
        readError,
        readErrorTransient
      };
    }
    const prelive = evaluatePreliveEligibility(fresh.event, inplayCache.map.get(eventId), Date.now());
    if (!prelive.ok) {
      return {
        sourceItem: item,
        event: fresh.event,
        phase: item.phase,
        quote: null,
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
        pending: Object.keys((await chrome.storage.local.get({ surebetBatches: {} })).surebetBatches || {}).length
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
    // A Matchbook autentica a MExchange no próprio frame. A autoridade é o
    // account/info consultado nesse contexto, sem copiar ou fabricar cookies.
    const session = { token: "", via: "iframe Matchbook" };
    const account = await cachedAccount(config);
    currentCommissionPct = account.commission;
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
      "match-odds",
      new Set(queuePlan.fastItems.map(liquidityQueueKey))
    );

    const opportunities = [];
    let markets = 0;
    const seenOpportunityKeys = new Set();

    for (const item of bookReads) {
      const quote = item.quote;
      const queueMetrics = recordLiquidityQueueSample(
        item.sourceItem,
        quote,
        settings,
        observedBalance,
        config,
        liquidityQueueState,
        Date.now(),
        item.readError,
        item.readErrorTransient
      );
      if (!quote) continue;
      markets++;
      const opportunity = makeOpportunity(item.event, item.phase, "match-odds", quote, settings);
      if (opportunity && !seenOpportunityKeys.has(opportunity.key)) {
        seenOpportunityKeys.add(opportunity.key);
        opportunity.queuePriority = Number(queueMetrics.priority || 0);
        opportunity.executableCapacity = Number(queueMetrics.executableCapacity || 0);
        opportunity.limitingRunnerId = queueMetrics.limitingRunnerId || "";
        opportunity.event = item.event;
        opportunity.quoteDepth = Number(item.priceDepth || ENTRY_DISCOVERY_PRICE_DEPTH);
        opportunity.scannedAt = Date.now();
        opportunities.push(opportunity);
      }
    }
    opportunities.sort((left, right) =>
      Number(right.queuePriority || 0) - Number(left.queuePriority || 0) ||
      Number(right.executableCapacity || 0) - Number(left.executableCapacity || 0) ||
      Number(left.phase?.leadMs || 0) - Number(right.phase?.leadMs || 0)
    );

    await chrome.storage.local.set({
      surebetOpportunities: opportunities.slice(0, 100).map(serializeOpportunity)
    });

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

    if (offersReliable) {
      ({ batches, bookGuards } = await reconcileBatches(
        config,
        settings,
        batches,
        offers,
        bookGuards,
        session.token,
        inplay
      ));
    }
    const pendingStateKeys = new Set(Object.values(batches).map(batchStateKey));
    let balance = observedBalance;
    const cycleReferenceBalance = observedBalance;
    let committedThisCycle = 0;
    let placedCount = 0;

    Object.assign(settings, await readSettings());

    if (settings.enabled && opportunities.length) {
      if (!(balance >= 0)) throw new Error("Saldo executável indisponível na Matchbook");
      if (!offersReliable) throw new Error(lastRejection || "Não foi possível confirmar as ofertas abertas");
    }

    for (const candidate of opportunities) {
      Object.assign(settings, await readSettings());
      if (!settings.enabled) break;
      if (pendingStateKeys.has(candidate.stateKey)) continue;

      const sharedOrderLock = await acquireSharedMatchbookOrderLock(config);
      if (!sharedOrderLock) {
        lastRejection = `${candidate.eventName}: outra extensão Matchbook está confirmando uma entrada`;
        continue;
      }

      try {

      const latestExternalBalance = await cachedBalance(config, session.token, true).catch(() => -1);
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
        "match-odds",
        null,
        false,
        candidate.quote.marketId,
        ENTRY_CONFIRMATION_PRICE_DEPTH
      ).catch(() => null);
      const freshQuote = fresh?.quote;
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
      if (pendingStateKeys.has(freshStateKey)) continue;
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

      const calculation = calculateOrder(freshQuote, balance, candidate.phase.kind, settings);
      if (!calculation.ok) {
        lastRejection = `${candidate.eventName}: ${calculation.reason}`;
        continue;
      }
      const finalPrelive = evaluatePreliveEligibility(
        fresh.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      if (!finalPrelive.ok) {
        lastRejection = `${candidate.eventName}: ${finalPrelive.reason}`;
        continue;
      }

      const marketId = freshQuote.marketId;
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
        minute: candidate.phase.minute,
        eventStartAt: finalPrelive.startAt,
        legs: calculation.legs,
        totalStake: calculation.totalStake,
        netProfit: calculation.netProfit,
        roi: calculation.roi,
        bookFingerprint: quoteBookFingerprint(freshQuote),
        bookVersion: quoteBookVersion(freshQuote),
        submittedAt: Date.now(),
        requiresExactConfirmation: true,
        state: "sending"
      };

      batches[batchId] = batch;
      pendingStateKeys.add(freshStateKey);
      await chrome.storage.local.set({ surebetBatches: batches });

      const payload = {
        "odds-type": "DECIMAL",
        "exchange-type": "back-lay",
        offers: calculation.legs.map((leg) => ({
          "runner-id": leg.runnerId,
          "event-id": candidate.eventId,
          "market-id": marketId,
          side: "back",
          odds: leg.odds,
          stake: leg.stake,
          "keep-in-play": false
        }))
      };

      // O armazenamento local acima protege contra outro ciclo concorrente.
      // Antes da mutação real, confirma novamente que ainda estamos fora dos
      // dez minutos finais; se a rede/cálculo cruzou a borda, desfaz o lock.
      const submitPrelive = evaluatePreliveEligibility(
        fresh.event,
        inplay.get(candidate.eventId),
        Date.now()
      );
      const submitSettings = await readSettings(true);
      if (!submitSettings.enabled || !submitSettings.prelive || !submitPrelive.ok) {
        delete batches[batchId];
        pendingStateKeys.delete(freshStateKey);
        await chrome.storage.local.set({ surebetBatches: batches });
        const reason = !submitSettings.enabled
          ? "execução automática desligada antes do envio"
          : !submitSettings.prelive
            ? "filtro pré-live desligado antes do envio"
            : submitPrelive.reason;
        lastRejection = `${candidate.eventName}: ${reason}`;
        continue;
      }

      let placed;
      try {
        placed = await postOffersOnce(config, session.token, payload);
      } catch (error) {
        if (error?.definite !== false) {
          delete batches[batchId];
          pendingStateKeys.delete(freshStateKey);
          await chrome.storage.local.set({ surebetBatches: batches });
        } else {
          batches[batchId].state = "confirmation-unknown";
          batches[batchId].lastError = errorMessage(error);
          await chrome.storage.local.set({ surebetBatches: batches });
          await upsertEntry(entryFromBatch(batches[batchId], "Envio sem confirmação"));
        }
        lastRejection = `${candidate.eventName}: ${errorMessage(error)}`;
        continue;
      }

      const attachedOfferIds = attachCreatedOfferIds(batch.legs, placed.body);
      batch.state = attachedOfferIds === batch.legs.length ? "accepted" : "confirmation-unknown";
      if (attachedOfferIds !== batch.legs.length) {
        batch.lastError = "A exchange aceitou o lote sem identificar todas as ofertas; bloqueio mantido até conferência manual";
      }
      batch.acceptedAt = Date.now();
      batches[batchId] = batch;
      await chrome.storage.local.set({
        surebetBatches: batches,
        lastOrder: `${candidate.eventName} · ${marketLabel(candidate.kind, candidate.line)} · R$ ${money(calculation.totalStake)}`
      });
      await upsertEntry(entryFromBatch(batch, `Aguardando ${batch.legs.length} backs`));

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
      } finally {
        await releaseSharedMatchbookOrderLock(sharedOrderLock);
      }
    }

    if (placedCount > 0) await delay(400);
    const closingBalance = placedCount > 0
      ? await cachedBalance(config, session.token, true).catch(() => -1)
      : observedBalance;
    if (closingBalance >= 0) observedBalance = closingBalance;
    const durationMs = Date.now() - startedAt;
    const queueAfterRead = summarizeLiquidityQueue(
      known.eligible,
      liquidityQueueState,
      Date.now()
    );
    const message = settings.enabled
      ? `${config.label} ativa · fila dinâmica por liquidez L1`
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
      catalogAgeMs: Date.now() - catalog.refreshedAt,
      hotEvents: queueAfterRead.fastCount,
      hotEventsRead: queuePlan.fastItems.length,
      coldEventsRead: queuePlan.initialItems.length + queuePlan.mediumItems.length + queuePlan.slowItems.length,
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
      pending: Object.keys(batches).length,
      balance: observedBalance,
      balanceVia: lastBalanceVia,
      balanceReadAt: observedBalance >= 0 ? Date.now() : 0,
      scanning: false
    });
    nextContinuousDelayMs = nextLiquidityQueueDelay(
      known.eligible,
      config,
      liquidityQueueState,
      Date.now()
    );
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
    commission: currentCommissionPct
  };
}

async function setStatus(next) {
  const current = await chrome.storage.local.get({ surebetStatus: {} });
  const status = { ...current.surebetStatus, ...next };
  await chrome.storage.local.set({ surebetStatus: status });
  for (const tab of await matchbookTabs()) {
    try { await chrome.tabs.sendMessage(tab.id, { type: "SMB_STATUS", status }); } catch { /* painel pode estar ausente */ }
  }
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
    // o próprio evento chega ao início; durante o pré-live, exige mudança real.
    if (startAt > 0 && now >= startAt) continue;
    result[key] = guard;
  }
  return result;
}

async function matchbookTabs() {
  try {
    const tabs = await chrome.tabs.query({
      url: [
        "https://matchbook.bet.br/*",
        "https://www.matchbook.bet.br/*",
        "https://mexchange.matchbook.bet.br/*"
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
    Origin: "https://mexchange.matchbook.bet.br",
    Referer: "https://mexchange.matchbook.bet.br/",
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
  const tabs = await matchbookTabs();
  for (const tab of tabs) {
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      const frames = probe
        .filter((entry) => /(?:mexchange|matchbook)\.bet\.br/i.test(entry.result?.href || ""))
        .sort((a, b) => frameScore(a.result?.href) - frameScore(b.result?.href));
      const frameId = frames[0]?.frameId;
      if (!Number.isInteger(frameId)) continue;
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frameId] },
        world: "MAIN",
        func: async (requestUrl, method, rawBody, timeoutMs) => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), timeoutMs);
          try {
            const response = await fetch(requestUrl, {
              method,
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
        if (isMutation) {
          throw new ApiError(
            `Não foi possível confirmar o envio: ${result?.error || "falha no frame Matchbook"}`,
            0,
            false
          );
        }
        continue;
      }
      if (!result.ok) throw new ApiError(apiError(result.body, result.status), result.status, true);
      return { status: result.status, body: result.body };
    } catch (error) {
      if (error instanceof ApiError) throw error;
      // Nunca tenta um segundo frame/aba após iniciar uma mutação. Uma resposta
      // perdida não autoriza repetir POST, PUT ou DELETE.
      if (isMutation) {
        throw new ApiError(`Envio sem confirmação: ${errorMessage(error)}`, 0, false);
      }
    }
  }
  throw new ApiError("Nenhuma aba Matchbook disponível para a sessão da exchange", 0, false);
}

function frameScore(href) {
  const value = String(href || "");
  return (/mexchange\./i.test(value) ? 0 : 4) + (/\/exchange|\/b\//i.test(value) ? 0 : 1);
}

async function findMatchbookExecutionFrame() {
  for (const tab of await matchbookTabs()) {
    try {
      const probe = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        world: "MAIN",
        func: () => ({ href: location.href })
      });
      const frame = probe
        .filter((entry) => /mexchange\.matchbook\.bet\.br/i.test(entry.result?.href || ""))
        .sort((left, right) => frameScore(left.result?.href) - frameScore(right.result?.href))[0];
      if (Number.isInteger(frame?.frameId)) return { tabId: tab.id, frameId: frame.frameId };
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
  if (!started[0]?.result?.supported) return null;

  const deadline = Date.now() + 750;
  while (Date.now() < deadline) {
    const checked = await chrome.scripting.executeScript({
      target: { tabId: frame.tabId, frameIds: [frame.frameId] },
      world: "MAIN",
      func: (ownerId) => globalThis.__tips3x3MatchbookOrderLocks?.[ownerId]?.status || "missing",
      args: [owner]
    }).catch(() => []);
    const status = checked[0]?.result;
    if (status === "acquired") return { ...frame, owner };
    if (["busy", "error", "missing"].includes(status)) break;
    await delay(25);
  }
  await releaseSharedMatchbookOrderLock({ ...frame, owner });
  return null;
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

async function getJson(config, token, pathOrUrl) {
  const url = /^https?:/i.test(pathOrUrl) ? pathOrUrl : `${config.api}${pathOrUrl}`;
  let lastError = null;

  const tryDirect = async () => {
    const body = (await directRequest(url, token)).body;
    preferredJsonChannel = "direct";
    return body;
  };
  const tryPage = async () => {
    const body = (await pageRequest(url)).body;
    preferredJsonChannel = "page";
    return body;
  };
  const runPreferred = async () => {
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

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await runPreferred();
    } catch (error) {
      lastError = error;
      if (attempt === 0) await delay(250);
    }
  }
  throw lastError || new Error("Falha ao consultar a Matchbook");
}

function normalizeAccountCommission(value, fallback = DEFAULT_COMMISSION_PCT) {
  let commission = Number(value);
  if (commission > 0 && commission < 0.1) commission *= 100;
  return Number.isFinite(commission) && commission >= 0 && commission <= 25
    ? Math.round(commission * 1_000) / 1_000
    : fallback;
}

function authenticatedAccountInfo(info) {
  const accountId = String(info?.accountId ?? info?.["account-id"] ?? "").trim();
  return Boolean(accountId && accountId !== "0" && accountId.toLowerCase() !== "null");
}

async function readMatchbookAccount(config) {
  const info = (await pageRequest(`${config.api}/account/info`)).body;
  if (!authenticatedAccountInfo(info)) {
    throw new Error("Matchbook desconectada: entre na exchange no mesmo navegador");
  }
  return {
    accountId: String(info.accountId ?? info["account-id"]),
    commission: normalizeAccountCommission(info.commissionPercentage)
  };
}

async function postOffersOnce(config, token, payload) {
  const url = `${config.api}/offers`;
  return pageRequest(url, { method: "POST", body: JSON.stringify(payload) });
}

async function updateOfferOnce(config, token, payload) {
  const url = `${config.api}/offers`;
  return pageRequest(url, { method: "PUT", body: JSON.stringify(payload) });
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
  let useWindowParams = true;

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
    if (useWindowParams) {
      params.set("after", new Date(minStart).toISOString());
      params.set("before", new Date(maxStart).toISOString());
    }
    let body;
    try {
      body = await getJson(config, token, `/events?${params}`);
    } catch (error) {
      if (useWindowParams && offset === 0) {
        useWindowParams = false;
        continue;
      }
      throw error;
    }
    const page = eventItems(body);
    if (!page.length) break;
    const fingerprint = page.map((event) => textId(event?.id) || "?").join("|");
    if (!fingerprint || seenPages.has(fingerprint)) break;
    seenPages.add(fingerprint);
    pages++;
    for (const event of page) {
      const id = textId(event?.id);
      if (!id || seenEvents.has(id) || !eventInCatalogWindow(event, nowMs)) continue;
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
    minStart: Number(nowMs) + PRELIVE_MIN_LEAD_MS,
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
  let counted = 0;
  for (const event of page || []) {
    const start = eventStartAt(event);
    if (!Number.isFinite(start)) continue;
    counted += 1;
    if (start <= maxStart) return false;
  }
  return counted > 0;
}

function quoteFreshEnough(candidate, nowMs = Date.now()) {
  return Boolean(candidate?.event)
    && Boolean(candidate?.quote)
    && Number(candidate.quoteDepth || 0) >= ENTRY_CONFIRMATION_PRICE_DEPTH
    && nowMs - Number(candidate.scannedAt || 0) <= QUOTE_REUSE_MAX_AGE_MS;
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

function evaluatePreliveEligibility(event, inplay, nowMs = Date.now()) {
  const state = evaluatePreliveState(event, inplay, nowMs);
  if (!state.ok) return state;
  const { startAt, leadMs } = state;
  if (leadMs <= PRELIVE_MIN_LEAD_MS) {
    return { ok: false, reason: "faltam 10 minutos ou menos para o início", startAt, leadMs };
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
  let quote = seedEvent ? extractMarketQuote(seedEvent, kind, allowPartial) : null;
  if (quote) return { event: seedEvent, quote };

  const marketParam = marketIdHint ? `&market-ids=${encodeURIComponent(marketIdHint)}` : "";
  const depth = Math.max(
    ENTRY_DISCOVERY_PRICE_DEPTH,
    Math.min(MAX_BOOK_PRICE_DEPTH, Number(priceDepth) || ENTRY_CONFIRMATION_PRICE_DEPTH)
  );
  const event = eventRoot(await getJson(
    config,
    token,
    `/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=${depth}${marketParam}`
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
  const result = { marketId: textId(market.id) };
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

function makeOpportunity(event, phase, kind, quote, settings) {
  const eventId = textId(event?.id);
  const legs = quoteLegs(quote);
  const odds = legs.map((leg) => Number(leg?.odds));
  const liquidity = legs.map((leg) => Number(leg?.liquidity));
  if (legs.length !== 3) return null;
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

function pendingRepriceMode(batch, preliveState) {
  if (!preliveState?.ok) return "blocked";
  if (Number(preliveState.leadMs) > FORCED_PROTECTION_LEAD_MS) return "safe";
  const matchedCount = Math.max(
    Number(batch?.matchedCount || 0),
    Array.isArray(batch?.legs) ? batch.legs.filter((leg) => leg?.matched).length : 0
  );
  const hasPartialExposure = Array.isArray(batch?.legs) &&
    batch.legs.some((leg) => Number(leg?.matchedStake || 0) >= 0.009);
  return matchedCount > 0 || hasPartialExposure ? "force" : "blocked";
}

function repriceEconomicsAllowed(economics, settings, mode, matchedOnly = null) {
  if (!economics) return false;
  if (mode === "force") {
    return Boolean(matchedOnly) && economics.netProfit > matchedOnly.netProfit + 0.009;
  }
  const roi = Number.isFinite(Number(economics.roiRaw)) ? Number(economics.roiRaw) : Number(economics.roi);
  return economics.netProfit > 0 && roi + 1e-9 >= Number(settings?.minRoi || 0);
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
  // A segunda camada é lida apenas para que o motor de proteção conheça a
  // defesa disponível. A ordem nova nunca soma nem consome essa liquidez.
  const selected = ladders.map((levels) => levels.slice(0, ENTRY_EXECUTION_PRICE_DEPTH)[0]);
  const odds = selected.map((level) => level.odds);
  const usable = selected.map((level) => usableL1(level.liquidity));
  const divisor = odds.reduce((sum, odd) => sum + 1 / odd, 0);
  if (!(divisor < 1)) return { ok: false, reason: "as três odds da primeira camada já não formam surebet" };
  if (usable.some((amount) => amount < MIN_STAKE)) {
    return { ok: false, reason: "primeira camada sem folga de liquidez para as três pernas" };
  }

  let budget = requestedBudget;
  for (let index = 0; index < selected.length; index++) {
    budget = Math.min(budget, usable[index] * odds[index] * divisor);
  }
  budget = Math.floor(budget * 100) / 100;
  if (!(budget >= legs.length * MIN_STAKE)) {
    return { ok: false, reason: "primeira camada não comporta as três stakes mínimas" };
  }

  const calculated = [];
  for (let index = 0; index < legs.length; index++) {
    const stake = Math.min(
      Math.floor((budget / (odds[index] * divisor)) * 100) / 100,
      Math.floor(usable[index] * 100) / 100
    );
    if (stake < MIN_STAKE) break;
    const defenseLevel = ladders[index][1] || null;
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
      depthLevels: 1,
      entryLayer: 1,
      defenseLayer: defenseLevel ? 2 : 0,
      defenseOdd: defenseLevel?.odds || 0,
      defenseLiquidity: defenseLevel?.liquidity || 0
    });
  }
  if (calculated.length !== 3) {
    return { ok: false, reason: "primeira camada não comporta as três stakes mínimas" };
  }
  const economics = fixedOrderEconomics(calculated, settings.commission);
  if (!economics || !(economics.netProfit > 0) || economics.roi + 1e-9 < settings.minRoi) {
    return { ok: false, reason: "primeira camada não mantém o ROI líquido mínimo" };
  }

  const liquidityScale = Math.min(1, economics.totalStake / requestedBudget);
  return {
    ok: true,
    legs: calculated,
    totalStake: economics.totalStake,
    requestedBudget: roundMoney(requestedBudget),
    netProfit: economics.netProfit,
    grossProfit: economics.grossProfit,
    roi: economics.roi,
    adjustedForLiquidity: liquidityScale < 0.999999,
    liquidityScale: Math.floor(liquidityScale * 10_000) / 10_000
  };
}

async function readMatchbookHeaderBalance(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const parseBrl = (raw) => {
          const text = String(raw || "").replace(/\u00a0/g, " ").trim();
          let match = text.match(/^R\$\s*([\d.]+),(\d{2})$/i);
          if (match) return Number(match[1].replace(/\./g, "") + "." + match[2]);
          match = text.match(/^R\$\s*([\d,]+)\.(\d{2})$/i);
          if (match) return Number(match[1].replace(/,/g, "") + "." + match[2]);
          return null;
        };
        const candidates = [];
        const parseFromRoot = (root) => {
          if (!root) return;
          for (const element of root.querySelectorAll("*")) {
            if (element.closest?.("#surebet-matchbook-root-host")) continue;
            const text = String(element.textContent || "").replace(/\s+/g, " ").trim();
            if (text.length > 32 || !/^R\$\s*[\d.,]+$/i.test(text)) continue;
            const balance = parseBrl(text);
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
              if (seen.has(node) || node.id === "surebet-matchbook-root-host") continue;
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
    return hit ? { ok: true, balance: hit.balance, via: "cabeçalho Matchbook" } : null;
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
    const result = await mx.fetchBalance(pageUrl, "matchbook");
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
  const paths = ["/account", "/members", "/funds", "/security/session", "/balances"];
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
  return textId(offer?.id || offer?.["offer-id"] || offer?.offerId);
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
  return textId(offer?.["runner-id"] || offer?.runnerId || offer?.runner_id);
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
  const levels = normalizedBackLevels(leg).slice(0, PROTECTION_PRICE_DEPTH);
  const selected = levels.find((level) => level.cumulativeLiquidity + 0.009 >= Number(stake));
  return selected ? selected.odds : Number.NaN;
}

function buildRepricePlans(states, quote) {
  const unresolved = states.filter((state) => state.state !== "matched");
  const invalid = unresolved.find((state) =>
    !state.exactValid || (state.state !== "open" && state.state !== "partial") || !(state.remaining >= 0.009)
  );
  if (invalid) return { ok: false, reason: "oferta restante ausente, cancelada ou inválida" };
  if (!unresolved.length) return { ok: true, unresolved, projections: [], mutations: [] };

  const projections = [];
  const mutations = [];
  for (const state of unresolved) {
    const freshLeg = freshLegForRunner(quote, state.leg.runnerId);
    const levels = normalizedBackLevels(freshLeg).slice(0, PROTECTION_PRICE_DEPTH);
    if (!levels.length) return { ok: false, reason: "uma das pernas está sem liquidez Back visível" };
    const fullLevel = levels.find((level) => level.cumulativeLiquidity + 0.009 >= state.remaining);
    const executable = fullLevel || levels.at(-1);
    if (!(state.currentOdds > 1.01) || !(executable?.odds > 1.01)) {
      return { ok: false, reason: "odd atual inválida para proteção" };
    }
    const newOdds = Math.min(state.currentOdds, executable.odds);
    const plan = {
      state,
      leg: state.leg,
      exact: state.exact,
      currentOdds: state.currentOdds,
      newOdds,
      // O PUT oficial usa `remaining` como valor otimista exato. Não arredonda
      // aqui: uma diferença de milésimos pode gerar Wrong Current Values.
      currentStake: state.remaining,
      newStake: state.remaining,
      fullLiquidity: Boolean(fullLevel)
    };
    projections.push(plan);
    if (newOdds < state.currentOdds - 0.0001) mutations.push(plan);
  }
  return { ok: true, unresolved, projections, mutations };
}

function repriceUpdatesForMode(mode, projections, mutations) {
  return mode === "force" ? projections : mutations;
}

async function maybeAcceptMovedOdd(config, settings, batch, offers, token, inplayInfo = null, snapshot = null) {
  const now = Date.now();
  if (!settings.enabled) return { changed: false, reason: "execução automática desligada" };
  if (!settings.prelive) return { changed: false, reason: "filtro pré-live desligado" };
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
    batch.marketId,
    PROTECTION_PRICE_DEPTH
  ).catch(() => null);
  if (!fresh?.quote) return { changed: false, reason: "mercado atual indisponível para proteção" };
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
  const preliveState = evaluatePreliveState(fresh.event, currentInplay, Date.now());
  const mode = pendingRepriceMode(batch, preliveState);
  if (mode === "blocked") {
    return {
      changed: false,
      reason: preliveState.ok
        ? "cinco minutos finais sem nenhuma exposição casada"
        : preliveState.reason
    };
  }
  if (!(Number(batch.eventStartAt) > 0)) batch.eventStartAt = preliveState.startAt;

  const planned = buildRepricePlans(states, fresh.quote);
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

  const economics = projectedBatchEconomics(states, projections, settings.commission);
  const matchedOnly = matchedOnlyBatchEconomics(states, settings.commission);
  if (!repriceEconomicsAllowed(economics, settings, mode, matchedOnly)) {
    if (mode === "force") {
      const message = "Proteção automática bloqueada: cruzar as odds aumentaria a pior exposição atual";
      const changed = batch.state !== "exposure-needs-action" || batch.lastAction !== message;
      batch.state = "exposure-needs-action";
      batch.lastAction = message;
      return { changed, message };
    }
    const message = economics?.netProfit < 0
      ? `Odd correu · prejuízo projetado R$ ${money(-economics.netProfit)} · aguardando os 5 minutos finais para forçar a proteção`
      : "Odd correu e o ROI mínimo não foi mantido · aguardando os 5 minutos finais para forçar a proteção";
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
  const updates = repriceUpdatesForMode(mode, projections, mutations);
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
  try {
    // Último gate: nunca força após início/live e nunca abre POST substituto.
    const latestSettings = await readSettings(true);
    if (!latestSettings.enabled) return { changed: false, reason: "execução automática desligada" };
    if (!latestSettings.prelive) return { changed: false, reason: "filtro pré-live desligado" };
    const submitState = evaluatePreliveState(fresh.event, currentInplay, Date.now());
    const submitMode = pendingRepriceMode(batch, submitState);
    if (submitMode === "blocked") return { changed: false, reason: submitState.reason };
    if (mode === "force" && submitMode !== "force") {
      return { changed: false, reason: "janela de proteção não confirmada" };
    }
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
    return { changed: true, message, didPut: true };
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
    return { changed: true, message: batch.lastError, didPut: error?.definite === false };
  }
}

async function reconcileBatches(config, settings, batches, offers, bookGuards, token, inplay = new Map()) {
  let changed = false;
  const now = Date.now();
  const snapshot = { offers, inplay, at: now };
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
  if (changed) await chrome.storage.local.set({ surebetBatches: batches, surebetBookGuards: bookGuards });
  return { batches, bookGuards };
}

function attachCreatedOfferIds(legs, body) {
  const created = offerItems(body);
  let attached = 0;
  legs.forEach((leg, index) => {
    let found = created.find((offer) => runnerIdOf(offer) === leg.runnerId);
    if (!found) found = created[index];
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
  return `Matchbook HTTP ${status}${message ? `: ${String(message)}` : ""}`;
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
self.__SUREBET_MATCHBOOK_TEST__ = Object.freeze({
  pageHasMore,
  marketKind,
  extractMarketQuote,
  makeOpportunity,
  validBatch,
  calculateOrder,
  usableL1,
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
  extractBalance,
  executableBalanceForCycle,
  normalizeBookGuards,
  eventPhase,
  parseEventStart,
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
  repriceUpdatesForMode,
  entryFromBatch,
  attachCreatedOfferIds,
  buildReportPayload,
  flushReportOutbox,
  report,
  executableOddForStake,
  normalizeAccountCommission,
  authenticatedAccountInfo,
  readMatchbookAccount
});
