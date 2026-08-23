const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const workspace = path.resolve(__dirname, "..", "..", "..");
const engineRoot = path.join(workspace, "extension", "bolsa-manual-1.14.0");
const read = (relative) => fs.readFileSync(path.join(engineRoot, relative), "utf8");

function loadGlobal(relative, key) {
  const context = vm.createContext({
    URL,
    fetch: async () => {
      throw new Error("fetch não esperado no teste unitário");
    },
  });
  context.self = context;
  context.window = context;
  vm.runInContext(read(relative), context);
  return context[key];
}

function extractFunctionBefore(source, name, nextName) {
  const start = source.indexOf(`async function ${name}(`);
  const end = source.indexOf(`async function ${nextName}(`, start + 1);
  assert.notEqual(start, -1, `${name} não encontrada`);
  assert.notEqual(end, -1, `${nextName} não encontrada após ${name}`);
  return source.slice(start, end).trim();
}

test("meta fixa e hedge residual preservam a matemática Lay→Back", () => {
  const math = loadGlobal("content/trade-math.js", "__BA_TRADE_MATH__");
  assert.equal(math.targetBackFromLay(7.2, 1), 7.8);
  assert.equal(math.overStopAtTotal(3.5), 3);
  assert.equal(math.overStopAtTotal(4.5), 4);
  assert.equal(math.overStopAtTotal(0.5), null);
  assert.equal(math.residualBackStake(40, 15, 5), 5);
  assert.equal(math.residualBackStake(40, 50, 5), 0);
});

