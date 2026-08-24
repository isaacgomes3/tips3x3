const test = require("node:test");
const assert = require("node:assert/strict");

const controlModulePath = require.resolve("../control.js");

function loadFreshControl() {
  delete require.cache[controlModulePath];
  global.self = {};
  require(controlModulePath);
  return global.self.__SBEM_CONTROL__;
}

const control = loadFreshControl();

function lease(mode, fields = {}) {
  return {
    available: true,
    mode,
    allowNewEntries: mode === "active",
    allowProtection: mode === "active" || mode === "drain",
    expiresAt: new Date(Date.now() + 10_000).toISOString(),
    ...fields
  };
}

test("modo active autoriza novas entradas e proteção", () => {
  const active = lease("active");
  assert.equal(control.leaseIsValid(active), true);
  assert.equal(control.allowsNewEntries(active), true);
  assert.equal(control.allowsProtection(active), true);
});

test("modo drain bloqueia entrada nova e mantém proteção pendente", () => {
  const drain = lease("drain");
  assert.equal(control.allowsNewEntries(drain), false);
  assert.equal(control.allowsProtection(drain), true);
  assert.equal(control.shouldProtectPending({ pendingCount: 1, lease: drain }), true);
  assert.equal(control.shouldProtectPending({ pendingCount: 0, lease: drain }), false);
});

test("modo blocked e lease vencida falham fechados", () => {
  const blocked = lease("blocked");
  assert.equal(control.allowsNewEntries(blocked), false);
  assert.equal(control.allowsProtection(blocked), false);

  const expired = lease("active", { expiresAt: new Date(Date.now() - 1).toISOString() });
  assert.equal(control.leaseIsValid(expired), false);
  assert.equal(control.allowsNewEntries(expired), false);
  assert.equal(control.allowsProtection(expired), false);
});

test("modo remoto desconhecido é normalizado para blocked", () => {
  assert.equal(control.normalizeMode("active"), "active");
  assert.equal(control.normalizeMode("drain"), "drain");
  assert.equal(control.normalizeMode("qualquer"), "blocked");
  assert.equal(control.normalizeMode(null), "blocked");
});

test("backlog de auditoria bloqueia POST novo, mas nunca abandona proteção", () => {
  assert.equal(control.auditBacklogBlocks("open_batch", 1), true);
  assert.equal(control.auditBacklogBlocks("open_batch", 0), false);
  assert.equal(control.auditBacklogBlocks("protect_pending", 10), false);
});

