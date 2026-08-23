(() => {
  const FALLBACK_BRAND = Object.freeze({
    id: "betbra",
    label: "BetBra",
    title: "BetBra",
    monogram: "BB",
    logoUrl: "https://betbra.bet.br/assets/logo.svg",
  });

  function brand() {
    return self.__TIPS3X3_LAYBACK_CONFIG__ || FALLBACK_BRAND;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function panelCss() {
    return `
      :host,.bm-wrap,.bm-theme{--lb-bg:#1d1d1d;--lb-card:#252525;--lb-card-2:#171717;
        --lb-text:#fff;--lb-muted:#aaa;--lb-accent:#0aa614;--lb-accent-2:#f2bb16;
        --lb-strong:#0014d2;--lb-danger:#ff6678;--lb-success:#42ef9b;
        all:initial;color:var(--lb-text);font:13px Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
        pointer-events:auto!important}
      .bm-theme[data-layback-venue="betespecial"]{--lb-bg:#0e3232;--lb-card:#174343;
        --lb-card-2:#092929;--lb-text:#f6f5e6;--lb-muted:#c7c7b9;--lb-accent:#c7ab71;
        --lb-accent-2:#94733f;--lb-strong:#c7ab71;--lb-success:#8fd9bd}
      .bm-wrap,.bm-wrap *{box-sizing:border-box}.bm-wrap{display:block}.bm-theme{display:block;width:min(350px,calc(100vw - 24px));
        background:linear-gradient(155deg,color-mix(in srgb,var(--lb-bg) 88%,var(--lb-accent) 12%),var(--lb-bg) 68%);
        border:1px solid color-mix(in srgb,var(--lb-accent) 40%,transparent);border-radius:18px;
        box-shadow:0 24px 70px rgba(0,0,0,.62),0 0 28px color-mix(in srgb,var(--lb-accent) 10%,transparent);
        overflow:hidden;isolation:isolate}
      .bm-wrap.collapsed .bm-theme{width:auto;background:transparent;border:0;box-shadow:none}
      .bm-wrap.collapsed .bm-head,.bm-wrap.collapsed .bm-body{display:none}
      .bm-wrap.collapsed .bm-fab{display:inline-flex}
      .bm-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;
        border-bottom:1px solid color-mix(in srgb,var(--lb-accent) 18%,transparent);
        background:color-mix(in srgb,var(--lb-bg) 82%,#000 18%);cursor:move;user-select:none}
      .bm-brand{display:flex;align-items:center;gap:9px;min-width:0}.bm-brand-mark{position:relative;
        display:grid;place-items:center;width:42px;height:31px;flex:none;border-radius:8px;
        background:color-mix(in srgb,var(--lb-accent) 12%,transparent);overflow:hidden}
      .bm-brand-logo{display:block;width:38px;height:27px;object-fit:contain;position:relative;z-index:2}
      .bm-brand-monogram{position:absolute;inset:0;display:grid;place-items:center;color:var(--lb-accent);
        font-size:11px;font-weight:950;letter-spacing:.04em}.bm-brand-mark.is-logo-fallback .bm-brand-logo{display:none}
      .bm-brand-copy{display:flex;flex-direction:column;min-width:0}.bm-brand-copy strong{font-size:14px;
        line-height:1.1;white-space:nowrap}.bm-brand-copy span{margin-top:2px;color:var(--lb-accent);
        font-size:9px;font-weight:850;letter-spacing:.1em;text-transform:uppercase}
      .bm-head-actions{display:flex;gap:5px}.bm-icon-btn{border:1px solid color-mix(in srgb,var(--lb-accent) 16%,transparent);
        background:color-mix(in srgb,var(--lb-accent) 7%,transparent);color:var(--lb-text);width:28px;height:28px;
        border-radius:8px;cursor:pointer;font:700 15px/1 inherit}.bm-icon-btn:hover{border-color:var(--lb-accent)}
      .bm-body{padding:10px;max-height:min(78vh,720px,calc(100vh - 130px));overflow:auto;
        scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--lb-accent) 36%,transparent) transparent}
      .bm-card{background:linear-gradient(145deg,color-mix(in srgb,var(--lb-card) 96%,var(--lb-accent) 4%),var(--lb-card-2));
        border:1px solid color-mix(in srgb,var(--lb-accent) 18%,transparent);border-radius:13px;padding:12px}
      .bm-primary{display:flex;align-items:center;justify-content:space-between;gap:15px}.bm-label{display:block;
        color:var(--lb-muted);font-size:9px;font-weight:850;letter-spacing:.12em;text-transform:uppercase}
      .bm-balance{margin-top:4px;font-size:28px;color:var(--lb-accent);font-weight:950;letter-spacing:-.04em}
      .bm-switch{position:relative;width:42px;height:24px;display:inline-block;flex:none}.bm-switch input{opacity:0;width:0;height:0}
      .bm-slider{position:absolute;inset:0;border:1px solid color-mix(in srgb,var(--lb-accent) 22%,transparent);
        background:color-mix(in srgb,var(--lb-muted) 30%,var(--lb-card));border-radius:999px;cursor:pointer}
      .bm-slider:before{content:"";position:absolute;width:18px;height:18px;left:3px;top:2px;background:#fff;
        border-radius:50%;transition:.18s}.bm-switch input:checked+.bm-slider{background:linear-gradient(90deg,var(--lb-strong),var(--lb-accent),var(--lb-accent-2));
        box-shadow:0 0 16px color-mix(in srgb,var(--lb-accent) 25%,transparent)}
      .bm-theme[data-layback-venue="betespecial"] .bm-switch input:checked+.bm-slider{background:linear-gradient(90deg,#94733f,#c7ab71)}
      .bm-switch input:checked+.bm-slider:before{transform:translateX(18px)}
      .bm-sound-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;
        padding-top:9px;border-top:1px solid color-mix(in srgb,var(--lb-accent) 13%,transparent)}
      .bm-switch-sm{width:36px;height:20px}.bm-switch-sm .bm-slider:before{width:14px;height:14px;left:2px;top:2px}
      .bm-switch-sm input:checked+.bm-slider:before{transform:translateX(16px)}
      .bm-risk{margin-top:11px;padding-top:10px;border-top:1px solid color-mix(in srgb,var(--lb-accent) 13%,transparent)}
      .bm-risk-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}.bm-risk-head label{
        color:var(--lb-text);font-size:11px;font-weight:800;line-height:1.35}.bm-risk-head output{min-width:52px;
        border:1px solid color-mix(in srgb,var(--lb-accent) 40%,transparent);border-radius:8px;
        background:color-mix(in srgb,var(--lb-card-2) 85%,transparent);color:var(--lb-accent);padding:5px 7px;
        text-align:center;font-weight:950}.bm-risk input[type="range"]{display:block;width:100%;height:7px;margin:10px 0 0;
        accent-color:var(--lb-accent);cursor:pointer}.bm-risk-scale{display:flex;justify-content:space-between;
        color:var(--lb-muted);font-size:9px;margin-top:4px}
      .bm-fixed-target{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;padding:7px 9px;
        border-radius:9px;background:color-mix(in srgb,var(--lb-accent) 7%,transparent);font-size:10px}
      .bm-fixed-target span{color:var(--lb-muted)}.bm-fixed-target strong{color:var(--lb-accent);font-size:12px}.bm-fixed-target em{
        margin-left:5px;color:var(--lb-muted);font-size:9px;font-style:normal;text-transform:uppercase}
      .bm-status-card{display:flex;align-items:center;justify-content:space-between;gap:9px;margin-top:8px;min-height:48px}
      .bm-status-copy{display:flex;flex-direction:column;min-width:0}.bm-status-copy strong{font-size:11px;line-height:1.25}
      .bm-status-copy span{margin-top:3px;color:var(--lb-muted);font-size:9px;line-height:1.3;overflow:hidden;text-overflow:ellipsis}
      .bm-sync{flex:none;color:var(--lb-muted);font-size:9px}.bm-status-card.is-green [data-status]{color:var(--lb-success)}
      .bm-status-card.is-err [data-status]{color:var(--lb-danger)}.bm-status-card.is-wait [data-status],
      .bm-status-card.is-sent [data-status]{color:var(--lb-accent-2)}
      .bm-operations{margin-top:10px;border-top:1px solid color-mix(in srgb,var(--lb-accent) 15%,transparent);padding-top:9px}
      .bm-section-title{display:flex;align-items:center;justify-content:space-between;margin:0 2px 7px;font-size:11px;font-weight:850}
      .bm-section-title strong{min-width:24px;padding:2px 7px;border:1px solid color-mix(in srgb,var(--lb-accent) 30%,transparent);
        border-radius:999px;color:var(--lb-accent);font-size:9px;text-align:center}
      .bm-history-list{max-height:245px;overflow:auto}.bm-hist-empty{margin:0;color:var(--lb-muted);font-size:10px}
      .bm-hist-item{background:color-mix(in srgb,var(--lb-card-2) 82%,transparent);border:1px solid color-mix(in srgb,var(--lb-accent) 14%,transparent);
        border-radius:10px;padding:9px;margin-top:6px}.bm-hist-item header{display:flex;align-items:center;gap:6px}
      .bm-hist-side{padding:2px 6px;border-radius:999px;font-size:8px;font-weight:900}.bm-hist-side.lay{color:var(--lb-danger);
        background:color-mix(in srgb,var(--lb-danger) 10%,transparent)}.bm-hist-side.back{color:var(--lb-success);background:color-mix(in srgb,var(--lb-success) 10%,transparent)}
      .bm-hist-status{flex:1;color:var(--lb-text);font-size:9px}.bm-hist-item time{color:var(--lb-muted);font-size:8px}
      .bm-hist-event{margin:7px 0 3px;font-size:10px;font-weight:800;line-height:1.3}.bm-hist-meta,.bm-hist-note{margin:3px 0 0;
        color:var(--lb-muted);font-size:9px;line-height:1.35}.bm-hist-note{color:var(--lb-accent)}
      .bm-emergency{display:none;grid-template-columns:1fr 1fr;gap:7px;margin-top:10px}.bm-wrap.is-trading .bm-emergency{display:grid}
      .bm-emergency button{min-height:38px;border-radius:10px;padding:7px 9px;font:800 10px/1.25 inherit;cursor:pointer}
      .bm-close-market{border:1px solid color-mix(in srgb,var(--lb-danger) 55%,transparent);background:color-mix(in srgb,var(--lb-danger) 13%,transparent);
        color:#fff}.bm-cancel-operation{border:1px solid color-mix(in srgb,var(--lb-accent-2) 45%,transparent);background:transparent;color:var(--lb-accent-2)}
      .bm-emergency button:disabled{opacity:.45;cursor:not-allowed}.bm-fab{display:none;align-items:center;gap:7px;border:1px solid color-mix(in srgb,var(--lb-accent) 42%,transparent);
        border-radius:999px;padding:10px 14px;background:var(--lb-bg);color:var(--lb-text);font-weight:850;cursor:pointer}
      .bm-compat{display:none!important}.bm-wrap.is-flash{animation:bm-lb-flash .75s ease-out}@keyframes bm-lb-flash{0%{filter:brightness(1)}35%{filter:brightness(1.35)}100%{filter:brightness(1)}}
      @media (max-width:480px){.bm-theme{width:min(350px,calc(100vw - 16px))}.bm-body{max-height:calc(100vh - 100px)}}
    `;
  }

  function buildHtml(fallbackLogoUrl) {
    const current = brand();
    const venue = escapeHtml(current.id || "betbra");
    const label = escapeHtml(current.label || "BetBra");
    const title = escapeHtml(current.title || label);
    const monogram = escapeHtml(current.monogram || label.slice(0, 2).toUpperCase());
    const logoUrl = escapeHtml(current.logoUrl || fallbackLogoUrl || "");

    return `
      <div class="bm-theme" data-layback-venue="${venue}">
      <div class="bm-head" data-drag>
        <div class="bm-brand">
          <span class="bm-brand-mark" data-brand-mark>
            <span class="bm-brand-monogram">${monogram}</span>
            <img class="bm-brand-logo" data-brand-logo src="${logoUrl}" alt="${label}">
          </span>
          <span class="bm-brand-copy"><strong>${title}</strong></span>
        </div>
        <div class="bm-head-actions">
          <button type="button" class="bm-icon-btn" data-min title="Minimizar">−</button>
          <button type="button" class="bm-icon-btn" data-hide title="Ocultar">×</button>
        </div>
      </div>

      <div class="bm-body" data-live>
        <section class="bm-card">
          <div class="bm-primary">
            <div><span class="bm-label">Saldo executável</span><strong class="bm-balance" data-balance>—</strong></div>
            <label class="bm-switch">
              <input type="checkbox" data-enabled aria-label="Varredura">
              <span class="bm-slider"></span>
            </label>
          </div>
          <div class="bm-sound-row">
            <span class="bm-label">Alerta sonoro</span>
            <label class="bm-switch bm-switch-sm">
              <input type="checkbox" data-sound data-sound-alerts aria-label="Som" checked>
              <span class="bm-slider"></span>
            </label>
          </div>
          <div class="bm-risk">
            <div class="bm-risk-head">
              <label for="tips3x3-layback-bank-pct">Uso da banca</label>
              <output data-bank-pct-value data-bankroll-pct-value for="tips3x3-layback-bank-pct">5%</output>
            </div>
            <input id="tips3x3-layback-bank-pct" type="range" min="1" max="100" step="1" value="5" data-stake-pct data-bankroll-pct aria-label="Responsabilidade percentual">
            <div class="bm-risk-scale"><span>1%</span><span>50%</span><span>100%</span></div>
          </div>
          <div class="bm-fixed-target"><span>Meta fixa</span><strong data-hud-meta>1%</strong></div>
        </section>

        <section class="bm-card bm-status-card is-watch" data-status-card>
          <div class="bm-status-copy"><strong data-status>Varredura</strong></div>
          <span class="bm-sync" data-sync>—</span>
        </section>

        <section class="bm-operations">
          <div class="bm-section-title"><span>Operações</span><strong data-hist-count>0</strong></div>
          <div class="bm-history-list" data-hist-list><span class="bm-hist-empty">Sem operações</span></div>
        </section>

        <div class="bm-emergency" aria-label="Emergência">
          <button type="button" class="bm-close-market" data-close-market>Encerrar</button>
          <button type="button" class="bm-cancel-operation" data-cancel-op-meta>Cancelar ordens</button>
        </div>
      </div>

      <div class="bm-compat" hidden aria-hidden="true">
        <span data-live-badge></span><span data-status-legacy></span><span data-status-sub></span><span data-log></span><span data-onoff></span>
        <span data-market-label></span><span data-match></span><span data-selection></span><span data-odd></span>
        <span data-score></span><span data-outcome></span><span data-sync-foot></span>
        <span data-hud-lay></span><span data-hud-back></span><span data-pnl></span><span data-roi></span>
        <span data-hud-live-lay></span><span data-hud-live-back></span><span data-market-sub></span>
        <span data-conf-pct></span><span data-bank-bal></span><span data-bank-liab></span><span data-bank-pct></span><span data-stake-hint></span>
        <span data-entry-title></span><span data-entry-phase></span><span data-entry-market></span>
        <span data-entry-sel></span><span data-entry-odd></span><span data-entry-stake></span>
        <span data-entry-value></span><span data-entry-back></span><span data-entry-id></span>
        <div class="bm-odds" data-odds-row><span data-live-lay-card></span><span data-live-back-card></span></div>
        <div data-meta-bar><span data-meta-fill></span></div><span data-conf-bar></span><span data-bank-bar></span>
        <div data-market-summary><span data-entry-active></span></div><div data-pct-row></div>
        <div data-settings-panel></div><div data-hist-pop hidden></div>
        <select data-odds><option value="any" selected></option></select>
        <select data-side><option value="lay" selected>Lay</option></select>
        <select data-flow><option value="lay_back" selected>Lay → Back</option></select>
        <input type="checkbox" data-warmup checked><input type="checkbox" data-strip checked>
        <input type="checkbox" data-auto-stake checked><input type="checkbox" data-auto-back checked>
        <input type="checkbox" data-reoffer checked><input type="text" data-stake value="">
        <input type="hidden" data-stake-fixed-er value="500"><input type="hidden" data-stake-fixed-lc value="1001">
        <input type="hidden" data-reserved-lc value="1001"><input type="hidden" data-stake-pct-over value="5">
        <input type="hidden" data-stake-pct-over45 value="5"><input type="hidden" data-stake-pct-qov value="5">
        <input type="hidden" data-stake-pct-lolp value="5"><input type="hidden" data-profit-pct value="1">
        <input type="hidden" data-lay-target value="50"><input type="hidden" data-back-target value="">
        <span data-trade-hint></span><span data-reoffer-hint></span>
        <button type="button" data-bet></button><button type="button" data-bet-back></button>
        <button type="button" data-cancel-op></button><button type="button" data-power></button>
        <button type="button" data-settings></button><button type="button" data-settings-back></button>
        <button type="button" data-open-market></button><button type="button" data-save-stake></button>
        <button type="button" data-apply-stake></button><button type="button" data-history></button>
        <button type="button" data-hist-clear></button><button type="button" data-hist-close></button>
      </div>

      <button class="bm-fab" type="button" data-expand>${title}</button>
      </div>
    `;
  }

  self.__BA_HUD_UI__ = { panelCss, buildHtml };
})();
