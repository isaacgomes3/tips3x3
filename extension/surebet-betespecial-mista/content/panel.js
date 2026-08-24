(() => {
  if (window !== window.top) return;
  if (window.__SUREBET_BETESPECIAL_MIXED_PANEL__) {
    document.dispatchEvent(new CustomEvent("surebet-betespecial-mixed-show"));
    return;
  }
  window.__SUREBET_BETESPECIAL_MIXED_PANEL__ = true;

  const defaults = {
    enabled: false,
    prelive: true,
    soundAlerts: true,
    preliveBankPct: 100,
    commission: 4.5,
    minRoi: 0.05
  };

  let audioCtx = null;

  let ui = null;
  let settings = { ...defaults };
  let status = {};
  let protection = {};
  let control = {};
  let entries = [];
  let port = null;
  let reconnectTimer = null;
  let pingTimer = null;

  const escapeHtml = (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");

  function styles() {
    return `
      :host,.sbe-wrap{--bg:#070914;--card:#111522;--text:#f5f7f4;--muted:#9ca79e;
        --lime:#c8ff00;--green:#4ade80;--red:#ff6b62;all:initial;
        color:var(--text);font:13px system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
        pointer-events:auto!important}
      .sbe-wrap{display:block;width:360px;background:var(--bg);border:1px solid rgba(200,255,0,.22);
        border-radius:15px;box-shadow:0 20px 60px rgba(0,0,0,.65);overflow:hidden}
      .sbe-wrap.collapsed{width:auto;background:transparent;border:0;box-shadow:none}
      .sbe-wrap.collapsed .sbe-head,.sbe-wrap.collapsed .sbe-body{display:none}
      .sbe-wrap.collapsed .sbe-fab{display:inline-flex}
      .sbe-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:11px 12px;
        background:#0c1020;cursor:move;user-select:none}
      .sbe-brand{display:flex;align-items:center;gap:9px}.sbe-brand img{width:30px;height:30px;border-radius:7px}
      .sbe-brand strong{font-size:14px}.sbe-brand span{color:var(--lime)}
      .sbe-icon{border:0;background:#202535;color:#fff;width:28px;height:28px;border-radius:8px;cursor:pointer}
      .sbe-body{padding:11px;max-height:75vh;overflow:auto}.sbe-card{background:var(--card);border-radius:12px;
        padding:12px;margin-bottom:10px}.sbe-row{display:flex;align-items:center;justify-content:space-between;gap:12px}
      .sbe-row+.sbe-row{margin-top:11px}.sbe-label{display:block;color:var(--muted);font-size:11px;margin:11px 0 5px}
      .sbe-switch{position:relative;width:42px;height:24px;display:inline-block}.sbe-switch input{opacity:0;width:0;height:0}
      .sbe-slider{position:absolute;inset:0;background:#394050;border-radius:999px;cursor:pointer}.sbe-slider:before{
        content:"";position:absolute;width:18px;height:18px;left:3px;top:3px;background:#fff;border-radius:50%;transition:.18s}
      .sbe-switch input:checked+.sbe-slider{background:#86aa00}.sbe-switch input:checked+.sbe-slider:before{transform:translateX(18px)}
      .sbe-bank-control{margin-top:14px;padding-top:12px;border-top:1px solid rgba(255,255,255,.08)}
      .sbe-bank-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:9px}
      .sbe-pct-value{min-width:58px;border:1px solid rgba(200,255,0,.35);border-radius:8px;background:#090c15;
        color:var(--lime);padding:6px 8px;text-align:center;font-weight:900}
      .sbe-range{display:block;width:100%;height:6px;accent-color:var(--lime);cursor:pointer}
      .sbe-scale{display:flex;justify-content:space-between;color:var(--muted);font-size:9px;margin-top:5px}
      .sbe-hint{margin:9px 0 0;color:var(--muted);font-size:11px;line-height:1.4}.sbe-status{line-height:1.55}
      .sbe-ok{color:var(--green)}.sbe-error{color:var(--red)}.sbe-muted{color:var(--muted)}
      .sbe-log{margin:8px 0 0;white-space:pre-wrap;max-height:110px;overflow:auto;color:var(--muted);font-size:10px}
      .sbe-balance{font-size:24px;color:var(--lime);font-weight:850}.sbe-section-title{display:flex;align-items:center;
        justify-content:space-between;margin-bottom:8px}.sbe-section-title strong{color:var(--lime)}
      .sbe-item{background:#090c15;border:1px solid #293044;border-radius:9px;padding:9px;margin-top:7px}
      .sbe-item-title{font-weight:750;line-height:1.3}.sbe-item-meta{color:var(--muted);font-size:10px;margin-top:4px}
      .sbe-legs{display:grid;grid-template-columns:1fr;gap:4px;margin-top:7px}.sbe-leg{display:flex;justify-content:space-between;
        gap:8px;background:#111726;border-radius:6px;padding:5px 7px;font-size:10px}.sbe-leg.ok{color:var(--green)}
      .sbe-sound-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:11px;padding-top:11px;border-top:1px solid rgba(255,255,255,.08)}
      .sbe-sound-row .sbe-label{margin:0}
      .sbe-switch-sm{width:36px;height:20px}.sbe-switch-sm .sbe-slider:before{width:14px;height:14px;left:2px;top:2px}
      .sbe-switch-sm input:checked+.sbe-slider:before{transform:translateX(16px)}
      .sbe-fab{display:none;align-items:center;gap:7px;border:1px solid rgba(200,255,0,.35);border-radius:999px;
        padding:10px 14px;background:#0c1020;color:#fff;font-weight:800;cursor:pointer}
    `;
  }

  function ensureUi() {
    if (ui?.host?.isConnected) return ui;
    document.querySelectorAll("#surebet-betespecial-mixed-root-host").forEach((element) => element.remove());
    const host = document.createElement("div");
    host.id = "surebet-betespecial-mixed-root-host";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = styles();
    const wrap = document.createElement("div");
    wrap.className = "sbe-wrap";
    wrap.innerHTML = `
      <div class="sbe-head" data-drag>
        <div class="sbe-brand"><img src="${chrome.runtime.getURL("icons/icon48.png")}" alt=""><strong>BetEspecial <span>Mista</span> <small>v1.9.9</small></strong></div>
        <div><button class="sbe-icon" data-min title="Minimizar">−</button> <button class="sbe-icon" data-hide title="Ocultar">×</button></div>
      </div>
      <div class="sbe-body">
        <section class="sbe-card">
          <div class="sbe-label" style="margin-top:0">Saldo executável BetEspecial</div>
          <div class="sbe-balance" data-balance>—</div>
        </section>
        <section class="sbe-card">
          <div class="sbe-row"><b>Execução automática</b><label class="sbe-switch"><input type="checkbox" data-enabled><span class="sbe-slider"></span></label></div>
          <div class="sbe-sound-row"><div class="sbe-label">Alerta sonoro</div><label class="sbe-switch sbe-switch-sm" title="Som ao enviar ou casar operação"><input type="checkbox" data-sound><span class="sbe-slider"></span></label></div>
          <div class="sbe-bank-control">
            <div class="sbe-bank-head"><b>Uso da banca na próxima entrada</b><output class="sbe-pct-value" data-bank-pct-value>100%</output></div>
            <input class="sbe-range" type="range" min="1" max="100" step="1" value="100" data-bank-pct aria-label="Percentual da banca">
            <div class="sbe-scale"><span>1%</span><span>50%</span><span>100%</span></div>
          </div>
           <p class="sbe-hint">Pré-live 20:00–05:01 · intervalo ao vivo · proteção independente.</p>
        </section>
        <section class="sbe-card sbe-status" data-status>Carregando…</section>
        <section class="sbe-card">
          <div class="sbe-section-title"><span>Entradas da extensão</span><strong data-entry-count>0</strong></div>
          <div data-entry-list><div class="sbe-muted">Nenhuma entrada enviada.</div></div>
        </section>
      </div>
      <button class="sbe-fab" type="button" data-expand>Surebet BetEspecial</button>`;
    shadow.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);
    ui = {
      host, wrap,
      enabled: wrap.querySelector("[data-enabled]"),
      sound: wrap.querySelector("[data-sound]"),
      bankPct: wrap.querySelector("[data-bank-pct]"),
      bankPctValue: wrap.querySelector("[data-bank-pct-value]"),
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
    const rawPct = Number(ui.bankPct.value);
    return {
      enabled: ui.enabled.checked,
      prelive: true,
      soundAlerts: ui.sound.checked,
      preliveBankPct: Number.isFinite(rawPct) ? Math.min(100, Math.max(1, Math.round(rawPct))) : 100
    };
  }

  function paintSettings() {
    if (!ui) return;
    ui.enabled.checked = Boolean(settings.enabled);
    ui.sound.checked = settings.soundAlerts !== false;
    ui.bankPct.value = String(Number(settings.preliveBankPct || 100));
    ui.bankPctValue.textContent = `${ui.bankPct.value}%`;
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
    const error = status.scanning
      ? `<span style="color:var(--lime)">● ESCANEANDO AGORA</span>`
      : status.lastError
      ? `<span class="sbe-error">${escapeHtml(status.lastError)}</span>`
      : `<span class="sbe-ok">${escapeHtml(status.message || (settings.enabled ? "Ativa" : "Desligada"))}</span>`;
    const rejection = status.lastRejection
      ? `<div class="sbe-muted">Último descarte: ${escapeHtml(status.lastRejection)}</div>` : "";
    const when = status.lastScanAt ? new Date(status.lastScanAt).toLocaleString("pt-BR") : "Ainda não escaneou";
    const remoteMode = control.available === true ? String(control.mode || "blocked") : "indisponível";
    const remoteClass = remoteMode === "active" ? "sbe-ok" : "sbe-error";
    ui.status.innerHTML = `${error}<br>
      <span class="${remoteClass}">Controle ADM: ${escapeHtml(remoteMode)}</span><br>
      Jogos próximos ${Number(status.events || 0)} · páginas consultadas ${Number(status.pages || 0)}<br>
      Monitorados ${Number(status.hotEvents || 0)} · books lidos ${Number(status.hotEventsRead || 0)} · próximo ${Number(status.nextScanMs || 0)} ms<br>
      Jogos no alvo ${Number(status.markets || 0)}<br>
      Entradas aguardando confirmação: ${Number(status.pending || 0)}<br>
      <span class="${protection.lastError ? "sbe-error" : "sbe-muted"}">Motor de correção: ${escapeHtml(protection.lastError || protection.message || "aguardando lote")}</span><br>
      <span class="sbe-muted">${escapeHtml(when)} · ciclo ${Number(status.durationMs || 0)} ms</span>${rejection}`;
    const balance = Number(status.balance);
    ui.balance.textContent = Number.isFinite(balance) && balance >= 0
      ? `R$ ${balance.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "Não lido";
  }

  function money(value) {
    const number = Number(value);
    return Number.isFinite(number)
      ? `R$ ${number.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
      : "—";
  }

  function resultMoneyLabel(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "resultado —";
    if (number < 0) return `prejuízo ${money(Math.abs(number))}`;
    if (number > 0) return `lucro ${money(number)}`;
    return `resultado ${money(0)}`;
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

  function marketName(kind, line = null) {
    return "Match Odds";
  }

  function paintOperational() {
    if (!ui) return;
    ui.entryCount.textContent = String(entries.length);
    ui.entryList.innerHTML = entries.length
      ? entries.slice(0, 30).map((entry) => `
        <article class="sbe-item">
          <div class="sbe-item-title">${escapeHtml(entry.eventName)} · ${escapeHtml(marketName(entry.kind, entry.line))}</div>
          <div class="sbe-item-meta">${escapeHtml(entry.status)} · ${money(entry.totalStake)} · ${resultMoneyLabel(entry.netProfit)} · ${new Date(entry.submittedAt || Date.now()).toLocaleString("pt-BR")}</div>
          <div class="sbe-legs">${(entry.legs || []).map((leg) => `
            <div class="sbe-leg ${leg.matched ? "ok" : ""}"><span>${leg.matched ? "✓ " : "○ "}${escapeHtml(leg.name)}</span><span>@ ${Number(leg.odds || 0).toFixed(2)} · ${money(leg.stake)} · ${escapeHtml(legExecutionLabel(leg))}</span></div>`).join("")}
          </div>
          ${entry.lastError ? `<div class="sbe-error" style="font-size:10px;margin-top:6px">${escapeHtml(entry.lastError)}</div>` : ""}
        </article>`).join("")
      : `<div class="sbe-muted">Nenhuma entrada enviada por esta extensão.</div>`;
  }

  function saveSettings() {
    const patch = readUi();
    const startScan = !settings.enabled && patch.enabled;
    Object.assign(settings, patch);
    chrome.runtime.sendMessage({ type: "SBEL_SET_SETTINGS", patch, startScan }, (response) => {
      void chrome.runtime.lastError;
      if (response?.result?.skipped) status.message = response.result.reason || "Ciclo já estava em andamento";
      paintStatus();
      refreshOperationalState();
    });
  }

  function refreshState() {
    chrome.runtime.sendMessage({ type: "SBEL_GET_STATE" }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      settings = { ...defaults, ...(response.settings || {}) };
      status = response.status || {};
      protection = response.protection || {};
      control = response.control || {};
      entries = Array.isArray(response.entries) ? response.entries : [];
      paintSettings();
      paintStatus();
      paintOperational();
    });
  }

  function refreshOperationalState() {
    chrome.runtime.sendMessage({ type: "SBEL_GET_STATE" }, (response) => {
      if (chrome.runtime.lastError || !response?.ok) return;
      status = response.status || status;
      protection = response.protection || protection;
      control = response.control || control;
      entries = Array.isArray(response.entries) ? response.entries : [];
      paintStatus();
      paintOperational();
    });
  }

  function bindUi() {
    for (const control of [ui.enabled, ui.sound, ui.bankPct]) {
      control.addEventListener("change", saveSettings);
    }
    ui.bankPct.addEventListener("input", () => {
      ui.bankPctValue.textContent = `${ui.bankPct.value}%`;
    });
    ui.min.addEventListener("click", () => ui.wrap.classList.add("collapsed"));
    ui.expand.addEventListener("click", () => ui.wrap.classList.remove("collapsed"));
    ui.hide.addEventListener("click", () => { ui.host.style.display = "none"; });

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
      port = chrome.runtime.connect({ name: "surebet-betespecial-mixed-keepalive" });
      port.onDisconnect.addListener(() => {
        port = null;
        reconnectTimer = setTimeout(connectKeepalive, 1_000);
      });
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
    if (message?.type === "SBEL_SHOW_PANEL") show();
    if (message?.type === "SBEL_PLAY_SOUND") playAlert(message.kind || "sent");
    if (message?.type === "SBEL_STATUS") {
      const prevPending = Number(status.pending || 0);
      const prevScan = Number(status.lastScanAt || 0);
      status = message.status || {};
      paintStatus();
      const opsChanged = Number(status.pending || 0) !== prevPending
        || Number(status.lastScanAt || 0) !== prevScan;
      if (opsChanged && !status.scanning) refreshOperationalState();
    }
  });
  document.addEventListener("surebet-betespecial-mixed-show", show);
  connectKeepalive();
  show();
})();
