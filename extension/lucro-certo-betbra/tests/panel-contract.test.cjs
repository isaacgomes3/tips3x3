const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const panel = fs.readFileSync(path.join(root, "content", "panel.js"), "utf8");
const control = fs.readFileSync(path.join(root, "control.js"), "utf8");
const inject = fs.readFileSync(path.join(root, "content", "inject.css"), "utf8");

test("painel dourado preserva contratos operacionais", () => {
  for (const hook of ["enabled", "balance", "session-profit", "remote-mode", "remote-reason", "status", "entry-count", "entry-list", "drag", "min", "hide", "expand"]) {
    assert.match(panel, new RegExp(`data-${hook}`));
  }
  for (const message of ["LCB_GET_STATE", "LCB_SET_SETTINGS", "LCB_SHOW_PANEL", "LCB_STATUS"]) assert.match(panel, new RegExp(message));
  assert.match(panel, /--gold:#ffd34d/);
  assert.match(panel, /Ganho da sessão/);
  assert.match(panel, /BetBra \+ FotMob/);
  assert.match(panel, /\.realizedProfit\s*==\s*null/);
  assert.match(panel, /\.finalScore/);
  assert.match(panel, /· final/);
  assert.match(panel, /1ª ordem: saldo executável/);
  assert.match(panel, /LCB_STATUS"&&\(i=e\.status\|\|i,z\(\)\)/);
  assert.doesNotMatch(panel, /LCB_STATUS"&&h\(\)/);
  assert.match(panel, /\.lcb\{[^}]*border:0/);
  assert.match(panel, /\.lcb:before\{content:none;display:none\}/);
});

test("contêiner externo fica isolado do CSS da BetBra", () => {
  assert.match(inject, /all:\s*initial\s*!important/);
  assert.match(inject, /width:\s*fit-content\s*!important/);
  assert.match(inject, /border:\s*0\s*!important/);
  assert.match(inject, /#lucro-certo-betbra-root-host:{1,2}before/);
  assert.match(inject, /content:\s*none\s*!important/);
});

test("controle remoto é exclusivo do Lucro Certo", () => {
  assert.match(control, /PRODUCT = "lucro-certo-betbra-live"/);
  assert.match(control, /__LCB_CONTROL__/);
  assert.doesNotMatch(control, /surebet-betbra-live/);
});
