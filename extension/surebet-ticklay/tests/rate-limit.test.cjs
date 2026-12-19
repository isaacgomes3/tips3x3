const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");

global.self = global;
require(path.join(root, "worker.js"));

const worker = global.__SUREBET_TICKLAY_TEST__;
const ticklayConfig = {
  ticklay: true,
  api: "https://ticklay.com/api/ticklay",
  exchangeApi: "https://exchange-api.ticklay.com/api"
};

function source(relativePath) {
  return fs.readFileSync(path.join(root, relativePath), "utf8");
}

function httpError(status, retryAfterMs = 0, retryAfter = "") {
  const error = new Error(`Ticklay HTTP ${status}`);
  error.status = status;
  error.retryAfterMs = retryAfterMs;
  error.retryAfter = retryAfter;
  return error;
}

function queueQuote() {
  return {
    marketId: "market-1",
    home: { odds: 3.3, liquidity: 10, runnerId: "home" },
    draw: { odds: 3.4, liquidity: 10, runnerId: "draw" },
    away: { odds: 3.5, liquidity: 10, runnerId: "away" }
  };
}

test("Retry-After em segundos ou data HTTP vira espera em milissegundos", () => {
  assert.equal(worker.parseRetryAfterMs("2"), 2_000);
  assert.equal(worker.parseRetryAfterMs("0"), 0);
  assert.equal(worker.parseRetryAfterMs(""), 0);
  const now = Date.parse("2026-12-19T08:00:00.000Z");
  assert.equal(worker.parseRetryAfterMs("Sat, 19 Dec 2026 08:00:03 GMT", now), 3_000);
});

test("getJson repete 429, respeita Retry-After e só então devolve o book", async () => {
  worker.resetTicklayRateLimit();
  const waits = [];
  let calls = 0;
  const body = await worker.getJson(ticklayConfig, "", "/events/evt-1?priceDepth=1&marketIds=m1", {
    pageRequest: async () => {
      throw new Error("cotação Ticklay não pode sair pela aba");
    },
    directRequest: async (url) => {
      calls += 1;
      assert.match(url, /^https:\/\/exchange-api\.ticklay\.com\/api\/events\/evt-1/);
      if (calls === 1) throw httpError(429, 1_500, "1.5");
      return { status: 200, body: { id: "evt-1", markets: [] } };
    },
    delay: async (ms) => { waits.push(ms); },
    now: () => 1_000
  });

  assert.equal(calls, 2);
  assert.deepEqual(waits, [1_500]);
  assert.equal(body.id, "evt-1");
  assert.equal(worker.ticklayRateLimitActiveNow(1_000), true);
  worker.resetTicklayRateLimit();
});

test("getJson usa backoff quando o 429 não traz Retry-After", async () => {
  worker.resetTicklayRateLimit();
  const waits = [];
  let calls = 0;
  await assert.rejects(
    () => worker.getJson(ticklayConfig, "", "/events/evt-2?priceDepth=1&marketIds=m2", {
      pageRequest: async () => {
        throw new Error("cotação Ticklay não pode sair pela aba");
      },
      directRequest: async (url) => {
        calls += 1;
        assert.match(url, /^https:\/\/exchange-api\.ticklay\.com\/api\/events\/evt-2/);
        throw httpError(429);
      },
      delay: async (ms) => { waits.push(ms); },
      now: () => 5_000
    }),
    /Ticklay HTTP 429/
  );

  assert.equal(calls, 3);
  assert.deepEqual(waits, [1_000, 2_000]);
  worker.resetTicklayRateLimit();
});

test("erro que não é 429 continua com uma única repetição curta", async () => {
  worker.resetTicklayRateLimit();
  const waits = [];
  let calls = 0;
  await assert.rejects(
    () => worker.getJson(ticklayConfig, "", "/events/evt-3", {
      pageRequest: async () => {
        throw new Error("cotação Ticklay não pode sair pela aba");
      },
      directRequest: async (url) => {
        calls += 1;
        assert.match(url, /^https:\/\/exchange-api\.ticklay\.com\/api\/events\/evt-3/);
        throw httpError(503);
      },
      delay: async (ms) => { waits.push(ms); }
    }),
    /Ticklay HTTP 503/
  );
  assert.equal(calls, 2);
  assert.deepEqual(waits, [250]);
});

