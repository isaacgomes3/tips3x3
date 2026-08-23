const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const root = path.resolve(__dirname, "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const brands = read("content/brand-config.js");
const hud = read("content/hud-ui.js");
const controller = read("content/hud-controller.js");

function renderFor(hostname) {
  const context = vm.createContext({ location: { hostname } });
  context.self = context;
  vm.runInContext(brands, context);
  vm.runInContext(hud, context);
  return context.__BA_HUD_UI__.buildHtml("");
}

test("declara as duas identidades oficiais", () => {
  assert.match(brands, /https:\/\/betbra\.bet\.br\/assets\/logo\.svg/);
  assert.match(brands, /https:\/\/betespecial\.bet\.br\/assets\/logo\.svg/);
  for (const color of ["#0AA614", "#F2BB16", "#0014D2", "#1D1D1D", "#0E3232", "#94733F", "#C7AB71", "#F6F5E6"]) {
    assert.match(brands, new RegExp(color, "i"));
  }
  assert.match(renderFor("betbra.bet.br"), /data-layback-venue="betbra"/);
  assert.match(renderFor("betespecial.bet.br"), /data-layback-venue="betespecial"/);
  assert.match(renderFor("betespecial.bet.br"), /<strong>BetEspecial<\/strong>/);
});

test("expõe somente os controles do produto Lay→Back unificado", () => {
  const visible = renderFor("betbra.bet.br").split('<div class="bm-compat"')[0];
  assert.match(hud, />Saldo executável</);
  assert.match(hud, /data-enabled/);
  assert.match(hud, />Alerta sonoro</);
  assert.match(hud, /data-sound/);
  assert.match(hud, />Uso da banca</);
  assert.equal((hud.match(/<input[^>]+type=\"range\"/g) || []).length, 1);
  assert.match(hud, /data-stake-pct/);
  assert.match(hud, /data-hud-meta>1%/);
  assert.match(hud, /Meta fixa/);
  assert.match(hud, /data-status-card/);
  assert.match(hud, /data-hist-list/);
  assert.match(hud, /data-close-market/);
  assert.doesNotMatch(hud, /Lay 1x1|Eventos raros|Lucro certo|QOV zebra|Lay Over 3\.5/);
  assert.doesNotMatch(hud, /type=\"number\"/);
  assert.doesNotMatch(
    hud,
    /leitura unificada|Preparando varredura|Ligar ou desligar|Som ao enviar|Meta de saída|Nenhuma ordem nesta sessão|Encerrar posição agora|Cancelar ordens abertas/,
  );
  assert.doesNotMatch(hud, /<p\b/);
  assert.doesNotMatch(visible, /data-status-sub/);
  assert.doesNotMatch(visible, /data-bank-pct(?:\s|>)/);
});

test("mantém o contrato DOM essencial do executor legado em elementos ocultos", () => {
  const required = [
    "data-odds", "data-warmup", "data-strip", "data-auto-stake", "data-stake",
    "data-side", "data-flow", "data-profit-pct", "data-lay-target", "data-back-target",
    "data-auto-back", "data-reoffer", "data-bet", "data-bet-back", "data-cancel-op",
    "data-min", "data-hide", "data-expand", "data-drag",
  ];
  for (const attribute of required) assert.match(hud, new RegExp(attribute));
  assert.match(hud, /class=\"bm-compat\" hidden aria-hidden=\"true\"/);
  assert.match(hud, /type=\"hidden\" data-profit-pct value=\"1\"/);
});

test("espelha a barra única nos percentuais legados sem importar o motor Surebet", () => {
  for (const selector of ["data-stake-pct-over", "data-stake-pct-over45", "data-stake-pct-qov", "data-stake-pct-lolp"]) {
    assert.match(controller, new RegExp(selector));
  }
  assert.match(controller, /const BANKROLL_KEY = "bankrollPct"/);
  const combined = `${brands}\n${hud}\n${controller}`;
  assert.doesNotMatch(combined, /installSurebetWorker|BA_API_PLACE|placeBetViaApi|prepareOffer/);
});