test("classifica Lay correspondido mesmo fora da lista aberta", () => {
  const mx = loadGlobal("content/mexchange.js", "__BA_MEXCHANGE__");
  assert.equal(
    mx.classifyOffer({
      id: "197425",
      status: "correspondida",
      remaining: 0,
      stake: 18.38,
      sizeMatched: 18.38,
    }),
    "matched",
  );
  assert.equal(
    mx.classifyOffer({
      id: "197425",
      status: "matched",
      remaining: 18.38,
      stake: 18.38,
      sizeMatched: 18.38,
    }),
    "matched",
  );
  assert.equal(
    mx.classifyOffer({
      id: "10",
      status: "open",
      remaining: 18.38,
      stake: 18.38,
    }),
    "open",
  );
  const bolsa = read("content/bolsa.js");
  assert.match(bolsa, /function remoteApiOffer\(/);
  assert.match(bolsa, /lookupOfferById\(tracked\.offerId\)/);
  assert.match(bolsa, /BA_API_OFFER/);
  assert.match(read("background.js"), /async function getOfferForTab\(/);
});

test("saldo aceita R$ antes ou depois do valor", () => {
  const mx = loadGlobal("content/mexchange.js", "__BA_MEXCHANGE__");
  for (const value of [
    "R$ 1.234,56",
    "1.234,56 R$",
    "R$ 1,234.56",
    "1,234.56 R$",
  ]) {
    assert.equal(mx.extractBalanceInfo({ availableBalance: value }).balance, 1234.56);
  }
  assert.equal(
    mx.extractBalanceInfo({
      availableBalance: "Gabycamposm7 104,47 R$ 45 Pontos",
    }).balance,
    104.47,
  );
  assert.equal(
    mx.extractBalanceInfo({
      availableBalance: "Gabycamposm7104,47 R$ 45 Pontos",
    }),
    null,
  );
  const header = {
    textContent: "Gabycamposm7 104,47 R$ 45 Pontos",
    getAttribute: () => "",
  };
  const root = {
    querySelectorAll: () => [header],
    innerText: "Gabycamposm7 104,47 R$ 45 Pontos",
  };
  assert.equal(mx.scrapeBalanceFromDom({ body: root }).balance, 104.47);
  assert.equal(mx.siteKind("https://betespecial.bet.br/b"), "betespecial");
  assert.equal(
    mx.apiBase("https://betespecial.bet.br/b"),
    "https://mexchange-api.betespecial.bet.br/api",
  );
});

test("stop adverso tem prioridade e nunca é registrado como green", () => {
  const source = read("content/bolsa.js");
  assert.match(source, /previous\.count\s*=\s*Number\(previous\.count/);
  assert.match(source, /now\s*-\s*Number\(previous\.at\s*\|\|\s*0\)\s*<\s*1000/);
  assert.match(source, /if \(STATE\.openPosition\.adverseStopPending\)[\s\S]{0,180}tryForcedOverExit/);
  assert.match(source, /allowNegativePnl:\s*true/);
  assert.match(source, /forcedExit\s*\?\s*"forced-exit"\s*:\s*"green"/);
  assert.match(source, /OVER SEM MARGEM DE SAÍDA/);
});

test("admissão e envio impõem uma única operação global", () => {
  const background = read("background.js");
  assert.match(
    background,
    /if\s*\(\s*_entryAdmissionOperationId\s*\|\|\s*_orderMutationLock\?\.side\s*===\s*"lay"\s*\)[\s\S]{0,360}busy:\s*true/,
  );
  assert.match(
    background,
    /_entryAdmissionOperationId\s*=\s*requestedOperationId;[\s\S]{0,140}handleTips3x3AutoEntryUnlocked/,
  );
  assert.match(background, /function acquireOrderMutation\(/);
  assert.match(background, /async function ensureSingleOperationEntry\(/);
  assert.match(
    background,
    /const mutationToken = acquireOrderMutation\([\s\S]{0,900}ensureSingleOperationEntry\(operation\)/,
  );
  assert.match(background, /operationId:\s*operation\.operationId,[\s\S]{0,80}phase:\s*"active"/);
});

test("duas admissões concorrentes deixam apenas um Lay alcançar o executor", async () => {
  const background = read("background.js");
  const admission = extractFunctionBefore(
    background,
    "handleTips3x3AutoEntry",
    "handleTips3x3AutoEntryUnlocked",
  );
  const context = vm.createContext({});
  vm.runInContext(
    `
      let _entryAdmissionOperationId = "";
      let _orderMutationLock = null;
      const EXTENSION_CONTROL_PRODUCT = "tips3x3-test";
      let executorCalls = 0;
      let releaseFirst;
      const firstLayPending = new Promise((resolve) => {
        releaseFirst = resolve;
      });
      async function handleTips3x3AutoEntryUnlocked(payload) {
        executorCalls += 1;
        await firstLayPending;
        return { ok: true, operationId: payload.operationId };
      }
      ${admission}
      globalThis.__admissionTest = {
        enter: handleTips3x3AutoEntry,
        releaseFirst,
        executorCalls: () => executorCalls,
      };
    `,
    context,
  );

  const first = context.__admissionTest.enter({
    eventId: "match-a",
    score: "3-3",
    operationId: "lay-a",
  });
  assert.equal(context.__admissionTest.executorCalls(), 1);

  const second = await context.__admissionTest.enter({
    eventId: "match-b",
    score: "Over 3.5",
    operationId: "lay-b",
  });
  assert.equal(second.ok, false);
  assert.equal(second.busy, true);
  assert.equal(second.activeOperationId, "lay-a");
  assert.equal(context.__admissionTest.executorCalls(), 1);

  context.__admissionTest.releaseFirst();
  const accepted = await first;
  assert.equal(accepted.ok, true);
  assert.equal(accepted.operationId, "lay-a");
  assert.equal(context.__admissionTest.executorCalls(), 1);
});

test("mutex de mutação admite uma única ordem até o proprietário liberar", () => {
  const background = read("background.js");
  const start = background.indexOf("let _orderMutationLock = null;");
  const end = background.indexOf(
    "async function ensureSingleOperationEntry(",
    start,
  );
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const source = background.slice(start, end);
  const context = vm.createContext({ crypto });
  vm.runInContext(
    `${source}\n` +
      `globalThis.__mutex = { acquireOrderMutation, releaseOrderMutation, current: () => _orderMutationLock };`,
    context,
  );

  const first = context.__mutex.acquireOrderMutation("operation-a", "lay");
  assert.ok(first);
  assert.equal(
    context.__mutex.acquireOrderMutation("operation-b", "lay"),
    null,
  );
  assert.equal(context.__mutex.current().operationId, "operation-a");
  context.__mutex.releaseOrderMutation("outro-token");
  assert.equal(context.__mutex.current().operationId, "operation-a");
  context.__mutex.releaseOrderMutation(first);
  assert.equal(context.__mutex.current(), null);
  assert.ok(context.__mutex.acquireOrderMutation("operation-b", "lay"));
});

test("controle ADM falha fechado e confirma a auditoria antes da mutação", () => {
  const background = read("background.js");
  assert.match(background, /const controller = new AbortController\(\)/);
  assert.match(background, /const ok = response\.ok && data\?\.ok === true/);
  assert.match(
    background,
    /response\.status === 401 && identity\.deviceToken[\s\S]{0,180}remove\(CONTROL_TOKEN_KEY\)/,
  );
  assert.match(
    background,
    /async function postControlAuditItem\([\s\S]{0,500}return result;/,
  );
  assert.match(
    background,
    /action === "open_batch" && \(await hasPendingControlAudit\(\)\)/,
  );
  assert.match(
    background,
    /status: "submitted"[\s\S]{0,260}if \(!submitted\.ok\)/,
  );
});

test("interruptor desligado não captura entrada nem deixa trava fantasma", () => {
  const background = read("background.js");
  assert.match(
    background,
    /const localConfig = await chrome\.storage\.sync\.get\(\{ enabled: false \}\)/,
  );
  assert.match(
    background,
    /if \(!localEnabled\) return;[\s\S]{0,180}lease\?\.mode !== "active"/,
  );
  assert.match(
    background,
    /if \(res\?\.manual\) \{[\s\S]{0,140}clearTradeLock\(operationId\)/,
  );
  assert.match(
    background,
    /if \(entryRes\?\.manual\) \{[\s\S]{0,180}ackExtSignal\(origin, signal\.id, "failed", "EXTENSÃO DESLIGADA"\)/,
  );
});

test("builds isolam os hosts e carregam o HUD antes do executor", () => {
  const variants = [
    ["tips3x3-layback-betbra", "betbra", "betespecial"],
    ["tips3x3-layback-betespecial", "betespecial", "betbra"],
  ];
  for (const [folder, own, other] of variants) {
    const root = path.join(workspace, "extension", folder);
    const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
    assert.ok(manifest.host_permissions.some((host) => host.includes(own)));
    assert.ok(!manifest.host_permissions.some((host) => host.includes(other)));
    assert.deepEqual(manifest.content_scripts[0].js.slice(0, 3), [
      "content/brand-config.js",
      "content/trade-math.js",
      "content/hud-ui.js",
    ]);
    assert.equal(manifest.content_scripts[0].js.at(-1), "content/hud-controller.js");
    const referenced = new Set([
      manifest.background.service_worker,
      ...Object.values(manifest.icons),
      ...Object.values(manifest.action.default_icon),
      ...manifest.content_scripts.flatMap((entry) => [
        ...(entry.js || []),
        ...(entry.css || []),
      ]),
      ...manifest.web_accessible_resources.flatMap((entry) => entry.resources || []),
    ]);
    for (const relative of referenced) {
      const file = path.join(root, relative);
      assert.ok(fs.statSync(file).isFile(), `${folder}: ${relative}`);
      assert.ok(fs.statSync(file).size > 0, `${folder}: ${relative} vazio`);
    }
    for (const size of [16, 32, 48, 128]) {
      assert.equal(manifest.icons[size], `icons/icon${size}.png`);
      assert.equal(manifest.action.default_icon[size], `icons/icon${size}.png`);
    }
  }
  const specialBackground = fs.readFileSync(
    path.join(workspace, "extension", "tips3x3-layback-betespecial", "background.js"),
    "utf8",
  );
  const sourceBackground = read("background.js");
  const betbraBackground = fs.readFileSync(
    path.join(workspace, "extension", "tips3x3-layback-betbra", "background.js"),
    "utf8",
  );
  assert.equal(betbraBackground, sourceBackground, "build BetBra desatualizado");
  assert.equal(
    specialBackground,
    sourceBackground
      .replace(
        'const DEFAULT_EXCHANGE_VENUE = "betbra";',
        'const DEFAULT_EXCHANGE_VENUE = "betespecial";',
      )
      .replace(
        'const EXTENSION_CONTROL_PRODUCT = "tips3x3-layback-betbra-live";',
        'const EXTENSION_CONTROL_PRODUCT = "tips3x3-layback-betespecial-live";',
      ),
    "build BetEspecial desatualizado",
  );
  assert.match(specialBackground, /DEFAULT_EXCHANGE_VENUE = "betespecial"/);

  for (const relative of [
    "content/bolsa.js",
    "content/mexchange.js",
    "content/slip-main.js",
    "content/tips3x3-bridge.js",
    "content/trade-math.js",
  ]) {
    const source = read(relative);
    for (const folder of variants.map(([name]) => name)) {
      assert.equal(
        fs.readFileSync(path.join(workspace, "extension", folder, relative), "utf8"),
        source,
        `${folder}: ${relative} desatualizado`,
      );
    }
  }

  for (const relative of [
    "content/brand-config.js",
    "content/hud-controller.js",
    "content/hud-ui.js",
    "content/inject.css",
  ]) {
    const source = fs.readFileSync(path.join(workspace, "extension", "tips3x3-layback", relative), "utf8");
    for (const folder of variants.map(([name]) => name)) {
      assert.equal(
        fs.readFileSync(path.join(workspace, "extension", folder, relative), "utf8"),
        source,
        `${folder}: ${relative} desatualizado`,
      );
    }
  }
});

test("cancelar operação aguardando não apaga o Lay se a API falhar", () => {
  const source = read("content/bolsa.js");
  assert.match(source, /function markSessionHistoryCancelled\(/);
  assert.match(source, /r\.status = "cancelada"/);
  assert.match(
    source,
    /Se a API recusar, mantém a posição — não deixa Lay vivo com HUD "cancelada"/,
  );
  assert.match(
    source,
    /STATE\.lastApiError = errMsg;\s*setStatusNote\("ERRO CANCELAR"\)/,
  );
  assert.match(
    source,
    /return \{ ok: false, error: errMsg, api: cancelRes \}/,
  );
  assert.match(source, /if \(\/ERRO CANCELAR\/i\.test\(note\)\)/);
  assert.match(
    source,
    /\/CANCELADA\|LAY DESISTIU\|OPERAÇÃO CANCELADA\/i\.test\(note\)/,
  );
  assert.doesNotMatch(
    source,
    /side: "back",\s*score,\s*status: "cancelada",\s*eventId: eventId \|\| "",\s*event: \(pos && pos.eventName\)/,
  );
});
