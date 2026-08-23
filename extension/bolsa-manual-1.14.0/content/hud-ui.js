/**
 * Tips3x3 LIVE TRADER — CSS + HTML do HUD.
 * Carregado antes de bolsa.js (content script).
 */
(() => {
  function panelCss() {
    return `
      :host, .bm-wrap {
        --bg: #070707;
        --card: #111315;
        --elev: #1B1E22;
        --text: #FFFFFF;
        --muted: #A7ABB3;
        --neon: #D9FF00;
        --neon-dim: rgba(217,255,0,.15);
        --neon-glow: rgba(217,255,0,.08);
        --blue: #5B8CFF;
        --danger: #FF5C4D;
        --ok: #5ADF8A;
        all: initial;
        font-family: "Sora", "Segoe UI", system-ui, -apple-system, sans-serif;
        color: var(--text);
        font-size: 13px;
        pointer-events: auto !important;
      }
      .bm-wrap {
        display: block;
        width: 580px;
        max-width: calc(100vw - 24px);
        pointer-events: auto !important;
        background:
          radial-gradient(520px 160px at 0% 0%, rgba(217,255,0,.07), transparent 55%),
          linear-gradient(180deg, #0c0c0c 0%, var(--bg) 100%);
        border: 1px solid var(--neon-dim);
        border-radius: 16px;
        box-shadow: 0 18px 50px rgba(0,0,0,.65), 0 0 25px var(--neon-glow);
        overflow: hidden;
        position: relative;
        transition: box-shadow .35s ease, border-color .35s ease;
      }
      .bm-wrap.is-flash {
        border-color: rgba(217,255,0,.55);
        box-shadow: 0 18px 50px rgba(0,0,0,.65), 0 0 40px rgba(217,255,0,.28);
      }
      .bm-wrap.is-armed { border-color: rgba(217,255,0,.35); }
      .bm-wrap.collapsed { width: auto; background: transparent; border: 0; box-shadow: none; }
      .bm-wrap.collapsed .bm-head,
      .bm-wrap.collapsed .bm-live,
      .bm-wrap.collapsed .bm-settings,
      .bm-wrap.collapsed .bm-hist-pop { display:none !important; }
      .bm-wrap.collapsed .bm-fab { display:inline-flex; }

      .bm-head {
        display: flex; align-items: center; justify-content: space-between;
        gap: 8px; padding: 12px 14px 10px; cursor: move; user-select: none;
        border-bottom: 1px solid rgba(255,255,255,.06);
      }
      .bm-head-left { display:flex; align-items:center; gap:10px; min-width:0; flex:1; }
      .bm-brand-logo {
        display:block; height:26px; width:auto; max-width:140px;
        object-fit:contain; pointer-events:none;
      }
      .bm-live-badge {
        display:inline-flex; align-items:center; gap:6px;
        margin-left:auto; padding:4px 9px; border-radius:999px;
        background: rgba(217,255,0,.08); border: 1px solid var(--neon-dim);
        color: var(--neon); font-size:10px; font-weight:800; letter-spacing:.08em;
      }
      .bm-live-badge.off {
        color: var(--muted); background: rgba(255,255,255,.04); border-color: rgba(255,255,255,.08);
      }
      .bm-live-dot {
        width:7px; height:7px; border-radius:50%; background: var(--neon);
        box-shadow: 0 0 8px rgba(217,255,0,.8);
      }
      .bm-live-badge:not(.off) .bm-live-dot { animation: bm-pulse 1.4s ease-in-out infinite; }
      .bm-live-badge.off .bm-live-dot { background:#666; box-shadow:none; animation:none; }
      @keyframes bm-pulse {
        0%,100% { opacity:1; transform:scale(1); }
        50% { opacity:.45; transform:scale(.85); }
      }
      .bm-head-actions { display:flex; gap:4px; }
      .bm-icon-btn {
        border:1px solid rgba(255,255,255,.08); background: var(--elev); color:#fff;
        width:28px; height:28px; border-radius:9px; cursor:pointer; font-size:13px; line-height:1;
      }
      .bm-icon-btn:hover { border-color: var(--neon-dim); color: var(--neon); }
      .bm-icon-btn.active { border-color: var(--neon); color: var(--neon); background: rgba(217,255,0,.08); }
      .bm-hist-btn { position:relative; font-size:10px; font-weight:700; letter-spacing:.02em; width:auto; min-width:28px; padding:0 6px; }
      .bm-hist-badge {
        position:absolute; top:-4px; right:-4px; min-width:14px; height:14px;
        padding:0 3px; border-radius:999px; background: var(--neon); color:#070707;
        font-size:9px; line-height:14px; text-align:center; font-weight:800;
      }

      .bm-live, .bm-settings { padding: 10px 12px 12px; }
      .bm-settings { display:none; max-height: min(70vh, 560px); overflow:auto; }
      .bm-wrap.is-settings .bm-live { display:none; }
      .bm-wrap.is-settings .bm-settings { display:block; }
      .bm-wrap.is-settings { width: 420px; }

      /* Live: uma coluna, quadros empilhados em linhas */
      .bm-live-grid {
        display: flex;
        flex-direction: column;
        gap: 8px;
        margin-bottom: 10px;
      }
      .bm-live-col {
        display: flex;
        flex-direction: column;
        gap: 8px;
        min-width: 0;
      }
      .bm-live-col .bm-card,
      .bm-live-col .bm-odds { margin-bottom: 0; }
      .bm-live-actions {
        display: grid;
        grid-template-columns: 1.2fr 1fr;
        gap: 8px;
        align-items: stretch;
      }
      .bm-live-actions .bm-cta,
      .bm-live-actions .bm-cta-secondary { margin-top: 0; width: 100%; }
      @media (max-width: 620px) {
        .bm-wrap { width: min(580px, calc(100vw - 16px)); }
        .bm-live-actions { grid-template-columns: 1fr; }
      }

      .bm-sync-row {
        display:flex; align-items:center; justify-content:space-between;
        margin: -2px 0 12px; padding: 0 2px; gap:8px;
      }
      .bm-sync-row span { color: var(--muted); font-size:10px; letter-spacing:.1em; text-transform:uppercase; font-weight:700; }
      .bm-sync-row strong { color: var(--neon); font-size:12px; font-variant-numeric: tabular-nums; }
      .bm-sync-meta { display:flex; align-items:center; gap:8px; min-width:0; }
      .bm-power-btn {
        border:1px solid rgba(255,255,255,.12); background: var(--elev); color: var(--muted);
        border-radius:999px; padding:6px 12px; font-size:10px; font-weight:800;
        letter-spacing:.08em; text-transform:uppercase; cursor:pointer; flex-shrink:0;
        transition: border-color .2s ease, background .2s ease, color .2s ease, box-shadow .2s ease;
      }
      .bm-power-btn:hover { border-color: rgba(255,255,255,.25); color: var(--text); }
      .bm-power-btn.is-on {
        color: #070707; background: var(--neon); border-color: var(--neon);
        box-shadow: 0 0 16px rgba(217,255,0,.28);
      }
      .bm-power-btn.is-off {
        color: var(--muted); background: rgba(255,255,255,.03);
      }
      .bm-live-badge { cursor:pointer; }

      .bm-stats { display:grid; grid-template-columns: 1.15fr 1fr .85fr; gap:8px; margin-bottom:10px; }
      .bm-stat {
        background: var(--card); border: 1px solid var(--neon-dim); border-radius: 12px;
        padding: 8px 10px; box-shadow: 0 0 18px var(--neon-glow); min-width: 0;
      }
      .bm-stat em {
        display:block; font-style:normal; color:var(--muted); font-size:9px;
        letter-spacing:.1em; text-transform:uppercase; font-weight:700; margin-bottom:4px;
      }
      .bm-stat strong {
        display:block; font-size:15px; font-weight:800; color: var(--neon);
        font-variant-numeric: tabular-nums; letter-spacing:-.01em; white-space:nowrap;
        overflow:hidden; text-overflow:ellipsis;
      }
      .bm-stat strong.muted { color: var(--muted); font-weight:700; font-size:13px; }
      .bm-stat strong.pos { color: var(--ok); text-shadow: 0 0 12px rgba(90,223,138,.25); }
      .bm-stat strong.neg { color: var(--danger); }

      .bm-card {
        background: var(--card); border-radius: 12px; padding: 10px;
        margin-bottom: 8px; border: 1px solid var(--neon-dim);
        box-shadow: 0 0 22px var(--neon-glow);
      }
      .bm-card-label {
        display:block; color:var(--muted); font-size:9px; letter-spacing:.12em;
        text-transform:uppercase; font-weight:700; margin-bottom:6px;
      }

      .bm-market-summary {
        padding: 8px 10px;
        min-height: 0;
        display: flex;
        flex-direction: column;
        gap: 6px;
      }
      .bm-market-summary.is-active {
        border-color: rgba(217,255,0,.35);
        box-shadow: inset 0 0 0 1px rgba(217,255,0,.08);
        padding: 8px 10px;
      }
      .bm-market-summary .bm-card-label { margin-bottom: 0; }
      .bm-market-summary .bm-market-sub {
        font-size: 11px;
        font-weight: 600;
        color: var(--text);
        line-height: 1.3;
      }
      .bm-market-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .bm-market-head > div:first-child .bm-card-label { margin-bottom: 2px; }
      .bm-market-sub { margin: 0; color: var(--muted); font-size: 10px; line-height: 1.3; }
      .bm-market-summary.is-active .bm-market-idle { display: none; }
      /* Slip compacto — estilo bilhete do site */
      .bm-entry-active {
        display: none;
        margin: 0;
        padding: 8px 9px;
        border-radius: 10px;
        background: rgba(255, 120, 140, 0.1);
        border: 1px solid rgba(255, 140, 160, 0.28);
      }
      .bm-market-summary.is-active .bm-entry-active { display: block; }
      .bm-slip-head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 4px;
      }
      .bm-slip-head strong[data-entry-title] {
        font-size: 12px;
        font-weight: 800;
        color: var(--text);
        line-height: 1.25;
        min-width: 0;
      }
      .bm-slip-phase {
        flex-shrink: 0;
        font-size: 9px;
        font-weight: 800;
        letter-spacing: .04em;
        text-transform: uppercase;
        color: #FFB020;
        white-space: nowrap;
      }
      .bm-slip-mkt {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 8px;
        font-size: 11px;
        font-weight: 700;
        color: var(--muted);
        margin-bottom: 7px;
        line-height: 1.25;
      }
      .bm-slip-mkt [data-entry-market] { color: var(--text); }
      .bm-slip-metrics {
        display: grid;
        grid-template-columns: 1fr 1fr 1fr;
        gap: 6px;
        padding: 6px 0;
        border-top: 1px solid rgba(255,255,255,.08);
        border-bottom: 1px solid rgba(255,255,255,.08);
      }
      .bm-slip-metrics > div {
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .bm-slip-metrics em {
        font-style: normal;
        font-size: 8px;
        font-weight: 700;
        letter-spacing: .08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .bm-slip-metrics strong {
        font-size: 13px;
        font-weight: 800;
        color: var(--text);
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .bm-slip-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 4px 10px;
        margin-top: 6px;
        font-size: 10px;
        color: var(--muted);
      }
      .bm-slip-foot strong {
        color: var(--neon);
        font-weight: 700;
        font-variant-numeric: tabular-nums;
      }
      .bm-stack-row {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 10px;
        padding: 2px 0;
      }
      .bm-stack-row em {
        font-style: normal;
        font-size: 9px;
        font-weight: 700;
        letter-spacing: .08em;
        text-transform: uppercase;
        color: var(--muted);
      }
      .bm-stack-row strong {
        font-size: 12px;
        font-weight: 800;
        color: var(--text);
        font-variant-numeric: tabular-nums;
        text-align: right;
      }
      .bm-market-toggles {
        display:flex; flex-direction:column; gap:3px; margin-top:0;
      }
      .bm-market-toggle {
        display:flex; align-items:center; justify-content:space-between; gap:6px;
        padding:4px 8px; border-radius:8px; min-height:28px;
        background: rgba(255,255,255,.03); border:1px solid rgba(255,255,255,.06);
        transition: border-color .2s ease, background .2s ease, opacity .2s ease;
      }
      .bm-market-toggle.is-on {
        border-color: rgba(217,255,0,.28); background: rgba(217,255,0,.05);
      }
      .bm-market-toggle.is-off { opacity:.55; }
      .bm-market-toggle.is-locked { cursor:not-allowed; }
      .bm-market-toggle.is-locked .bm-switch { opacity:.6; }
      .bm-market-toggle > span:first-child {
        display:flex; align-items:baseline; flex-wrap:wrap; gap:4px 6px;
        min-width:0; font-size:11px; font-weight:700; color:var(--text); letter-spacing:.01em;
        line-height:1.2;
      }
      .bm-market-toggle em {
        display:inline; font-style:normal; font-size:8px; color:var(--muted);
        letter-spacing:.04em; text-transform:uppercase; margin:0; font-weight:600;
      }
      .bm-market-toggle .bm-switch { width:32px; height:18px; flex-shrink:0; }
      .bm-market-toggle .bm-slider::before {
        width:12px; height:12px; left:3px; top:3px;
      }
      .bm-market-toggle .bm-switch input:checked + .bm-slider::before {
        transform: translateX(14px);
      }
      .bm-conf { width:48px; text-align:center; flex-shrink:0; padding-top:0; }
      .bm-conf span {
        display:block; color:var(--muted); font-size:8px; letter-spacing:.1em;
        text-transform:uppercase; font-weight:700; margin-bottom:4px;
      }
      .bm-conf-bar {
        height:4px; border-radius:999px; background: rgba(255,255,255,.08); overflow:hidden; margin-bottom:4px;
      }
      .bm-conf-bar i {
        display:block; height:100%; width:0%; background: var(--neon);
        box-shadow: 0 0 8px rgba(217,255,0,.5); transition: width .4s ease;
      }
      .bm-conf strong { color: var(--neon); font-size:11px; font-weight:800; }

      .bm-odds {
        display:grid; grid-template-columns: 1fr auto 1fr; gap:8px; align-items:stretch;
        margin-bottom:0;
      }
      .bm-odd-card {
        background: var(--card); border: 1px solid var(--neon-dim); border-radius: 12px;
        padding: 10px 8px; text-align:center; box-shadow: 0 0 18px var(--neon-glow);
        transition: border-color .25s ease, box-shadow .25s ease;
      }
      .bm-odd-card.back { border-color: rgba(91,140,255,.25); box-shadow: none; }
      .bm-odd-card.is-armed {
        border-color: rgba(217,255,0,.55);
        box-shadow: 0 0 14px rgba(217,255,0,.18);
      }
      .bm-odd-card.has-entry {
        border-color: rgba(217,255,0,.45);
      }
      .bm-odd-card.back.has-entry {
        border-color: rgba(91,140,255,.45);
      }
      .bm-odds.is-empty .bm-odd-card {
        opacity: .45;
        box-shadow: none;
        border-color: rgba(255,255,255,.08);
      }
      .bm-odds.is-empty .bm-odd-card strong {
        color: var(--muted);
        font-size: 22px;
      }
      .bm-odd-card em {
        display:block; font-style:normal; color:var(--muted); font-size:9px;
        letter-spacing:.12em; text-transform:uppercase; font-weight:700; margin-bottom:6px;
      }
      .bm-odd-card strong {
        display:block; font-size:22px; font-weight:800; font-variant-numeric: tabular-nums;
        letter-spacing:-.02em; line-height:1;
      }
      .bm-odd-card.lay strong { color: var(--neon); }
      .bm-odd-card.back strong { color: var(--blue); }
      .bm-odd-card strong.tick { animation: bm-tick .35s ease; }
      @keyframes bm-tick {
        0% { transform: translateY(4px); opacity:.4; }
        100% { transform: none; opacity:1; }
      }
      .bm-odds-mid {
        display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px;
        color: var(--muted); font-size:9px; letter-spacing:.1em; text-transform:uppercase; font-weight:700;
      }
      .bm-odds-mid i {
        width:1px; height:14px; background: linear-gradient(180deg, transparent, var(--neon), transparent);
        display:block;
      }

      .bm-meta-row {
        display:flex; align-items:baseline; justify-content:space-between; gap:8px; margin-bottom:8px;
      }
      .bm-meta-row strong {
        font-size:22px; font-weight:800; color: var(--neon); font-variant-numeric: tabular-nums;
      }
      .bm-bar {
        height:8px; border-radius:999px; background: rgba(255,255,255,.06); overflow:hidden;
      }
      .bm-bar i {
        display:block; height:100%; width:8%;
        background: linear-gradient(90deg, rgba(217,255,0,.35), var(--neon));
        box-shadow: 0 0 12px rgba(217,255,0,.45);
        transition: width .45s ease;
      }
      .bm-bar.is-full i { width:100% !important; background: var(--neon); }

      .bm-status-card {
        display:flex; flex-wrap:wrap; align-items:center; gap:10px; padding:10px;
      }
      .bm-status-dot { width:10px; height:10px; border-radius:50%; background: var(--muted); flex-shrink:0; }
      .bm-status-card > div:not(.bm-status-actions) { flex:1; min-width:0; }
      .bm-status-card.is-watch .bm-status-dot { background: var(--neon); box-shadow: 0 0 10px rgba(217,255,0,.7); animation: bm-pulse 1.4s ease-in-out infinite; }
      .bm-status-card.is-sent .bm-status-dot { background: var(--blue); box-shadow: 0 0 10px rgba(91,140,255,.6); }
      .bm-status-card.is-wait .bm-status-dot { background: #FFB020; box-shadow: 0 0 10px rgba(255,176,32,.5); animation: bm-pulse 1.1s ease-in-out infinite; }
      .bm-status-card.is-green .bm-status-dot { background: var(--ok); box-shadow: 0 0 10px rgba(90,223,138,.6); }
      .bm-status-card.is-err .bm-status-dot { background: var(--danger); }
      .bm-status-main { margin:0; font-size:13px; font-weight:800; letter-spacing:.02em; text-transform:uppercase; }
      .bm-status-sub { margin:2px 0 0; color:var(--muted); font-size:11px; line-height:1.35; }
      .bm-status-actions {
        display:none; width:100%; margin-top:2px;
      }
      .bm-wrap.is-trading .bm-status-actions { display:flex; }
      .bm-cancel-op {
        appearance:none; cursor:pointer; width:100%;
        border:1px solid rgba(255,77,109,.45); background:rgba(255,77,109,.1);
        color:#ff7a8a; font:700 10px/1 var(--font, inherit);
        letter-spacing:.05em; text-transform:uppercase;
        padding:8px 10px; border-radius:10px;
      }
      .bm-cancel-op:hover { background:rgba(255,77,109,.2); border-color:rgba(255,77,109,.7); }
      .bm-cancel-op:disabled { opacity:.45; cursor:default; }

      .bm-event-title { margin:0; font-size:14px; font-weight:700; line-height:1.3; }
      .bm-event-score-row {
        display:flex; align-items:center; justify-content:space-between; gap:8px;
        margin:8px 0 0;
      }
      .bm-score {
        font-size:18px; font-weight:800; color: var(--neon);
        font-variant-numeric: tabular-nums; letter-spacing:.02em;
      }
      .bm-outcome {
        font-size:10px; font-weight:800; letter-spacing:.04em; text-transform:uppercase;
        color: var(--muted); text-align:right; max-width:64%; line-height:1.3;
      }
      .bm-outcome.is-green { color: var(--ok); }
      .bm-outcome.is-red { color: var(--danger); }
      .bm-outcome.is-wait { color: #F0A500; }
      .bm-event-meta {
        display:flex; flex-wrap:wrap; align-items:center; gap:8px 10px; margin-top:8px; color:var(--muted); font-size:11px;
      }
      .bm-event-meta strong { color: var(--text); font-weight:700; }
      .bm-event-meta .lay { color: var(--neon); }
      .bm-event-odd-row {
        display:inline-flex; align-items:center; gap:8px; flex-wrap:wrap;
      }
      .bm-close-mkt {
        display:none; appearance:none; cursor:pointer;
        border:1px solid rgba(240,165,0,.45); background:rgba(240,165,0,.12);
        color:#F0A500; font:700 9px/1 var(--font, inherit);
        letter-spacing:.04em; text-transform:uppercase;
        padding:5px 8px; border-radius:8px;
      }
      .bm-close-mkt:hover { background:rgba(240,165,0,.22); border-color:rgba(240,165,0,.7); }
      .bm-close-mkt:disabled { opacity:.45; cursor:default; }
      .bm-wrap.is-trading .bm-close-mkt { display:inline-flex; }
      .bm-cancel-mkt {
        border-color: rgba(255,77,109,.45); background:rgba(255,77,109,.1); color:#ff7a8a;
      }
      .bm-cancel-mkt:hover { background:rgba(255,77,109,.2); border-color:rgba(255,77,109,.7); }

      .bm-bank-grid {
        display: flex;
        flex-direction: column;
        gap: 0;
      }
      .bm-bank-grid > div {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: 10px;
        padding: 5px 0;
        border-bottom: 1px solid rgba(255,255,255,.06);
      }
      .bm-bank-grid > div:last-child { border-bottom: 0; }
      .bm-bank-grid em {
        display: block;
        font-style: normal;
        color: var(--muted);
        font-size: 9px;
        letter-spacing: .08em;
        text-transform: uppercase;
        font-weight: 700;
        margin: 0;
      }
      .bm-bank-grid strong {
        font-size: 13px;
        font-weight: 800;
        color: var(--text);
        font-variant-numeric: tabular-nums;
        text-align: right;
      }
      .bm-bank-grid .bm-bank-pct {
        font-size: 13px;
        font-weight: 800;
        color: var(--neon);
        text-align: right;
        width: auto;
      }
      .bm-bank-pct { text-align:right; color: var(--neon); font-size:16px; font-weight:800; }

      .bm-cta {
        width:100%; border:0; border-radius:12px; padding:12px 12px; margin-top:2px;
        background: var(--neon); color: #070707; font-size:13px; font-weight:800;
        letter-spacing:.06em; text-transform:uppercase; cursor:pointer;
        box-shadow: 0 0 22px rgba(217,255,0,.25);
      }
      .bm-cta:hover { filter: brightness(1.05); }
      .bm-cta:active { transform: scale(.98); }
      .bm-cta.is-back {
        background: linear-gradient(90deg, #1a4d8c, #5B8CFF); color:#fff;
        box-shadow: 0 0 22px rgba(91,140,255,.25);
      }
      .bm-cta:disabled { opacity:.45; cursor:not-allowed; box-shadow:none; }
      .bm-cta-secondary {
        width:100%; margin-top:0; border:1px solid rgba(255,255,255,.1);
        background: transparent; color: var(--muted); border-radius:10px;
        padding:10px; font-size:11px; font-weight:700; cursor:pointer; letter-spacing:.04em;
      }
      .bm-cta-secondary:hover { color: var(--text); border-color: rgba(255,255,255,.2); }
      .bm-foot-sync { margin: 8px 2px 0; color: var(--muted); font-size:10px; text-align:center; }
      .bm-foot-sync strong { color: var(--text); }

      .bm-row { display:flex; align-items:center; justify-content:space-between; gap:10px; }
      .bm-row.sub { margin-top: 12px; }
      .bm-label { display:block; color:var(--muted); font-size:11px; margin-bottom:6px; }
      select, input[type="text"], input[type="number"] {
        width:100%; box-sizing:border-box; border:1px solid rgba(255,255,255,.08);
        border-radius:10px; background: var(--elev); color:var(--text);
        padding:10px 12px; font:inherit;
      }
      select:focus, input:focus { outline: none; border-color: var(--neon-dim); }
      .bm-switch { position:relative; width:42px; height:24px; display:inline-block; }
      .bm-switch input { opacity:0; width:0; height:0; }
      .bm-slider {
        position:absolute; inset:0; background:#2a2e34; border-radius:999px; cursor:pointer; transition:.2s;
      }
      .bm-slider::before {
        content:""; position:absolute; width:18px; height:18px; left:3px; top:3px;
        background:#fff; border-radius:50%; transition:.2s;
      }
      .bm-switch input:checked + .bm-slider { background: var(--neon); }
      .bm-switch input:checked + .bm-slider::before { transform: translateX(18px); background:#070707; }
      .bm-stake-mode { display:flex; gap:6px; margin:6px 0 8px; }
      .bm-stake-mode button {
        flex:1; border:1px solid rgba(255,255,255,.1); background: var(--elev); color:#ccc;
        border-radius:8px; padding:6px 8px; font-size:11px; cursor:pointer;
      }
      .bm-stake-mode button.active {
        background: rgba(217,255,0,.12); border-color: var(--neon); color: var(--neon); font-weight:700;
      }
      .bm-stake-hint { margin:6px 0 0; font-size:11px; color:var(--muted); }
      .bm-trade-grid { display:grid; grid-template-columns:1fr 1fr 1fr; gap:6px; margin-top:8px; }
      .bm-trade-grid input { width:100%; box-sizing:border-box; }
      .bm-trade-grid input[readonly] { color: var(--blue); font-weight:700; }
      .bm-trade-hint { margin:8px 0 0; font-size:11px; color:var(--muted); }
      .bm-stake-row { display:grid; grid-template-columns: 1fr auto auto; gap:6px; align-items:center; }
      .bm-mini {
        border:1px solid rgba(255,255,255,.08); border-radius:8px; padding:10px 12px; cursor:pointer;
        background: var(--elev); color:#fff; font-weight:700; font-size:12px;
      }
      .bm-mini.primary { background: var(--neon); color:#070707; border-color: transparent; }
      .bm-settings-head {
        display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:12px;
      }
      .bm-settings-head h2 {
        margin:0; font-size:13px; font-weight:800; letter-spacing:.08em; text-transform:uppercase;
      }
      .bm-hidden-settings[hidden] { display:none !important; }

      .bm-hist-pop {
        position:absolute; inset:0; z-index:40;
        display:none; flex-direction:column;
        background:rgba(7,7,7,.98); border-radius:18px; overflow:hidden;
        pointer-events:auto;
      }
      .bm-hist-pop.is-open { display:flex !important; }
      .bm-hist-pop[hidden] { display:none !important; }
      .bm-hist-top {
        display:flex; align-items:center; justify-content:space-between;
        gap:8px; padding:12px; border-bottom:1px solid rgba(255,255,255,.08);
        flex-shrink:0;
      }
      .bm-hist-top h2 { margin:0; font-size:13px; font-weight:700; }
      .bm-hist-actions { display:flex; gap:6px; }
      .bm-hist-list {
        flex:1; min-height:180px; overflow:auto; padding:10px 12px 14px;
        display:flex; flex-direction:column; gap:8px;
      }
      .bm-hist-empty { margin:20px 0; text-align:center; color:var(--muted); font-size:12px; }
      .bm-hist-item {
        background:var(--card); border-radius:12px; padding:10px;
        border:1px solid rgba(255,255,255,.05);
      }
      .bm-hist-item header { display:flex; align-items:center; gap:6px; margin-bottom:6px; }
      .bm-hist-item time { margin-left:auto; color:var(--muted); font-size:10px; }
      .bm-hist-side {
        font-size:10px; font-weight:800; letter-spacing:.04em;
        padding:2px 6px; border-radius:999px;
      }
      .bm-hist-side.lay { background:rgba(217,255,0,.12); color:var(--neon); }
      .bm-hist-side.back { background:rgba(91,140,255,.18); color:#9bbcff; }
      .bm-hist-status { font-size:10px; color:var(--muted); text-transform:uppercase; }
      .bm-hist-event { margin:0 0 4px; font-size:12px; font-weight:600; color:var(--text); line-height:1.3; }
      .bm-hist-meta { margin:0; font-size:11px; color:var(--muted); }
      .bm-hist-meta strong { color: var(--neon); }
      .bm-hist-note { margin:4px 0 0; font-size:10px; color:#c9a227; }

      .bm-fab {
        display:none; align-items:center; justify-content:center;
        border:1px solid var(--neon-dim); border-radius:999px; padding:10px 14px;
        background:#111315; cursor:pointer;
        box-shadow: 0 12px 30px rgba(0,0,0,.45), 0 0 18px var(--neon-glow);
      }
      .bm-fab-logo { display:block; height:20px; width:auto; max-width:120px; object-fit:contain; }
      .bm-legacy-status, .bm-legacy-log, .bm-legacy-onoff, .bm-legacy-market-label, .bm-legacy-bet-back { display:none !important; }
    `;
  }

  function buildHtml(logoUrl) {
    return `
      <div class="bm-head" data-drag>
        <div class="bm-head-left">
          <img class="bm-brand-logo" src="${logoUrl}" alt="tips3x3" />
          <span class="bm-live-badge off" data-live-badge title="Automação">
            <i class="bm-live-dot"></i> LIVE
          </span>
        </div>
        <div class="bm-head-actions">
          <button type="button" class="bm-icon-btn" data-settings title="Configurações">⚙</button>
          <button type="button" class="bm-icon-btn bm-hist-btn" data-history title="Histórico da sessão">
            Hist
            <span class="bm-hist-badge" data-hist-count hidden>0</span>
          </button>
          <button type="button" class="bm-icon-btn" data-min title="Minimizar">–</button>
          <button type="button" class="bm-icon-btn" data-hide title="Ocultar">×</button>
        </div>
      </div>

      <div class="bm-hist-pop" data-hist-pop hidden>
        <div class="bm-hist-top">
          <h2>Histórico</h2>
          <div class="bm-hist-actions">
            <button type="button" class="bm-mini" data-hist-clear>Limpar</button>
            <button type="button" class="bm-mini primary" data-hist-close>Fechar</button>
          </div>
        </div>
        <div class="bm-hist-list" data-hist-list></div>
      </div>

      <div class="bm-live" data-live>
        <div class="bm-sync-row">
          <div class="bm-sync-meta">
            <span>Sync</span>
            <strong data-sync>—</strong>
          </div>
          <button type="button" class="bm-power-btn is-off" data-power title="Ligar / desligar extensão">
            Extensão OFF
          </button>
        </div>

        <div class="bm-stats">
          <div class="bm-stat">
            <em>Saldo</em>
            <strong class="muted" data-balance>R$ —</strong>
          </div>
          <div class="bm-stat">
            <em>Lucro hoje</em>
            <strong class="muted" data-pnl>R$ —</strong>
          </div>
          <div class="bm-stat">
            <em>ROI</em>
            <strong class="muted" data-roi>—</strong>
          </div>
        </div>

        <div class="bm-live-grid">
          <div class="bm-live-col">
            <section class="bm-card bm-status-card is-watch" data-status-card>
              <i class="bm-status-dot"></i>
              <div>
                <p class="bm-status-main" data-status>Aguardando</p>
                <p class="bm-status-sub" data-status-sub>Ative a automação ou envie o LAY</p>
              </div>
              <div class="bm-status-actions">
                <button
                  type="button"
                  class="bm-cancel-op"
                  data-cancel-op
                  title="Cancela ofertas abertas (Lay/Back unmatched) e para de aguardar o alvo"
                >
                  Cancelar operação aguardando
                </button>
              </div>
            </section>

            <section class="bm-card bm-market-summary" data-market-summary>
              <div class="bm-market-head bm-market-idle">
                <div style="min-width:0;flex:1">
                  <span class="bm-card-label">Mercados ativos</span>
                  <p class="bm-market-sub" data-market-sub style="margin:0">—</p>
                </div>
                <div class="bm-conf" title="Confiança estimada da setup">
                  <span>Market</span>
                  <div class="bm-conf-bar"><i data-conf-bar></i></div>
                  <strong data-conf-pct>—</strong>
                </div>
              </div>
              <div class="bm-market-idle">
                <div class="bm-stack-row">
                  <em>Evento</em>
                  <strong class="bm-event-title" data-match style="font-size:12px">Nenhuma seleção</strong>
                </div>
                <div class="bm-stack-row">
                  <em>Seleção</em>
                  <strong data-selection style="font-size:11px">—</strong>
                </div>
              </div>
              <div class="bm-entry-active" data-entry-active>
                <div class="bm-slip-head">
                  <strong data-entry-title>Entrada ativa</strong>
                  <span class="bm-slip-phase" data-entry-phase>—</span>
                </div>
                <div class="bm-slip-mkt">
                  <span data-entry-market>—</span>
                  <span>·</span>
                  <span data-entry-sel>—</span>
                </div>
                <div class="bm-slip-metrics">
                  <div>
                    <em>Odd</em>
                    <strong data-entry-odd>—</strong>
                  </div>
                  <div>
                    <em>Stake</em>
                    <strong data-entry-stake>—</strong>
                  </div>
                  <div>
                    <em>Resp.</em>
                    <strong data-entry-value>—</strong>
                  </div>
                </div>
                <div class="bm-slip-foot">
                  <span>Alvo Back <strong data-entry-back>—</strong></span>
                  <span>ID <strong data-entry-id>—</strong></span>
                </div>
              </div>
            </section>

            <section class="bm-card">
              <span class="bm-card-label">Alvos do trade</span>
              <div class="bm-odds is-empty" data-odds-row style="margin-top:6px">
                <div class="bm-odd-card lay">
                  <em>Alvo · Lay</em>
                  <strong data-hud-lay>—</strong>
                </div>
                <div class="bm-odds-mid"><i></i>Trade<i></i></div>
                <div class="bm-odd-card back">
                  <em>Alvo · Back</em>
                  <strong data-hud-back>—</strong>
                </div>
              </div>
              <div class="bm-stack-row" style="margin-top:8px;border-top:1px solid rgba(255,255,255,.06);padding-top:8px">
                <em>Meta de lucro</em>
                <strong data-hud-meta>1%</strong>
              </div>
              <div class="bm-bar" data-meta-bar><i data-meta-fill style="width:8%"></i></div>
            </section>

            <section class="bm-card">
              <span class="bm-card-label">Último evento</span>
              <div class="bm-stack-row">
                <em>Placar</em>
                <strong data-score class="bm-score">—</strong>
              </div>
              <div class="bm-stack-row">
                <em>Resultado</em>
                <span data-outcome class="bm-outcome">—</span>
              </div>
              <div class="bm-stack-row">
                <em>Odd</em>
                <strong class="lay" data-odd>—</strong>
              </div>
              <div class="bm-event-odd-row" style="margin-top:8px">
                <button type="button" class="bm-close-mkt" data-close-market title="Sai no Back da cotação atual (não no alvo do trade)">
                  Encerrar manual
                </button>
                <button
                  type="button"
                  class="bm-close-mkt bm-cancel-mkt"
                  data-cancel-op-meta
                  title="Cancela ofertas abertas e para de aguardar o alvo"
                >
                  Cancelar
                </button>
              </div>
            </section>

            <section class="bm-card">
              <span class="bm-card-label">Gestão da banca</span>
              <div class="bm-bank-grid">
                <div>
                  <em>Banca</em>
                  <strong data-bank-bal>R$ —</strong>
                </div>
                <div>
                  <em>Resp. mercado</em>
                  <strong data-bank-liab>R$ —</strong>
                </div>
                <div>
                  <em>Exposição</em>
                  <strong class="bm-bank-pct" data-bank-pct>—</strong>
                </div>
              </div>
              <div class="bm-bar" style="margin-top:8px"><i data-bank-bar style="width:0%"></i></div>
            </section>
          </div>
        </div>

        <div class="bm-live-actions">
          <button type="button" class="bm-cta" data-bet>Entrada armada</button>
          <button type="button" class="bm-cta-secondary" data-open-market>Abrir mercado no jogo</button>
        </div>
        <p class="bm-foot-sync">Última sincronização · <strong data-sync-foot>—</strong></p>
      </div>

      <div class="bm-settings" data-settings-panel>
        <div class="bm-settings-head">
          <h2>Configuração</h2>
          <button type="button" class="bm-mini primary" data-settings-back>Voltar ao Live</button>
        </div>

        <section class="bm-card bm-row">
          <span>Ativar automação</span>
          <label class="bm-switch"><input type="checkbox" data-enabled /><span class="bm-slider"></span></label>
        </section>

        <section class="bm-card">
          <span class="bm-card-label">Mercados tips3x3 · painel</span>
          <div class="bm-market-toggles">
            <label class="bm-market-toggle is-on" data-mkt-row="lay_3_3">
              <span>Lay 3-3<em>Placar exato</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_3_3" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_qov">
              <span>QOV zebra<em>Any other da zebra · lay→back</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_qov" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_eventos_raros">
              <span>Eventos raros<em>CS lay ≥ 100 · hold</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_eventos_raros" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_lucro_certo">
              <span>Lucro certo<em>Placar já impossível · hold</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_lucro_certo" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_over_35">
              <span>Lay Over 3.5<em>Total · lay→back</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_over_35" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_over_45">
              <span>Lay Over 4.5<em>Total · lay→back</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_over_45" checked /><span class="bm-slider"></span></span>
            </label>
            <label class="bm-market-toggle is-on" data-mkt-row="lay_over_limit_pressure">
              <span>Over Limite · Pressão<em>Over 0.5–4.5 · lay→back</em></span>
              <span class="bm-switch"><input type="checkbox" data-mkt="lay_over_limit_pressure" checked /><span class="bm-slider"></span></span>
            </label>
          </div>
          <p class="bm-market-sub" data-market-sub-settings style="margin-top:8px">Sinais só entram nos mercados ligados</p>
        </section>

        <section class="bm-card">
          <div class="bm-hidden-settings" hidden aria-hidden="true">
            <label class="bm-label">Mudança de odd</label>
            <select data-odds>
              <option value="any" selected>Aceitar qualquer odd</option>
              <option value="higher">Só se melhorar</option>
              <option value="ask">Perguntar</option>
            </select>
            <div class="bm-row sub">
              <span>Warm-up (pré-carga)</span>
              <label class="bm-switch"><input type="checkbox" data-warmup checked /><span class="bm-slider"></span></label>
            </div>
            <div class="bm-row sub">
              <span>Remover barreiras UI</span>
              <label class="bm-switch"><input type="checkbox" data-strip checked /><span class="bm-slider"></span></label>
            </div>
            <div class="bm-row sub">
              <span>Auto aplicar stake</span>
              <label class="bm-switch"><input type="checkbox" data-auto-stake checked /><span class="bm-slider"></span></label>
            </div>
          </div>

          <label class="bm-label">Lado da ordem</label>
          <select data-side>
            <option value="lay" selected>Lay (contra)</option>
            <option value="back">Back (a favor)</option>
          </select>

          <label class="bm-label" style="margin-top:12px">Stake da entrada</label>
          <div class="bm-stake-mode">
            <button type="button" data-stake-mode="percent" class="active">% banca</button>
            <button type="button" data-stake-mode="fixed">Fixo R$</button>
          </div>
          <div class="bm-pct-row" data-pct-row>
            <label class="bm-label">Lay 3-3 · % banca</label>
            <input type="number" min="1" max="100" step="1" data-stake-pct value="50" />
            <label class="bm-label" style="margin-top:8px">QOV zebra · % banca</label>
            <input type="number" min="1" max="100" step="1" data-stake-pct-qov value="20" />
            <label class="bm-label" style="margin-top:8px">Lay Over 3.5 · % banca</label>
            <input type="number" min="1" max="100" step="1" data-stake-pct-over value="10" />
            <label class="bm-label" style="margin-top:8px">Lay Over 4.5 · % banca</label>
            <input type="number" min="1" max="100" step="1" data-stake-pct-over45 value="10" />
            <label class="bm-label" style="margin-top:8px">Over Limite · Pressão · % banca</label>
            <input type="number" min="1" max="100" step="1" data-stake-pct-lolp value="5" />
          </div>
          <label class="bm-label" style="margin-top:8px">Eventos raros · Fixo R$</label>
          <input type="number" min="1" step="1" inputmode="decimal" data-stake-fixed-er value="500" />
          <label class="bm-label" style="margin-top:8px">Lucro certo · Fixo R$</label>
          <input type="number" min="1" step="1" inputmode="decimal" data-stake-fixed-lc value="1001" />
          <label class="bm-label" style="margin-top:8px">Carteira reservada Lucro certo (R$)</label>
          <input type="number" min="0" step="1" inputmode="decimal" data-reserved-lc value="1001" />
          <p class="bm-stake-hint">Isolada: não entra em 3x3 / Eventos raros</p>
          <label class="bm-label" style="margin-top:8px">Valor Lay = Responsabilidade (R$)</label>
          <div class="bm-stake-row">
            <input type="text" inputmode="decimal" data-stake placeholder="% banca" />
            <button type="button" class="bm-mini" data-save-stake>Salvar</button>
            <button type="button" class="bm-mini primary" data-apply-stake>Aplicar</button>
          </div>
          <p class="bm-stake-hint" data-stake-hint>Lay 3-3 + Eventos raros · % banca</p>

          <label class="bm-label" style="margin-top:12px">Fluxo</label>
          <select data-flow>
            <option value="lay_back" selected>Lay → Back (trade)</option>
            <option value="lay">Só Lay</option>
          </select>
          <div class="bm-trade-grid">
            <div>
              <label class="bm-label">Lucro alvo %</label>
              <input type="number" min="0.1" max="100" step="0.1" inputmode="decimal" data-profit-pct placeholder="1" />
            </div>
            <div>
              <label class="bm-label">Odd alvo Lay</label>
              <input type="text" inputmode="decimal" data-lay-target placeholder="50" />
            </div>
            <div>
              <label class="bm-label">Odd alvo Back</label>
              <input type="text" data-back-target readonly placeholder="—" />
            </div>
          </div>
          <p class="bm-trade-hint" data-trade-hint>Lay 50 → Back ≈98 · lucro 1% (resp.)</p>
          <div class="bm-row sub">
            <span>Auto sair no alvo</span>
            <label class="bm-switch"><input type="checkbox" data-auto-back checked /><span class="bm-slider"></span></label>
          </div>
          <div class="bm-row sub">
            <span>Recolocar se cancelar</span>
            <label class="bm-switch"><input type="checkbox" data-reoffer checked /><span class="bm-slider"></span></label>
          </div>
          <p class="bm-stake-hint" data-reoffer-hint>Aguarda gatilho ENVIAR</p>
        </section>

        <button type="button" class="bm-cta bm-legacy-bet-back" data-bet-back tabindex="-1" aria-hidden="true">ENVIAR BACK</button>
        <div class="bm-legacy-status" data-status-legacy></div>
        <p class="bm-legacy-log" data-log>Aguardando…</p>
        <strong class="bm-legacy-onoff off" data-onoff>OFF</strong>
        <strong class="bm-legacy-market-label" data-market-label>—</strong>
      </div>

      <button type="button" class="bm-fab" data-expand title="tips3x3">
        <img class="bm-fab-logo" src="${logoUrl}" alt="tips3x3" />
      </button>
    `;
  }

  self.__BA_HUD_UI__ = { panelCss, buildHtml };
})();