test("429 reduz a concorrência e o intervalo; ciclo limpo devolve o ritmo normal", async () => {
  worker.resetTicklayRateLimit();
  assert.equal(worker.currentBookConcurrency(10_000), 6);
  assert.equal(worker.rateLimitedScanDelay(250, 10_000), 250);

  worker.noteTicklayRateLimit(httpError(429, 4_000), 10_000);
  assert.equal(worker.currentBookConcurrency(10_000), 2);
  assert.equal(worker.rateLimitedScanDelay(250, 10_000), 4_000);

  worker.noteCycleRateLimit(0, 12_000);
  assert.equal(worker.currentBookConcurrency(12_000), 2);

  worker.noteCycleRateLimit(0, 14_000);
  assert.equal(worker.currentBookConcurrency(14_000), 6);
  assert.equal(worker.rateLimitedScanDelay(250, 14_000), 250);
  worker.resetTicklayRateLimit();
});

test("leitura simultânea cai para 2 books enquanto o 429 estiver ativo", async () => {
  worker.resetTicklayRateLimit();
  worker.noteTicklayRateLimit(httpError(429, 5_000), Date.now());
  let inFlight = 0;
  let maxInFlight = 0;
  const selected = ["a", "b", "c", "d"].map((id) => ({
    event: {
      id,
      name: `Evento ${id}`,
      status: "open",
      start: new Date(Date.now() + 60 * 60_000).toISOString()
    },
    phase: { kind: "prelive" },
    marketIdHint: `mercado-${id}`
  }));

  await worker.readSelectedBooks({}, "", selected, "match-odds", {
    getFreshMarketQuote: async (_config, _token, eventId) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 30));
      inFlight -= 1;
      return {
        event: selected.find((item) => item.event.id === eventId).event,
        quote: queueQuote()
      };
    }
  });

  assert.equal(maxInFlight, 2);
  worker.resetTicklayRateLimit();
});

test("status do ciclo conta books falhos e http429 e o sucesso não apaga o diagnóstico", () => {
  const stats = worker.summarizeBookReads([
    { quote: queueQuote(), readError: "" },
    { quote: null, readError: "Ticklay HTTP 429 [endpoint /events/a]" },
    { quote: null, readError: "Ticklay HTTP 429 [endpoint /events/b]" },
    { quote: null, readError: "" }
  ]);
  assert.deepEqual(stats, { booksFailed: 3, http429: 2 });
  assert.equal(worker.successScanLastError(2), "Ticklay HTTP 429 em 2 leitura(s)");
  assert.equal(worker.successScanLastError(0), "");

  const workerSource = source("worker.js");
  const panel = source(path.join("content", "panel.js"));
  assert.match(workerSource, /successScanLastError\(cycle429\)/);
  assert.match(workerSource, /booksFailed: readStats\.booksFailed/);
  assert.match(workerSource, /http429: cycle429/);
  assert.match(workerSource, /noteCycleRateLimit\(cycle429\)/);
  assert.match(workerSource, /rateLimitedScanDelay\(nextTriageDelayMs/);
  assert.match(panel, /falhos \$\{booksFailed\} · http429 \$\{http429\} · fonte \$\{quoteSource\}/);
  assert.match(workerSource, /quoteSource: "exchange-api"/);
  assert.match(workerSource, /function roiMeetsEntryFloor\(roi\) \{\s*return Number\(roi\) > 0;/);
  assert.match(workerSource, /const MIN_STAKE = 1; \/\/ USD/);
});

test("conta autenticada continua na aba e catálogo não cai no site", async () => {
  let pageCalls = 0;
  let directCalls = 0;
  const account = await worker.getJson(ticklayConfig, "", "/account", {
    pageRequest: async (url) => {
      pageCalls += 1;
      assert.equal(url, "https://ticklay.com/api/ticklay/account");
      return { status: 200, body: { id: "acc-1" } };
    },
    directRequest: async () => {
      throw new Error("conta Ticklay continua na aba logada");
    }
  });
  assert.equal(account.id, "acc-1");
  assert.equal(pageCalls, 1);

  const catalog = await worker.getJson(ticklayConfig, "", "/events?offset=0", {
    pageRequest: async () => {
      throw new Error("catálogo Ticklay não pode sair pela aba");
    },
    directRequest: async (url) => {
      directCalls += 1;
      assert.equal(url, "https://exchange-api.ticklay.com/api/events?offset=0");
      return { status: 200, body: { events: [{ id: "evt-1" }] } };
    }
  });
  assert.equal(catalog.events[0].id, "evt-1");
  assert.equal(directCalls, 1);
});
