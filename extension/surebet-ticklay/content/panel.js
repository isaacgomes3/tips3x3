(() => {
  if (window !== window.top) return;
  if (window.__SUREBET_TICKLAY_PANEL__) {
    document.dispatchEvent(new CustomEvent("surebet-ticklay-show"));
    return;
  }
  window.__SUREBET_TICKLAY_PANEL__ = true;

  const defaults = {
    enabled: false,
    prelive: true,
    soundAlerts: true,
    testMode: false,
    testMaxNegativeRoi: 0.5,
    preliveBankPct: 100,
    commission: 2,
    minRoi: 0
  };

  let audioCtx = null;

  let ui = null;
  let settings = { ...defaults };
  let status = {};
  let entries = [];
  let entryTotal = 0;
  let port = null;
  let reconnectTimer = null;
  let pingTimer = null;
  let clockTimer = null;

  function createStateResponseGate() {
    let issued = 0;
    let applied = 0;
    return {
      issue() {
        issued += 1;
        return issued;
      },
      accept(generation) {
        if (!Number.isInteger(generation) || generation <= applied) return false;
        applied = generation;
        return true;
      },
      invalidate() {
        issued += 1;
        applied = issued;
      }
    };
  }

  const stateResponseGate = createStateResponseGate();

  const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  function styles() {
    return `
      :host,.smb-wrap{--bg:#14110c;--card:#241c12;--text:#fff6e8;--muted:#b5a48a;
        --lime:#f5b942;--green:#f5b942;--blue:#e7c27a;--red:#ff6678;all:initial;color:var(--text);
        font:13px Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;pointer-events:auto!important}
      .smb-wrap,.smb-wrap *{box-sizing:border-box}.smb-wrap{display:block;width:min(350px,calc(100vw - 24px));
        background:linear-gradient(155deg,#2a2116,#100e0b 68%);border:1px solid rgba(245,185,66,.42);
        border-radius:18px;box-shadow:0 24px 70px rgba(0,0,0,.68),0 0 28px rgba(245,185,66,.16);overflow:hidden}
      .smb-wrap.collapsed{width:auto;background:transparent;border:0;box-shadow:none}
      .smb-wrap.collapsed .smb-head,.smb-wrap.collapsed .smb-body{display:none}
      .smb-wrap.collapsed .smb-fab{display:inline-flex}
      .smb-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;
        border-bottom:1px solid rgba(245,185,66,.22);background:linear-gradient(90deg,#3a2c18,#1a140e);cursor:move;user-select:none}
      .smb-brand{display:flex;align-items:center;gap:9px}.smb-brand img{width:31px;height:31px;border-radius:8px}
      .smb-brand strong{font-size:14px;letter-spacing:-.01em}.smb-brand span{color:var(--lime)}
      .smb-icon{border:1px solid rgba(245,185,66,.28);background:rgba(245,185,66,.08);color:#fff6e8;width:28px;height:28px;border-radius:8px;cursor:pointer}
      .smb-body{padding:10px;max-height:min(78vh,720px,calc(100vh - 130px));overflow:auto;scrollbar-width:thin;scrollbar-color:rgba(245,185,66,.45) transparent}
      .smb-card{background:linear-gradient(145deg,rgba(48,36,20,.98),rgba(18,14,10,.98));border:1px solid rgba(245,185,66,.24);border-radius:13px;padding:12px}
      .smb-primary{display:flex;align-items:center;justify-content:space-between;gap:15px}.smb-label{display:block;color:var(--muted);font-size:9px;font-weight:800;letter-spacing:.12em;text-transform:uppercase}
      .smb-switch{position:relative;width:42px;height:24px;display:inline-block}.smb-switch input{opacity:0;width:0;height:0}
      .smb-slider{position:absolute;inset:0;border:1px solid rgba(245,185,66,.28);background:#3d3428;border-radius:999px;cursor:pointer}.smb-slider:before{
        content:"";position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.18s}
      .smb-switch input:checked+.smb-slider{background:linear-gradient(90deg,#c98412,var(--lime));box-shadow:0 0 16px rgba(245,185,66,.32)}.smb-switch input:checked+.smb-slider:before{transform:translateX(18px)}
      .smb-compact-status{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:28px;padding:6px 4px;color:var(--muted);font-size:9px;white-space:nowrap;overflow:hidden}.smb-compact-status>span:first-child{overflow:hidden;text-overflow:ellipsis}.smb-status-meta{flex:none;color:#8c7d68}
      .smb-ok{color:var(--green)}.smb-error{color:var(--red)}.smb-muted{color:var(--muted)}
      .smb-balance{margin-top:4px;font-size:28px;color:var(--lime);font-weight:900;letter-spacing:-.04em}
      .smb-sound-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;padding-top:9px;border-top:1px solid rgba(245,185,66,.16)}
      .smb-sound-row .smb-label{margin:0}
      .smb-switch-sm{width:36px;height:20px}.smb-switch-sm .smb-slider:before{width:14px;height:14px;left:2px;top:2px}
      .smb-switch-sm input:checked+.smb-slider:before{transform:translateX(16px)}
      .smb-operations{border-top:1px solid rgba(245,185,66,.2);padding-top:9px}.smb-section-title{display:flex;align-items:center;justify-content:space-between;margin:0 2px 7px;font-size:11px;font-weight:850}.smb-section-title strong{min-width:24px;padding:2px 7px;border:1px solid rgba(245,185,66,.4);border-radius:999px;color:var(--lime);font-size:9px;text-align:center}
      .smb-item{background:rgba(20,14,8,.78);border:1px solid rgba(245,185,66,.18);border-radius:10px;padding:9px;margin-top:6px}
      .smb-item-title{font-weight:750;line-height:1.3}.smb-item-link{color:inherit;text-decoration:underline;text-underline-offset:2px;cursor:pointer}.smb-item-link:hover{color:var(--lime)}.smb-event-meta{color:var(--blue);font-size:10px;line-height:1.35;margin-top:3px}.smb-item-meta{color:var(--muted);font-size:10px;margin-top:4px}
      .smb-result-profit{color:var(--green);font-weight:750}.smb-result-loss{color:var(--red);font-weight:750}
      .smb-legs{display:grid;grid-template-columns:1fr;gap:4px;margin-top:7px}.smb-leg{display:flex;justify-content:space-between;
        gap:8px;background:rgba(245,185,66,.08);border-radius:6px;padding:5px 7px;font-size:10px}.smb-leg.ok{color:var(--lime)}
      .smb-fab{display:none;align-items:center;gap:7px;border:1px solid rgba(245,185,66,.5);border-radius:999px;
        padding:10px 14px;background:#1c160f;color:#fff6e8;font-weight:800;cursor:pointer}
    `;
  }

  function ensureUi() {
    if (ui?.host?.isConnected) return ui;
    document.querySelectorAll("#surebet-ticklay-root-host").forEach((element) => element.remove());
    const host = document.createElement("div");
    host.id = "surebet-ticklay-root-host";
    const shadow = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = styles();
    const wrap = document.createElement("div");
    wrap.className = "smb-wrap";
    wrap.innerHTML = `
      <div class="smb-head" data-drag>
        <div class="smb-brand"><img src="${chrome.runtime.getURL("icons/icon48.png")}" alt=""><strong>Surebet <span>Ticklay</span></strong></div>
        <div><button class="smb-icon" data-min title="Minimizar">−</button> <button class="smb-icon" data-hide title="Ocultar">×</button></div>
      </div>
      <div class="smb-body">
        <section class="smb-card">
          <div class="smb-primary">
            <div><div class="smb-label">Saldo executável</div><div class="smb-balance" data-balance>—</div></div>
            <label class="smb-switch" title="Ligar ou desligar"><input type="checkbox" data-enabled><span class="smb-slider"></span></label>
          </div>
          <div class="smb-sound-row">
            <div class="smb-label">Alerta sonoro</div>
            <label class="smb-switch smb-switch-sm" title="Som ao enviar ou casar operação"><input type="checkbox" data-sound><span class="smb-slider"></span></label>
          </div>
          <div class="smb-sound-row smb-test-row">
            <div><div class="smb-label">Entrada teste (ordem real)</div><div class="smb-muted" style="font-size:9px;margin-top:3px">aceita ROI até −0,5%</div></div>
            <label class="smb-switch smb-switch-sm" title="Permite entrada com ROI negativo de até 0,5%"><input type="checkbox" data-test-mode><span class="smb-slider"></span></label>
          </div>
        </section>
        <div class="smb-compact-status" data-status><span>Iniciando</span><span class="smb-status-meta">—</span></div>
        <section class="smb-operations">
          <div class="smb-section-title"><span>Operações</span><strong data-entry-count>0</strong></div>
          <div data-entry-list><div class="smb-muted">Nenhuma entrada enviada.</div></div>
        </section>
      </div>
      <button class="smb-fab" type="button" data-expand>Surebet Ticklay</button>`;
    shadow.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
    ui = {
      host, wrap,
      enabled: wrap.querySelector("[data-enabled]"),
      sound: wrap.querySelector("[data-sound]"),
      testMode: wrap.querySelector("[data-test-mode]"),
      status: wrap.querySelector("[data-status]"),
      balance: wrap.querySelector("[data-balance]"),
      entryCount: wrap.querySelector("[data-entry-count]"),
      entryList: wrap.querySelector("[data-entry-list]"),
      min: wrap.querySelector("[data-min]"),
      hide: wrap.querySelector("[data-hide]"),
      expand: wrap.querySelector("[data-expand]"),
      drag: wrap.querySelector("[data-drag]")
    };
    bindUi();
    return ui;
  }

  function readUi() {
    return {
      enabled: ui.enabled.checked,
      soundAlerts: ui.sound.checked,
      testMode: ui.testMode.checked
    };
  }

  function paintSettings() {
    if (!ui) return;
    ui.enabled.checked = Boolean(settings.enabled);
    ui.sound.checked = settings.soundAlerts !== false;
    ui.testMode.checked = settings.testMode === true;
  }

  function unlockAudio() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!audioCtx) audioCtx = new AudioCtx();
    if (audioCtx.state === "suspended") void audioCtx.resume();
    return audioCtx;
  }

  function playAlert(kind = "sent") {
    if (settings.soundAlerts === false) return;
    try {
      const ctx = unlockAudio();
      if (!ctx) return;
      const now = ctx.currentTime;
      const notes = kind === "matched" ? [660, 880, 1100] : [740, 980];
      notes.forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + index * 0.12;
        osc.type = "sine";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(start + 0.18);
      });
    } catch {
      // Sem áudio disponível neste contexto.
    }
  }

  function paintStatus() {
    if (!ui) return;
    const stateText = status.scanning
      ? `<span style="color:var(--lime)">● ESCANEANDO AGORA</span>`
      : status.lastError
      ? `<span class="smb-error" title="${escapeHtml(status.lastError)}">${escapeHtml(status.lastError)}</span>`
      : status.lastRejection
      ? `<span class="smb-muted">${escapeHtml(status.lastRejection)}</span>`
      : `<span class="smb-ok">${escapeHtml(status.message || (settings.enabled ? "Ativa" : "Desligada"))}</span>`;
    const when = status.lastScanAt ? new Date(status.lastScanAt).toLocaleTimeString("pt-BR") : "—";
    const events = Number.isFinite(Number(status.events)) ? Number(status.events) : 0;
    const prelive = Number.isFinite(Number(status.preliveEvents)) ? Number(status.preliveEvents) : 0;
    const books = Number.isFinite(Number(status.booksRead)) ? Number(status.booksRead) : 0;
    const opportunities = Number.isFinite(Number(status.opportunities)) ? Number(status.opportunities) : 0;
    const metrics = status.lastScanAt
      ? ` · eventos ${events} · pré ${prelive} · books ${books} · op. ${opportunities}`
      : "";
    const meta = `${Number(status.pending || 0)} pend. · ${Number(status.durationMs || 0)} ms${metrics}`;
    ui.status.innerHTML = `<span>${stateText}</span><span class="smb-status-meta">${escapeHtml(meta)} · ${escapeHtml(when)}</span>`;
    const balance = Number(status.balance);
    ui.balance.textContent = Number.isFinite(balance) && balance >= 0
      ? `USD ${balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "Não lido";
  }

  function money(value) {
    const number = Number(value);
    return Number.isFinite(number)
      ? `USD ${number.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "—";
  }

  function percentage(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "";
    if (number > 0 && number < 0.000001) return "< 0,000001%";
    if (number < 0 && number > -0.000001) return "> -0,000001%";
    const fractionDigits = Math.abs(number) > 0 && Math.abs(number) < 0.01 ? 6 : 2;
    return `${number.toLocaleString("pt-BR", {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits
    })}%`;
  }

  function entryRoiPercent(entry) {
    const profit = Number(entry?.netProfit);
    const totalStake = Number(entry?.totalStake);
    if (Number.isFinite(profit) && Number.isFinite(totalStake) && totalStake > 0) {
      return (profit / totalStake) * 100;
    }
    const roiRaw = Number(entry?.roiRaw);
    if (Number.isFinite(roiRaw)) return roiRaw;
    const roi = Number(entry?.roi);
    return Number.isFinite(roi) ? roi : Number.NaN;
  }

  function resultMoneyLabel(value, basis = "projected", roiPercent = Number.NaN) {
    const number = Number(value);
    const projected = basis !== "matched" ? " projetado" : "";
    const numericRoi = Number(roiPercent);
    const normalizedRoi = number < 0 ? -Math.abs(numericRoi) : Math.abs(numericRoi);
    const roiLabel = Number.isFinite(normalizedRoi) ? ` (${percentage(normalizedRoi)})` : "";
    if (!Number.isFinite(number)) return `resultado${projected} —`;
    if (number < 0) return `<span class="smb-result-loss">prejuízo${projected} ${money(Math.abs(number))}${roiLabel}</span>`;
    if (number > 0) return `<span class="smb-result-profit">lucro${projected} ${money(number)}${roiLabel}</span>`;
    return `resultado${projected} ${money(0)}`;
  }

  function legExecutionLabel(leg) {
    if (leg?.matched) return "casado";
    const matched = Number(leg?.matchedStake || 0);
    const remaining = Number(leg?.remainingStake);
    if (matched > 0 && Number.isFinite(remaining)) {
      return `${money(matched)} casado · ${money(remaining)} restante`;
    }
    if (Number.isFinite(remaining) && remaining > 0) return `${money(remaining)} restante`;
    return String(leg?.offerState || "aguardando");
  }

  function marketPageUrl(entry) {
    const eventId = String(entry?.eventId || "").trim();
    if (!eventId) return "";
    return `https://ticklay.com/exchange?evento=${encodeURIComponent(eventId)}`;
  }

  function eventTitleHtml(entry) {
    const name = escapeHtml(entry?.eventName || "Partida");
    const url = marketPageUrl(entry);
    return url
      ? `<a class="smb-item-link" href="${escapeHtml(url)}" target="_top" rel="noopener" title="Abrir mercado">${name}</a>`
      : name;
  }

  function eventDateTime(value) {
    const numeric = Number(value);
    const timestamp = Number.isFinite(numeric) && numeric > 0
      ? numeric
      : Date.parse(String(value ?? ""));
    if (!(timestamp > 0) || !Number.isFinite(timestamp)) return "";
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return "";
    return date.toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false
    });
  }

  function relativeStart(value, nowMs = Date.now()) {
    const startAt = Number(value);
    const now = Number(nowMs);
    if (!(startAt > 0) || !Number.isFinite(startAt) || !Number.isFinite(now)) return "";
    const remainingMs = startAt - now;
    if (remainingMs <= 0) return "iniciado";
    const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000));
    if (totalMinutes < 60) return `em ${totalMinutes} min`;
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `em ${hours}h${minutes ? ` ${minutes}min` : ""}`;
  }

  function eventMetaHtml(entry, nowMs = Date.now()) {
    const rawCompetition = entry?.competition;
    const competition = (
      typeof rawCompetition === "string" || typeof rawCompetition === "number"
        ? String(rawCompetition).trim()
        : ""
    ) || "Futebol";
    const dateTime = eventDateTime(entry?.eventStartAt);
    if (!dateTime) {
      return `<div class="smb-event-meta">${escapeHtml(competition)} · horário não disponível</div>`;
    }
    const relative = relativeStart(entry?.eventStartAt, nowMs);
    return `<div class="smb-event-meta">${escapeHtml(competition)} · ${escapeHtml(dateTime)}${relative ? ` · ${escapeHtml(relative)}` : ""}</div>`;
  }

  function visibleEntryStatus(entry) {
    const value = String(entry?.status || "").trim();
    if (String(entry?.state || "") === "matched" || /lote\s+concluído/i.test(value)) return "";
    return value;
  }

  function paintOperational() {
    if (!ui) return;
    ui.entryCount.textContent = String(Math.max(entries.length, entryTotal));
    ui.entryList.innerHTML = entries.length
      ? entries.slice(0, 30).map((entry) => `
        <article class="smb-item">
          <div class="smb-item-title">${eventTitleHtml(entry)}</div>
          ${eventMetaHtml(entry)}
          <div class="smb-item-meta">${visibleEntryStatus(entry) ? `${escapeHtml(visibleEntryStatus(entry))} · ` : ""}${money(entry.totalStake)} · ${resultMoneyLabel(entry.netProfit, entry.economicsBasis || (Number(entry.matchedCount || 0) >= 3 ? "matched" : "projected"), entryRoiPercent(entry))} · ${new Date(entry.submittedAt || Date.now()).toLocaleString("pt-BR")}</div>
          <div class="smb-legs">${(entry.legs || []).map((leg) => `
            <div class="smb-leg ${leg.matched ? "ok" : ""}"><span>${leg.matched ? "✓ " : "○ "}${escapeHtml(leg.name)}</span><span>${String(leg.side || "back").toUpperCase()} @ ${Number(leg.odds || 0).toFixed(2)} · ${money(leg.stake)} · ${escapeHtml(legExecutionLabel(leg))}</span></div>`).join("")}
          </div>
          ${entry.lastError ? `<div class="smb-error" style="font-size:10px;margin-top:6px">${escapeHtml(entry.lastError)}</div>` : ""}
        </article>`).join("")
      : `<div class="smb-muted">Nenhuma entrada enviada por esta extensão.</div>`;
  }

  function saveSettings() {
    const patch = readUi();
    const startScan = !settings.enabled && patch.enabled;
    const soundJustOn = patch.soundAlerts && settings.soundAlerts === false;
    Object.assign(settings, patch);
    if (soundJustOn) playAlert("sent");
    chrome.runtime.sendMessage({ type: "SMB_SET_SETTINGS", patch, startScan }, (response) => {
      void chrome.runtime.lastError;
      if (response?.result?.skipped) status.message = response.result.reason || "Ciclo já estava em andamento";
      paintStatus();
      refreshOperationalState();
    });
  }

  function requestFreshState() {
    const generation = stateResponseGate.issue();
    chrome.runtime.sendMessage({ type: "SMB_GET_STATE" }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      if (!stateResponseGate.accept(generation)) return;
      settings = { ...defaults, ...(response.settings || {}) };
      status = {
        ...(response.status || {}),
        pending: Number(response.pending ?? response.status?.pending ?? 0)
      };
      entries = Array.isArray(response.entries) ? response.entries : [];
      entryTotal = Number(response.entryTotal ?? entries.length);
      paintSettings();
      paintStatus();
      paintOperational();
    });
  }

  function refreshState() {
    requestFreshState();
  }

  function refreshOperationalState() {
    requestFreshState();
  }

  function bindUi() {
    ui.enabled.addEventListener("change", saveSettings);
    ui.sound.addEventListener("change", () => {
      unlockAudio();
      saveSettings();
    });
    ui.testMode.addEventListener("change", saveSettings);
    ui.wrap.addEventListener("pointerdown", unlockAudio);
    ui.min.addEventListener("click", () => ui.wrap.classList.add("collapsed"));
    ui.expand.addEventListener("click", () => ui.wrap.classList.remove("collapsed"));
    ui.hide.addEventListener("click", () => { ui.host.style.display = "none"; });
    ui.entryList.addEventListener("click", (event) => {
      const link = event.target?.closest?.("a.smb-item-link");
      if (!link?.href) return;
      event.preventDefault();
      window.top.location.assign(link.href);
    });

    let dragging = false;
    let offsetX = 0;
    let offsetY = 0;
    ui.drag.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.target?.closest?.("button")) return;
      dragging = true;
      const rect = ui.host.getBoundingClientRect();
      offsetX = event.clientX - rect.left;
      offsetY = event.clientY - rect.top;
      try { ui.drag.setPointerCapture(event.pointerId); } catch { /* ignore */ }
    });
    ui.drag.addEventListener("pointermove", (event) => {
      if (!dragging) return;
      ui.host.style.left = `${Math.max(0, event.clientX - offsetX)}px`;
      ui.host.style.top = `${Math.max(0, event.clientY - offsetY)}px`;
      ui.host.style.right = "auto";
    });
    ui.drag.addEventListener("pointerup", () => { dragging = false; });
  }

  function show() {
    ensureUi();
    ui.host.style.display = "block";
    ui.wrap.classList.remove("collapsed");
    refreshState();
  }

  function connectKeepalive() {
    clearTimeout(reconnectTimer);
    clearInterval(pingTimer);
    try {
      port = chrome.runtime.connect({ name: "surebet-ticklay-keepalive" });
      port.onDisconnect.addListener(() => {
        port = null;
        reconnectTimer = setTimeout(connectKeepalive, 1_000);
      });
      // Um service worker pode reiniciar depois de persistir uma operação e
      // antes de emitir SMB_STATUS. A reconexão sempre relê o storage para que
      // contador, cartões e pendências não dependam desse último broadcast.
      refreshOperationalState();
      const ping = () => {
        try { port?.postMessage({ type: "tick", at: Date.now() }); } catch { /* reconnect */ }
      };
      ping();
      pingTimer = setInterval(ping, 2_000);
    } catch {
      reconnectTimer = setTimeout(connectKeepalive, 1_000);
    }
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "SMB_SHOW_PANEL") show();
    if (message?.type === "SMB_PLAY_SOUND") playAlert(message.kind || "sent");
    if (message?.type === "SMB_STATUS") {
      stateResponseGate.invalidate();
      status = message.status || {};
      paintStatus();
      // Toda mensagem invalida um GET em voo, inclusive as que alteram apenas
      // saldo/texto. Sempre abre uma leitura substituta para nunca abandonar o
      // contador e os cartões nos valores padrão ou em um snapshot anterior.
      refreshOperationalState();
    }
  });
  document.addEventListener("surebet-ticklay-show", show);
  connectKeepalive();
  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    if (ui?.host?.isConnected && entries.length) paintOperational();
  }, 30_000);
  show();
})();