test("permit emitido não chega à exchange quando o commit submitted é negado", async () => {
  const storage = {};
  const calls = [];
  let leaseNumber = 0;
  let modeAtCommit = "blocked";
  let deviceRevoked = false;
  let cookieReads = 0;
  global.chrome = {
    runtime: { getManifest: () => ({ version: "1.7.56" }) },
    cookies: {
      getAll: async () => {
        cookieReads++;
        return [{
          name: "tips3x3_session",
          domain: ".tips3x3.com",
          value: "sessao-teste",
          expirationDate: Date.now() / 1_000 + 3_600
        }];
      }
    },
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(
          Object.entries(defaults || {}).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback
          ])
        ),
        set: async (values) => Object.assign(storage, values)
      }
    }
  };
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, options, body });
    const deviceToken = options.headers["X-Extension-Device-Token"];
    if (deviceToken && (deviceToken !== "device-secret" || deviceRevoked)) {
      return {
        ok: false,
        status: 401,
        text: async () => JSON.stringify({
          ok: false,
          error: "Credencial do aparelho inválida ou revogada."
        })
      };
    }
    if (!deviceToken && deviceRevoked && url.endsWith("/lease")) {
      return {
        ok: false,
        status: 401,
        text: async () => JSON.stringify({
          ok: false,
          error: "Sessão revogada"
        })
      };
    }
    if (url.endsWith("/lease")) {
      leaseNumber++;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          leaseId: `lease-${leaseNumber}`,
          mode: "active",
          reason: "Autorizado",
          allowNewEntries: true,
          allowProtection: true,
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 15_000).toISOString(),
          policyRevision: leaseNumber,
          pendingCount: 0,
          deviceToken: leaseNumber === 1 ? "device-secret" : null
        })
      };
    }
    if (url.endsWith("/authorize")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          allowed: true,
          mode: "active",
          reason: "Autorização emitida",
          permit: {
            permitId: "permit-1",
            issuedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + 5_000).toISOString()
          }
        })
      };
    }
    if (url.endsWith("/audit")) {
      const allowed = body.action === "open_batch"
        ? modeAtCommit === "active"
        : modeAtCommit === "active" || modeAtCommit === "drain";
      if (!allowed) {
        return {
          ok: false,
          status: 409,
          text: async () => JSON.stringify({
            ok: false,
            error: "Política alterada para blocked"
          })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true })
      };
    }
    throw new Error(`endpoint inesperado: ${url}`);
  };

  const firstLease = await control.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(firstLease.leaseId, "lease-1");
  assert.equal(calls[0].body.buildHash, "");
  assert.equal(storage.sbblControlDeviceToken, "device-secret");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "https://tips3x3.com");
  assert.equal(calls[0].options.headers.Authorization, "Bearer sessao-teste");
  assert.equal(calls[0].options.headers["X-Extension-Device-Token"], undefined);

  const decision = await control.authorize(
    { panel: "https://tips3x3.com" },
    "open_batch",
    { operationId: "operation-1" },
    { pendingCount: 1, running: true, localEnabled: true }
  );
  assert.equal(decision.allowed, true);
  const secondLeaseCall = calls.find((call, index) => index > 0 && call.url.endsWith("/lease"));
  const authorizeCall = calls.find((call) => call.url.endsWith("/authorize"));
  assert.equal(secondLeaseCall.options.headers["X-Extension-Device-Token"], "device-secret");
  assert.equal(authorizeCall.options.headers["X-Extension-Device-Token"], "device-secret");
  assert.equal(secondLeaseCall.options.headers.Authorization, undefined);
  assert.equal(authorizeCall.options.headers.Authorization, undefined);
  assert.equal(authorizeCall.body.leaseId, "lease-2");
  assert.equal(decision.permit.permitId, "permit-1");

  let exchangeCalls = 0;
  await assert.rejects(
    control.commitAndRun(
      { panel: "https://tips3x3.com" },
      {
        permitId: decision.permit.permitId,
        action: "open_batch",
        operation: { operationId: "operation-1" }
      },
      async () => {
        exchangeCalls++;
        return { ok: true };
      }
    ),
    (error) => error?.code === "MUTATION_COMMIT_FAILED" && error?.status === 409
  );
  assert.equal(exchangeCalls, 0);
  const rejectedCommit = calls.find((call) => call.url.endsWith("/audit"));
  assert.equal(rejectedCommit.body.status, "submitted");
  assert.equal(rejectedCommit.options.headers["X-Extension-Device-Token"], "device-secret");
  assert.equal(rejectedCommit.options.headers.Authorization, undefined);

  // Em drain, o servidor continua aceitando o commit de proteção pendente.
  modeAtCommit = "drain";
  const result = await control.commitAndRun(
    { panel: "https://tips3x3.com" },
    {
      permitId: decision.permit.permitId,
      action: "protect_pending",
      operation: { operationId: "operation-1" }
    },
    async () => {
      exchangeCalls++;
      return "proteção-enviada";
    }
  );
  assert.equal(result, "proteção-enviada");
  assert.equal(exchangeCalls, 1);

  deviceRevoked = true;
  const callsBeforeRevocation = calls.length;
  await assert.rejects(
    control.acquireLease(
      { panel: "https://tips3x3.com" },
      { force: true, pendingCount: 0, running: true, localEnabled: true }
    ),
    (error) => error?.code === "AUTH_REQUIRED" && error?.status === 401
  );
  const revokedCalls = calls.slice(callsBeforeRevocation);
  assert.equal(revokedCalls.length, 2);
  assert.match(revokedCalls[0].url, /\/lease$/);
  assert.equal(revokedCalls[0].options.headers["X-Extension-Device-Token"], "device-secret");
  assert.equal(revokedCalls[0].options.headers.Authorization, undefined);
  assert.match(revokedCalls[1].url, /\/lease$/);
  assert.equal(revokedCalls[1].options.headers["X-Extension-Device-Token"], undefined);
  assert.equal(revokedCalls[1].options.headers.Authorization, "Bearer sessao-teste");
  assert.equal(control.displayState().mode, "blocked");
  assert.equal(control.displayState().available, false);
  assert.equal(storage.sbblControlDeviceToken, "");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "");
  assert.equal(cookieReads, 2);
  assert.equal(calls.every((call) => call.url.startsWith("https://tips3x3.com/api/ext/control/")), true);
});

