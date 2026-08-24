(function installLucroCertoRemoteControl(global) {
  "use strict";

  const PRODUCT = "lucro-certo-betbra-live";
  const DEVICE_KEY = "lcbControlDeviceId";
  const DEVICE_TOKEN_KEY = "lcbControlDeviceToken";
  const DEVICE_TOKEN_ORIGIN_KEY = "lcbControlDeviceTokenOrigin";
  const DISPLAY_STATE_KEY = "lcbControlLastState";
  const AUDIT_OUTBOX_KEY = "lcbControlAuditOutbox";
  const AUDIT_DEAD_LETTER_KEY = "lcbControlAuditDeadLetters";
  const DEFAULT_TIMEOUT_MS = 4_500;
  const LEASE_EXPIRY_GUARD_MS = 250;
  const AUDIT_OUTBOX_LIMIT = 500;
  const MODES = new Set(["active", "drain", "blocked"]);

  let currentLease = null;
  let deviceIdPromise = null;
  let currentDisplayState = {
    available: false,
    mode: "blocked",
    reason: "Controle remoto ainda não consultado",
    expiresAt: "",
    policyRevision: 0,
    authenticated: false,
    lastCheckedAt: 0
  };
  let auditQueue = Promise.resolve();
  let auditFlushPromise = null;

  class ControlError extends Error {
    constructor(message, code = "CONTROL_UNAVAILABLE", status = 0) {
      super(message);
      this.name = "ControlError";
      this.code = code;
      this.status = status;
    }
  }

  function normalizeMode(value) {
    return MODES.has(value) ? value : "blocked";
  }

  function leaseExpiresAt(lease) {
    if (lease && Object.prototype.hasOwnProperty.call(lease, "localExpiresAt")) {
      const localValue = Number(lease.localExpiresAt);
      return Number.isFinite(localValue) ? localValue : 0;
    }
    const value = Date.parse(String(lease?.expiresAt || ""));
    return Number.isFinite(value) ? value : 0;
  }

  function locallyAnchoredExpiry(value, receivedAt = Date.now()) {
    const issuedAt = Date.parse(String(value?.issuedAt || ""));
    const expiresAt = Date.parse(String(value?.expiresAt || ""));
    const validityWindowMs = expiresAt - issuedAt;
    if (!Number.isFinite(validityWindowMs) || validityWindowMs <= LEASE_EXPIRY_GUARD_MS) {
      return 0;
    }
    // issuedAt e expiresAt vêm do mesmo relógio do servidor. Ancorar apenas a
    // duração ao relógio local evita invalidar uma autorização correta quando
    // o computador e o VPS estão com alguns segundos de diferença.
    return Number(receivedAt) + validityWindowMs;
  }

  function leaseIsValid(lease, now = Date.now()) {
    return Boolean(
      lease &&
      lease.available === true &&
      MODES.has(lease.mode) &&
      leaseExpiresAt(lease) > Number(now) + LEASE_EXPIRY_GUARD_MS
    );
  }

  function allowsNewEntries(lease, now = Date.now()) {
    return leaseIsValid(lease, now) && lease.mode === "active" && lease.allowNewEntries === true;
  }

  function allowsProtection(lease, now = Date.now()) {
    return leaseIsValid(lease, now) &&
      (lease.mode === "active" || lease.mode === "drain") &&
      lease.allowProtection === true;
  }

  function shouldProtectPending({ pendingCount, lease }, now = Date.now()) {
    return Number(pendingCount || 0) > 0 && allowsProtection(lease, now);
  }

  function auditBacklogBlocks(action, pendingCount) {
    return action === "open_batch" && Number(pendingCount || 0) > 0;
  }

  function runtimeVersion() {
    try {
      return String(chrome.runtime.getManifest()?.version || "");
    } catch {
      return "";
    }
  }

  function randomDeviceId() {
    try {
      if (typeof crypto?.randomUUID === "function") return crypto.randomUUID();
    } catch {
      // Usa o fallback abaixo.
    }
    const bytes = new Uint8Array(16);
    try { crypto.getRandomValues(bytes); } catch {
      for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  function ensureDeviceId() {
    if (deviceIdPromise) return deviceIdPromise;
    deviceIdPromise = (async () => {
      const local = await chrome.storage.local.get({ [DEVICE_KEY]: "" });
      const existing = String(local[DEVICE_KEY] || "").trim();
      if (existing) return existing;
      const deviceId = randomDeviceId();
      await chrome.storage.local.set({ [DEVICE_KEY]: deviceId });
      return deviceId;
    })().catch((error) => {
      deviceIdPromise = null;
      throw error;
    });
    return deviceIdPromise;
  }

  async function tipsSessionToken() {
    const cookies = await chrome.cookies.getAll({ name: "tips3x3_session" });
    const candidates = (Array.isArray(cookies) ? cookies : [])
      .filter((cookie) => /(^|\.)tips3x3\.com$/i.test(String(cookie?.domain || "")))
      .filter((cookie) => String(cookie?.value || "").trim())
      .sort((left, right) => Number(right?.expirationDate || 0) - Number(left?.expirationDate || 0));
    const token = String(candidates[0]?.value || "").trim();
    if (!token) {
      throw new ControlError(
        "Entre no Tips3x3 neste navegador para autorizar a extensão",
        "AUTH_REQUIRED",
        401
      );
    }
    return token;
  }

  function controlBase(config) {
    return String(config?.control || `${String(config?.panel || "").replace(/\/$/, "")}/api/ext/control`).replace(/\/$/, "");
  }

  function controlOrigin(config) {
    try {
      return new URL(controlBase(config)).origin;
    } catch {
      throw new ControlError("Origem do controle remoto inválida", "CONTROL_CONFIG_INVALID");
    }
  }

  async function clearStoredDeviceToken() {
    await chrome.storage.local.set({
      [DEVICE_TOKEN_KEY]: "",
      [DEVICE_TOKEN_ORIGIN_KEY]: ""
    });
  }

  async function storeDeviceToken(config, token) {
    const value = String(token || "").trim();
    if (!value) {
      await clearStoredDeviceToken();
      return;
    }
    await chrome.storage.local.set({
      [DEVICE_TOKEN_KEY]: value,
      [DEVICE_TOKEN_ORIGIN_KEY]: controlOrigin(config)
    });
  }

  async function storedDeviceToken(config) {
    const local = await chrome.storage.local.get({
      [DEVICE_TOKEN_KEY]: "",
      [DEVICE_TOKEN_ORIGIN_KEY]: ""
    });
    const token = String(local[DEVICE_TOKEN_KEY] || "").trim();
    if (!token) return "";
    const storedOrigin = String(local[DEVICE_TOKEN_ORIGIN_KEY] || "").trim();
    if (!storedOrigin || storedOrigin !== controlOrigin(config)) {
      await clearStoredDeviceToken();
      return "";
    }
    return token;
  }

  async function controlRequest(config, endpoint, body) {
    const maxAttempts = endpoint === "lease" ? 2 : 1;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const deviceToken = await storedDeviceToken(config);
      let sessionToken = "";
      if (!deviceToken) {
        if (endpoint !== "lease") {
          throw new ControlError(
            "Credencial do aparelho ausente; faça o pareamento pelo Tips3x3",
            "AUTH_REQUIRED",
            401
          );
        }
        sessionToken = await tipsSessionToken();
      }
      const controller = new AbortController();
      const timeoutMs = Math.max(1_000, Number(config?.controlTimeoutMs || DEFAULT_TIMEOUT_MS));
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetch(`${controlBase(config)}/${endpoint}`, {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
            ...(deviceToken ? { "X-Extension-Device-Token": deviceToken } : {})
          },
          cache: "no-store",
          credentials: "omit",
          signal: controller.signal,
          body: JSON.stringify(body)
        });
        const text = await response.text();
        let payload = null;
        try { payload = text ? JSON.parse(text) : {}; } catch { payload = null; }
        if (!response.ok || !payload?.ok) {
          if (response.status === 401 && deviceToken) {
            await clearStoredDeviceToken();
            if (endpoint === "lease" && attempt === 0) continue;
          }
          const message = String(payload?.error || `Controle remoto HTTP ${response.status}`);
          throw new ControlError(message, response.status === 401 ? "AUTH_REQUIRED" : "CONTROL_DENIED", response.status);
        }
        return payload;
      } catch (error) {
        if (error instanceof ControlError) throw error;
        const reason = error?.name === "AbortError" ? "tempo limite" : String(error?.message || error);
        throw new ControlError(`Controle remoto indisponível: ${reason}`);
      } finally {
        clearTimeout(timeout);
      }
    }
    throw new ControlError("Pareamento remoto não concluído", "AUTH_REQUIRED", 401);
  }

  async function persistDisplayState() {
    try {
      await chrome.storage.local.set({ [DISPLAY_STATE_KEY]: { ...currentDisplayState } });
    } catch {
      // Estado visual não participa da autorização.
    }
  }

  function displayState() {
    return { ...currentDisplayState };
  }

  function markUnavailable(error) {
    currentLease = null;
    currentDisplayState = {
      ...currentDisplayState,
      available: false,
      mode: "blocked",
      reason: String(error?.message || error || "Controle remoto indisponível"),
      expiresAt: "",
      authenticated: error?.code !== "AUTH_REQUIRED",
      lastCheckedAt: Date.now()
    };
    void persistDisplayState();
  }

  async function acquireLease(config, context = {}) {
    if (context.force !== true && leaseIsValid(currentLease)) {
      return { ...currentLease };
    }
    const deviceId = await ensureDeviceId();
    try {
      const payload = await controlRequest(config, "lease", {
        product: PRODUCT,
        deviceId,
        version: runtimeVersion(),
        pendingCount: Math.max(0, Math.floor(Number(context.pendingCount) || 0)),
        running: Boolean(context.running),
        localEnabled: Boolean(context.localEnabled)
      });
      const mode = normalizeMode(payload.mode);
      const issuedDeviceToken = String(payload.deviceToken || "").trim();
      if (issuedDeviceToken) {
        await storeDeviceToken(config, issuedDeviceToken);
      }
      const deviceToken = issuedDeviceToken || await storedDeviceToken(config);
      if (!deviceToken) {
        throw new ControlError("Credencial do aparelho não foi emitida", "DEVICE_CREDENTIAL_MISSING");
      }
      const lease = {
        available: true,
        deviceId,
        product: PRODUCT,
        version: runtimeVersion(),
        leaseId: String(payload.leaseId || ""),
        mode,
        reason: String(payload.reason || ""),
        allowNewEntries: payload.allowNewEntries === true && mode === "active",
        allowProtection: payload.allowProtection === true && (mode === "active" || mode === "drain"),
        issuedAt: String(payload.issuedAt || ""),
        expiresAt: String(payload.expiresAt || ""),
        localExpiresAt: locallyAnchoredExpiry(payload),
        policyRevision: Number(payload.policyRevision || 0),
        pendingCount: Math.max(0, Math.floor(Number(payload.pendingCount) || 0))
      };
      if (!lease.leaseId || !leaseIsValid(lease)) {
        throw new ControlError("Lease remota ausente ou vencida", "LEASE_INVALID");
      }
      currentLease = lease;
      currentDisplayState = {
        available: true,
        mode: lease.mode,
        reason: lease.reason,
        expiresAt: lease.expiresAt,
        policyRevision: lease.policyRevision,
        authenticated: true,
        lastCheckedAt: Date.now()
      };
      await persistDisplayState();
      void flushAudit(config);
      return { ...lease };
    } catch (error) {
      markUnavailable(error);
      throw error;
    }
  }

  async function authorize(config, action, operation, context = {}) {
    const auditState = await flushAudit(config);
    if (auditBacklogBlocks(action, auditState?.pending)) {
      throw new ControlError(
        "Auditoria anterior ainda não foi confirmada pelo servidor",
        "AUDIT_PENDING"
      );
    }
    const lease = context.reuseCurrentLease === true && leaseIsValid(currentLease)
      ? { ...currentLease }
      : await acquireLease(config, { ...context, force: true });
    const capabilityAllowed = action === "open_batch"
      ? allowsNewEntries(lease)
      : action === "protect_pending" && allowsProtection(lease);
    if (!capabilityAllowed) {
      return {
        allowed: false,
        mode: lease.mode,
        reason: lease.reason || "Ação bloqueada pelo controle remoto",
        permit: null,
        lease
      };
    }
    const payload = await controlRequest(config, "authorize", {
      product: PRODUCT,
      deviceId: lease.deviceId,
      version: runtimeVersion(),
      leaseId: lease.leaseId,
      action,
      operation
    });
    const mode = normalizeMode(payload.mode);
    const permit = payload.permit || null;
    const anchoredPermitExpiresAt = locallyAnchoredExpiry(permit);
    const absolutePermitExpiresAt = Date.parse(String(permit?.expiresAt || ""));
    const permitExpiresAt = anchoredPermitExpiresAt || absolutePermitExpiresAt;
    const allowed = payload.allowed === true && permit?.permitId &&
      Number.isFinite(permitExpiresAt) && permitExpiresAt > Date.now() + LEASE_EXPIRY_GUARD_MS;
    return {
      allowed: Boolean(allowed),
      mode,
      reason: String(payload.reason || (allowed ? "Autorizado" : "Bloqueado")),
      permit: allowed ? { ...permit, localExpiresAt: permitExpiresAt } : null,
      lease
    };
  }

  async function commitMutation(config, event) {
    if (!event?.permitId || !event?.operation?.operationId) {
      throw new ControlError(
        "Commit da mutação sem permitId ou operationId",
        "MUTATION_COMMIT_INVALID"
      );
    }
    if (event.action !== "open_batch" && event.action !== "protect_pending") {
      throw new ControlError("Ação de mutação inválida", "MUTATION_COMMIT_INVALID");
    }
    const deviceId = await ensureDeviceId();
    try {
      return await controlRequest(config, "audit", {
        product: PRODUCT,
        deviceId,
        permitId: event.permitId,
        action: event.action,
        status: "submitted",
        operation: event.operation
      });
    } catch (error) {
      throw new ControlError(
        `Commit da mutação recusado: ${String(error?.message || error)}`,
        "MUTATION_COMMIT_FAILED",
        Number(error?.status || 0)
      );
    }
  }

  async function commitAndRun(config, event, mutation) {
    await commitMutation(config, event);
    return mutation();
  }

  function withAuditLock(task) {
    const next = auditQueue.catch(() => undefined).then(task);
    auditQueue = next.catch(() => undefined);
    return next;
  }

  async function queueAudit(config, event) {
    if (!event?.permitId) return { queued: false, reason: "permitId ausente" };
    const deviceId = await ensureDeviceId();
    await withAuditLock(async () => {
      const local = await chrome.storage.local.get({ [AUDIT_OUTBOX_KEY]: [] });
      const outbox = Array.isArray(local[AUDIT_OUTBOX_KEY]) ? local[AUDIT_OUTBOX_KEY].slice() : [];
      outbox.push({
        id: randomDeviceId(),
        createdAt: Date.now(),
        attempts: 0,
        body: {
          product: PRODUCT,
          deviceId,
          permitId: event?.permitId || null,
          action: event?.action,
          status: event?.status,
          operation: event?.operation
        }
      });
      await chrome.storage.local.set({
        [AUDIT_OUTBOX_KEY]: outbox.slice(-AUDIT_OUTBOX_LIMIT)
      });
    });
    void flushAudit(config);
    return { queued: true };
  }

  async function flushAudit(config) {
    if (auditFlushPromise) return auditFlushPromise;
    auditFlushPromise = withAuditLock(async () => {
      const local = await chrome.storage.local.get({ [AUDIT_OUTBOX_KEY]: [] });
      const outbox = Array.isArray(local[AUDIT_OUTBOX_KEY]) ? local[AUDIT_OUTBOX_KEY].slice() : [];
      let changed = false;
      while (outbox.length) {
        const item = outbox[0];
        try {
          await controlRequest(config, "audit", item.body);
          outbox.shift();
          changed = true;
        } catch (error) {
          if (error?.status === 400 || error?.status === 409) {
            const deadLocal = await chrome.storage.local.get({ [AUDIT_DEAD_LETTER_KEY]: [] });
            const dead = Array.isArray(deadLocal[AUDIT_DEAD_LETTER_KEY])
              ? deadLocal[AUDIT_DEAD_LETTER_KEY].slice()
              : [];
            dead.push({
              ...item,
              rejectedAt: Date.now(),
              error: String(error?.message || error)
            });
            await chrome.storage.local.set({
              [AUDIT_DEAD_LETTER_KEY]: dead.slice(-100)
            });
            outbox.shift();
            changed = true;
            continue;
          }
          item.attempts = Number(item.attempts || 0) + 1;
          item.lastAttemptAt = Date.now();
          changed = true;
          break;
        }
      }
      if (changed) await chrome.storage.local.set({ [AUDIT_OUTBOX_KEY]: outbox });
      return { pending: outbox.length };
    }).finally(() => {
      auditFlushPromise = null;
    });
    return auditFlushPromise;
  }

  global.__LCB_CONTROL__ = Object.freeze({
    PRODUCT,
    ControlError,
    normalizeMode,
    leaseIsValid,
    allowsNewEntries,
    allowsProtection,
    shouldProtectPending,
    auditBacklogBlocks,
    ensureDeviceId,
    acquireLease,
    authorize,
    commitMutation,
    commitAndRun,
    queueAudit,
    flushAudit,
    displayState,
    request: controlRequest
  });
})(typeof self !== "undefined" ? self : globalThis);
