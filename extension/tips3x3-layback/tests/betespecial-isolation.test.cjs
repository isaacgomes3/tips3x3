const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const workspace = path.resolve(__dirname, "..", "..", "..");
const betespecial = path.join(workspace, "extension", "tips3x3-layback-betespecial");
const lucroCerto = path.join(workspace, "extension", "lucro-certo-betbra");
const read = (root, relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("LayBack BetEspecial liga keep-in-play no live; Lucro Certo permanece false", () => {
  const mx = read(betespecial, "content/mexchange.js");
  const lcWorker = read(lucroCerto, "worker.js");
  assert.match(mx, /const keepInPlay = keepInPlayOpt !== false/);
  assert.match(mx, /Lucro Certo NÃO usa este cliente/);
  assert.match(lcWorker, /"keep-in-play": false/);
  assert.doesNotMatch(lcWorker, /keepInPlayOpt !== false/);
});

test("LayBack BetEspecial recusa hold/LC e não recarrega a aba após o Lay", () => {
  const bolsa = read(betespecial, "content/bolsa.js");
  assert.match(bolsa, /signalKind === "lucro-certo" \|\| signalKind === "eventos-raros"/);
  assert.match(bolsa, /k === "lucro-certo"/);
  assert.match(bolsa, /return "0";/);
  assert.match(bolsa, /age >= unmatchedLayTimeoutMs\(\)/);
  assert.match(bolsa, /if \(\/betespecial\/i\.test\(host\)\)/);
  assert.match(bolsa, /location\.reload\(/);
});

test("extensão Lucro Certo continua isolada em produto e hosts", () => {
  const manifest = JSON.parse(read(lucroCerto, "manifest.json"));
  const config = read(lucroCerto, "config.js");
  const laybackManifest = JSON.parse(read(betespecial, "manifest.json"));
  assert.equal(manifest.name, "Lucro Certo BetBra");
  assert.match(config, /product:\s*"lucro-certo-betbra-live"/);
  assert.notEqual(laybackManifest.name, manifest.name);
  assert.doesNotMatch(read(betespecial, "background.js"), /lucro-certo-betbra-live/);
});