test("mudança de origem descarta token antigo e faz bootstrap pela sessão Tips3x3", async () => {
  const isolatedControl = loadFreshControl();
  const storage = {
    sbblControlDeviceId: "device-origin-change",
    sbblControlDeviceToken: "token-futgreen-antigo",
    sbblControlDeviceTokenOrigin: "https://futgreen.com.br"
  };
  const calls = [];
  let cookieReads = 0;
  global.chrome = {
    runtime: { getManifest: () => ({ version: "1.7.56" }) },
    cookies: {
      getAll: async () => {
        cookieReads++;
        return [{
          name: "tips3x3_session",
          domain: ".tips3x3.com",
          value: "sessao-migracao",
          expirationDate: Date.now() / 1_000 + 3_600
        }];
      }
    },
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(
          Object.entries(defaults || {}).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback
          ])
        ),
        set: async (values) => Object.assign(storage, values)
      }
    }
  };
  global.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        leaseId: "lease-origin-change",
        mode: "active",
        reason: "Migrado",
        allowNewEntries: true,
        allowProtection: true,
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 15_000).toISOString(),
        policyRevision: 1,
        pendingCount: 0,
        deviceToken: "token-tips3x3-novo"
      })
    };
  };

  const result = await isolatedControl.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );

  assert.equal(result.leaseId, "lease-origin-change");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.headers["X-Extension-Device-Token"], undefined);
  assert.equal(calls[0].options.headers.Authorization, "Bearer sessao-migracao");
  assert.equal(cookieReads, 1);
  assert.equal(storage.sbblControlDeviceToken, "token-tips3x3-novo");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "https://tips3x3.com");
});

test("lease e permit usam a duração do servidor quando os relógios estão desalinhados", async () => {
  const isolatedControl = loadFreshControl();
  const storage = {};
  const serverClockOffsetMs = -120_000;
  global.chrome = {
    runtime: { getManifest: () => ({ version: "1.7.56" }) },
    cookies: {
      getAll: async () => [{
        name: "tips3x3_session",
        domain: ".tips3x3.com",
        value: "sessao-clock-skew",
        expirationDate: Date.now() / 1_000 + 3_600
      }]
    },
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(
          Object.entries(defaults || {}).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback
          ])
        ),
        set: async (values) => Object.assign(storage, values)
      }
    }
  };
  global.fetch = async (url) => {
    const issuedAt = Date.now() + serverClockOffsetMs;
    if (url.endsWith("/lease")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          leaseId: "lease-clock-skew",
          mode: "active",
          reason: "Autorizado",
          allowNewEntries: true,
          allowProtection: true,
          issuedAt: new Date(issuedAt).toISOString(),
          expiresAt: new Date(issuedAt + 15_000).toISOString(),
          policyRevision: 1,
          pendingCount: 0,
          deviceToken: storage.sbblControlDeviceToken ? null : "token-clock-skew"
        })
      };
    }
    if (url.endsWith("/authorize")) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          allowed: true,
          mode: "active",
          reason: "Autorização emitida",
          permit: {
            permitId: "permit-clock-skew",
            issuedAt: new Date(issuedAt).toISOString(),
            expiresAt: new Date(issuedAt + 5_000).toISOString()
          }
        })
      };
    }
    throw new Error(`endpoint inesperado: ${url}`);
  };

  const acquired = await isolatedControl.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(acquired.leaseId, "lease-clock-skew");
  assert.equal(isolatedControl.leaseIsValid(acquired), true);
  assert.ok(acquired.localExpiresAt > Date.now());

  const decision = await isolatedControl.authorize(
    { panel: "https://tips3x3.com" },
    "open_batch",
    { operationId: "operation-clock-skew" },
    { pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(decision.allowed, true);
  assert.equal(decision.permit.permitId, "permit-clock-skew");
  assert.ok(decision.permit.localExpiresAt > Date.now());
});

