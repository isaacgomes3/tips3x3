const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

global.self = global;
require(path.join(root, "worker.js"));

const worker = global.__SUREBET_TICKLAY_TEST__;

async function withInjectedFrame(task) {
  const previousChrome = global.chrome;
  const previousFetch = global.fetch;
  const previousNow = Date.now;
  const fixedNow = 1_800_000_000_000;
  const requests = [];
  let fetchCalls = 0;

  Date.now = () => fixedNow;
  global.fetch = async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => "{}"
    };
  };
  global.chrome = {
    scripting: {
      executeScript: async (request) => {
        requests.push(request);
        return [{ result: await request.func(...request.args) }];
      }
    }
  };

  try {
    await task({
      fixedNow,
      requests,
      fetchCalls: () => fetchCalls
    });
  } finally {
    Date.now = previousNow;
    if (previousChrome === undefined) delete global.chrome;
    else global.chrome = previousChrome;
    if (previousFetch === undefined) delete global.fetch;
    else global.fetch = previousFetch;
  }
}

test("frame bloqueia notAfter exatamente no limite sem chamar fetch", async () => {
  await withInjectedFrame(async ({ fixedNow, requests, fetchCalls }) => {
    const result = await worker.executePageRequestInFrame(
      { tabId: 7, frameId: 9 },
      "https://exchange.test/offers",
      "POST",
      '{"offers":[]}',
      { notAfter: fixedNow }
    );

    assert.deepEqual(result, {
      reached: true,
      blocked: true,
      error: "Mutação bloqueada após o limite operacional"
    });
    assert.equal(fetchCalls(), 0);
    assert.equal(requests.length, 1);
    assert.deepEqual(requests[0].target, { tabId: 7, frameIds: [9] });
    assert.equal(requests[0].world, "MAIN");
    assert.equal(requests[0].args[5], fixedNow);
  });
});

test("frame bloqueia notBefore antes da janela sem chamar fetch", async () => {
  await withInjectedFrame(async ({ fixedNow, requests, fetchCalls }) => {
    const result = await worker.executePageRequestInFrame(
      { tabId: 11, frameId: 3 },
      "https://exchange.test/offers/1",
      "PUT",
      '{"offers":[{"id":"1"}]}',
      { notBefore: fixedNow + 1 }
    );

    assert.deepEqual(result, {
      reached: true,
      blocked: true,
      error: "Mutação bloqueada antes da janela operacional"
    });
    assert.equal(fetchCalls(), 0);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].args[4], fixedNow + 1);
  });
});

test("pageRequest classifica bloqueio de janela como falha definitiva antes do POST", async () => {
  await withInjectedFrame(async ({ fixedNow, fetchCalls }) => {
    await assert.rejects(
      worker.pageRequest(
        "https://exchange.test/offers",
        {
          method: "POST",
          body: '{"offers":[]}',
          executionFrame: { tabId: 17, frameId: 4 },
          dispatchWindow: { notAfter: fixedNow }
        }
      ),
      (error) => {
        assert.equal(error.definite, true);
        assert.equal(error.dispatchBlocked, true);
        assert.match(error.message, /limite operacional/);
        return true;
      }
    );
    assert.equal(fetchCalls(), 0);
  });
});

test("alarme conclui a correção antes de disparar outbox e scan", async () => {
  const events = [];
  let releaseCorrection;
  let correctionStarted;
  const started = new Promise((resolve) => { correctionStarted = resolve; });
  const correctionGate = new Promise((resolve) => { releaseCorrection = resolve; });

  const cycle = worker.runFallbackAlarmCycle(
    { appName: "Teste" },
    {
      runCorrectionEngine: async (_config, trigger) => {
        assert.equal(trigger, "alarme prioritário");
        events.push("correction:start");
        correctionStarted();
        await correctionGate;
        events.push("correction:end");
      },
      drainReconciliationEffectOutbox: async () => {
        events.push("outbox");
      },
      scan: async (_config, trigger) => {
        assert.equal(trigger, "alarme");
        events.push("scan");
        return "scan-finished";
      }
    }
  );

  await started;
  assert.deepEqual(events, ["correction:start"]);
  releaseCorrection();

  assert.equal(await cycle, "scan-finished");
  await Promise.resolve();
  assert.deepEqual(events, [
    "correction:start",
    "correction:end",
    "outbox",
    "scan"
  ]);
});

test("recuperação da outbox invalida o painel mesmo com execução automática desligada", async () => {
  const statusUpdates = [];
  const result = await worker.drainReconciliationEffectsAndInvalidate(
    { appName: "Teste" },
    {
      drainReconciliationEffectOutbox: async () => ({ completed: 1, pending: 0 }),
      readBatches: async () => ({}),
      setStatus: async (patch) => statusUpdates.push(patch),
      now: () => 123_456
    }
  );

  assert.deepEqual(result, { completed: 1, pending: 0 });
  assert.deepEqual(statusUpdates, [{ pending: 0, operationsUpdatedAt: 123_456 }]);

  await worker.drainReconciliationEffectsAndInvalidate(
    { appName: "Teste" },
    {
      drainReconciliationEffectOutbox: async () => ({ completed: 0, pending: 0 }),
      readBatches: async () => {
        throw new Error("não deveria reler lotes sem efeito concluído");
      },
      setStatus: async (patch) => statusUpdates.push(patch)
    }
  );
  assert.equal(statusUpdates.length, 1);
});