test("401 de token tenta bootstrap uma vez; outros erros permanecem fail-closed", async () => {
  const isolatedControl = loadFreshControl();
  const storage = {
    sbblControlDeviceId: "device-token-401",
    sbblControlDeviceToken: "token-expirado",
    sbblControlDeviceTokenOrigin: "https://tips3x3.com"
  };
  const calls = [];
  let cookieReads = 0;
  let responseMode = "recover";
  let recoverAttempt = 0;
  global.chrome = {
    runtime: { getManifest: () => ({ version: "1.7.56" }) },
    cookies: {
      getAll: async () => {
        cookieReads++;
        return [{
          name: "tips3x3_session",
          domain: ".tips3x3.com",
          value: "sessao-recuperacao",
          expirationDate: Date.now() / 1_000 + 3_600
        }];
      }
    },
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(
          Object.entries(defaults || {}).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback
          ])
        ),
        set: async (values) => Object.assign(storage, values)
      }
    }
  };
  global.fetch = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body), responseMode });
    if (responseMode === "recover") {
      recoverAttempt++;
      if (recoverAttempt === 1) {
        return {
          ok: false,
          status: 401,
          text: async () => JSON.stringify({ ok: false, error: "Token expirado" })
        };
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          leaseId: "lease-recuperada",
          mode: "active",
          reason: "Recuperado",
          allowNewEntries: true,
          allowProtection: true,
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 15_000).toISOString(),
          policyRevision: 2,
          pendingCount: 0,
          deviceToken: "token-renovado"
        })
      };
    }
    if (responseMode === "always-401") {
      return {
        ok: false,
        status: 401,
        text: async () => JSON.stringify({ ok: false, error: "Não autorizado" })
      };
    }
    return {
      ok: false,
      status: 503,
      text: async () => JSON.stringify({ ok: false, error: "Serviço indisponível" })
    };
  };

  const recovered = await isolatedControl.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(recovered.leaseId, "lease-recuperada");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].options.headers["X-Extension-Device-Token"], "token-expirado");
  assert.equal(calls[0].options.headers.Authorization, undefined);
  assert.equal(calls[1].options.headers["X-Extension-Device-Token"], undefined);
  assert.equal(calls[1].options.headers.Authorization, "Bearer sessao-recuperacao");
  assert.equal(storage.sbblControlDeviceToken, "token-renovado");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "https://tips3x3.com");
  assert.equal(cookieReads, 1);

  Object.assign(storage, {
    sbblControlDeviceToken: "token-401-persistente",
    sbblControlDeviceTokenOrigin: "https://tips3x3.com"
  });
  responseMode = "always-401";
  const callsBeforePersistent401 = calls.length;
  const cookiesBeforePersistent401 = cookieReads;
  await assert.rejects(
    isolatedControl.acquireLease(
      { panel: "https://tips3x3.com" },
      { force: true, pendingCount: 0, running: true, localEnabled: true }
    ),
    (error) => error?.code === "AUTH_REQUIRED" && error?.status === 401
  );
  assert.equal(calls.length - callsBeforePersistent401, 2);
  assert.equal(cookieReads - cookiesBeforePersistent401, 1);
  assert.equal(storage.sbblControlDeviceToken, "");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "");

  Object.assign(storage, {
    sbblControlDeviceToken: "token-erro-503",
    sbblControlDeviceTokenOrigin: "https://tips3x3.com"
  });
  responseMode = "non-401";
  const callsBefore503 = calls.length;
  const cookiesBefore503 = cookieReads;
  await assert.rejects(
    isolatedControl.acquireLease(
      { panel: "https://tips3x3.com" },
      { force: true, pendingCount: 0, running: true, localEnabled: true }
    ),
    (error) => error?.code === "CONTROL_DENIED" && error?.status === 503
  );
  assert.equal(calls.length - callsBefore503, 2);
  assert.equal(cookieReads, cookiesBefore503);
  assert.equal(storage.sbblControlDeviceToken, "token-erro-503");
  assert.equal(storage.sbblControlDeviceTokenOrigin, "https://tips3x3.com");
});

test("502 transitório não apaga lease ativa já autorizada pelo ADM", async () => {
  delete require.cache[controlModulePath];
  global.self = {};
  const storage = {
    sbblControlDeviceId: "3aeffdef-aparelho",
    sbblControlDeviceToken: "token-ativo",
    sbblControlDeviceTokenOrigin: "https://tips3x3.com"
  };
  let leaseCalls = 0;
  global.chrome = {
    runtime: { getManifest: () => ({ version: "1.9.8" }) },
    cookies: { getAll: async () => [] },
    storage: {
      local: {
        get: async (defaults) => Object.fromEntries(
          Object.entries(defaults || {}).map(([key, fallback]) => [
            key,
            Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : fallback
          ])
        ),
        set: async (values) => Object.assign(storage, values)
      }
    }
  };
  global.fetch = async (url) => {
    if (!url.endsWith("/lease")) throw new Error(url);
    leaseCalls += 1;
    if (leaseCalls === 1) {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          ok: true,
          leaseId: "lease-ok",
          mode: "active",
          reason: "Autorizado",
          allowNewEntries: true,
          allowProtection: true,
          issuedAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 15_000).toISOString(),
          policyRevision: 1,
          pendingCount: 0,
          deviceToken: "token-ativo"
        })
      };
    }
    return {
      ok: false,
      status: 502,
      text: async () => "<html>Bad Gateway</html>"
    };
  };
  require(controlModulePath);
  const isolated = global.self.__SBEM_CONTROL__;
  const first = await isolated.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(first.leaseId, "lease-ok");
  assert.equal(first.mode, "active");
  const held = await isolated.acquireLease(
    { panel: "https://tips3x3.com" },
    { force: true, pendingCount: 0, running: true, localEnabled: true }
  );
  assert.equal(held.leaseId, "lease-ok");
  assert.equal(held.mode, "active");
  assert.equal(isolated.displayState().available, true);
  assert.equal(isolated.displayState().mode, "active");
  assert.equal(leaseCalls, 3);
});
