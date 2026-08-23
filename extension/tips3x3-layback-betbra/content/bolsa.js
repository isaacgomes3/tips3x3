(() => {
  // Só o frame principal — evita 2 painéis (main + iframe)
  if (window !== window.top) return;

  const HOST_SEL = "#ba-root-host, #bm-root-host";
  const existingHost = document.querySelector(HOST_SEL);

  // Singleton: content_scripts + showPanelOnTab (executeScript) não podem
  // rodar o bootstrap duas vezes — duplica HUD, listeners e apostas.
  if (window.__BA_MANUAL_LOADED__) {
    if (existingHost?.isConnected) return;
    // Flag órfã (host sumiu após reload da página/DOM) — permite rebuild.
    try {
      delete window.__BA_MANUAL_LOADED__;
    } catch {
      window.__BA_MANUAL_LOADED__ = false;
    }
  }
  window.__BA_MANUAL_LOADED__ = true;

  // Limpa HUD fantasma de injeção anterior.
  document.querySelectorAll(HOST_SEL).forEach((el) => el.remove());

  const STATE = {
    enabled: false,
    oddsPolicy: "any",
    warmup: true,
    stripBarriers: true,
    lastLog: "Aguardando…",
    panelVisible: true,
    savedStake: "100",
    /** percent = % da banca | fixed = valor fixo */
    stakeMode: "percent",
    /** Único ajuste do produto: responsabilidade por operação (% da banca disponível). */
    bankrollPct: 5,
    /** Alerta sonoro local para oportunidade, ordem e encerramento. */
    soundAlerts: true,
    /** % da banca Lay 3-3 (default 50) */
    stakePct: 50,
    /** % da banca Eventos raros / hold — legado, ver stakeFixedEr. */
    stakePctEr: 99,
    /** Stake fixa Eventos raros (responsabilidade R$) — igual ao Lucro certo. */
    stakeFixedEr: "500",
    /** Stake fixa Lucro certo (responsabilidade R$) */
    stakeFixedLc: "1001",
    /** Carteira isolada LC — não entra em 3x3 / Eventos raros. */
    reservedLucroCerto: "1001",
    /** Último kind do sinal tips3x3 (ex.: lucro-certo). */
    lastSignalKind: "",
    /** % da banca Lay Over 3.5 */
    stakePctOver: 10,
    /** % da banca Lay Over 4.5 — filtro independente do Over 3.5. */
    stakePctOver45: 10,
    /** % da banca Lay QOV zebra — filtro independente do Lay 3-3. */
    stakePctQov: 20,
    /** % da banca Lay Over Limite com Pressão (LOLP) — exposição curta. */
    stakePctLolp: 5,
    /** Campos que o usuário mudou à mão: default do admin não sobrescreve. */
    localOverrides: {},
    balance: null,
    balanceAt: 0,
    balanceVia: "",
    balanceError: "",
    autoApplyStake: true,
    useApi: true,
    lastApiOdd: "",
    liveLayOdds: null,
    liveBackOdds: null,
    liveOddsAt: 0,
    lastEventId: "",
    lastEventName: "",
    lastApiError: "",
    syncMs: null,
    syncOffsetMs: 0,
    preferredMarket: "lay_3_3",
    betSide: "lay",
    targetScore: "3-3",
    /** Quais sinais tips3x3 aceitar. */
    enabledMarkets: {
      lay_3_3: true,
      lay_eventos_raros: true,
      lay_over_35: true,
      lay_over_45: true,
      lay_over_limit_pressure: true,
    },
    /** lay = só lay | lay_back = entrada lay + saída back */
    flowMode: "lay_back",
    /** lucro alvo em % (1 = 1%) */
    profitPct: 1,
    layTargetOdds: "50",
    backTargetOdds: "",
    autoBack: true,
    /** Recoloca ordem se cancelada antes de casar na odd alvo */
    reofferIfCancelled: true,
    /** Só recoloca depois do gatilho ENVIAR (entrada) nesta página */
    entryTriggered: false,
    maxReoffers: 15,
    /** Cancela Lay não casado após este tempo (ms). Default 30s. */
    layMatchTimeoutMs: 30_000,
    trackedOffers: [],
    /**
     * Ledger anti-abandono: sobrevive a reload / clear acidental.
     * phase: attempted|unmatched|matched|awaiting_back|closed
     */
    activeTrade: null,
    /** Histórico só desta sessão (memória) */
    sessionHistory: [],
    historyOpen: false,
    tradePhase: "idle",
    openPosition: null,
    /** Entrada tips3x3 em andamento (antes do openPosition) — trava troca de aba. */
    entryInflight: false,
    /** Placar live { home, away, label } */
    liveScore: null,
    liveScoreAt: 0,
    /** Confirmação de placar crítico antes de liquidar (evita GREEN falso). */
    scoreConfirm: null,
    /** green_lay | red_no_back | green_trade | null */
    lastOutcome: null,
    lastOutcomeNote: "",
    statusNote: "",
    /** Timestamp em que a automação foi ligada (ignora sinais anteriores) */
    enabledAt: 0,
  };

  const MARKETS = {
    lay_3_3: {
      label: "Lay 3-3 (Placar exato)",
      patterns: [/placar\s*exato/i, /resultado\s*correto/i, /correct\s*score/i],
      category: [/gols?/i, /populares/i, /principais/i, /futebol/i],
      score: "3-3",
      side: "lay",
    },
    lay_qov: {
      label: "Lay QOV zebra (Any other)",
      patterns: [/placar\s*exato/i, /resultado\s*correto/i, /correct\s*score/i],
      category: [/gols?/i, /populares/i, /principais/i, /futebol/i],
      score: "QOV",
      side: "lay",
    },
    lay_eventos_raros: {
      label: "Eventos raros (CS lay ≥ 100)",
      patterns: [/placar\s*exato/i, /resultado\s*correto/i, /correct\s*score/i],
      category: [/gols?/i, /populares/i, /principais/i, /futebol/i],
      score: "CS",
      side: "lay",
      /** Hold até settle — sem green Back */
      hold: true,
    },
    lay_over_35: {
      label: "Lay Over 3.5",
      patterns: [/total/i, /over\s*\/\s*under/i, /mais\s*\/\s*menos/i],
      category: [/gols?/i, /populares/i],
      score: "Over 3.5",
      side: "lay",
    },
    lay_over_45: {
      label: "Lay Over 4.5",
      patterns: [/total/i, /over\s*\/\s*under/i, /mais\s*\/\s*menos/i],
      category: [/gols?/i, /populares/i],
      score: "Over 4.5",
      side: "lay",
    },
    lay_over_limit_pressure: {
      // Varre Over 0.5–4.5; a linha exata vem no score do sinal.
      label: "Lay Over Limite · Pressão",
      patterns: [/total/i, /over\s*\/\s*under/i, /mais\s*\/\s*menos/i],
      category: [/gols?/i, /populares/i],
      side: "lay",
    },
    match_odds: {
      label: "Match Odds / Resultado",
      patterns: [
        /match\s*odds/i,
        /resultado\s*(da\s*)?(partida|jogo|final)?/i,
        /^1\s*[x×]\s*2$/i,
        /vencedor\s*(do\s*)?jogo/i,
      ],
      category: [/populares/i, /principais/i, /futebol/i],
    },
    placar_exato: {
      label: "Placar exato",
      patterns: [/placar\s*exato/i, /resultado\s*correto/i, /correct\s*score/i],
      category: [/gols?/i, /populares/i, /principais/i],
    },
    total_gols: {
      label: "Total de gols",
      patterns: [
        /total\s*(de\s*)?gols?/i,
        /over\s*\/\s*under/i,
        /mais\s*\/\s*menos/i,
        /gols?\s*(mais|menos)/i,
      ],
      category: [/gols?/i, /populares/i],
    },
    ambos: {
      label: "Ambos marcam",
      patterns: [/ambos\s*marcam/i, /ambas\s*(as\s*)?equipes?/i, /both\s*teams?\s*to\s*score/i, /^btts$/i],
      category: [/gols?/i, /populares/i],
    },
    escanteios: {
      label: "Escanteios",
      patterns: [/escanteios?/i, /^corners?$/i],
      category: [/escanteios?/i, /especiais/i],
    },
    handicap: {
      label: "Handicap asiático",
      patterns: [/handicap\s*asi[aá]tico/i, /asian\s*handicap/i, /^handicap$/i],
      category: [/handicap/i, /populares/i],
    },
  };

  let soundContext = null;

  function unlockSound() {
    try {
      soundContext = soundContext || new AudioContext();
      if (soundContext.state === "suspended") void soundContext.resume();
    } catch {
      soundContext = null;
    }
  }

  function playSoundAlert(kind = "opportunity") {
    if (STATE.soundAlerts === false) return;
    try {
      unlockSound();
      if (!soundContext) return;
      const notes =
        kind === "exit" ? [660, 880, 1100] : kind === "order" ? [740, 980] : [880, 1180];
      const start = soundContext.currentTime;
      notes.forEach((frequency, index) => {
        const oscillator = soundContext.createOscillator();
        const gain = soundContext.createGain();
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start + index * 0.12);
        gain.gain.exponentialRampToValueAtTime(0.07, start + index * 0.12 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + index * 0.12 + 0.1);
        oscillator.connect(gain).connect(soundContext.destination);
        oscillator.start(start + index * 0.12);
        oscillator.stop(start + index * 0.12 + 0.11);
      });
    } catch {
      /* autoplay pode estar bloqueado até a primeira interação */
    }
  }

  function isOverSelection(score) {
    return /^over\s*[0-9]/i.test(String(score || "").trim());
  }

  /** LOLP também chega como "Over X"; só o kind do sinal o distingue. */
  function isLolpKind(kind) {
    return String(kind || "") === "lay-over-limit-pressure";
  }

  /**
   * Responsabilidade única do produto. Todos os sinais Lay→Back usam a mesma
   * percentagem da banca disponível; filtros não possuem mais banca própria.
   */
  function resolveStakePct(score, kind) {
    void score;
    void kind;
    const pct = Number(STATE.bankrollPct);
    return Number.isFinite(pct) && pct >= 1 && pct <= 100 ? pct : 5;
  }

  function isQovSelection(score) {
    const s = String(score || "").trim();
    return /^qov\b/i.test(s) || /any\s*other/i.test(s);
  }

  /** Placar exato H-A (ex.: 4-0), exceto rótulos especiais. */
  function isExactCsLabel(score) {
    return /^\d+\s*[-–—]\s*\d+$/.test(String(score || "").trim());
  }

  function overLineFromScore(score) {
    const m = String(score || "")
      .trim()
      .match(/^over\s*([0-9]+(?:[.,][0-9]+)?)/i);
    if (!m) return null;
    return Number(String(m[1]).replace(",", "."));
  }

  function marketKeyFromScore(score) {
    const s = String(score || "").trim();
    if (isQovSelection(s)) return "lay_qov";
    const overLine = overLineFromScore(s);
    if (overLine != null || isOverSelection(s)) return "lay_over_limit_pressure";
    if (s === "3-3") return "lay_3_3";
    if (isExactCsLabel(s)) return "lay_eventos_raros";
    return "lay_3_3";
  }

  const SIGNAL_MARKET_KEYS = [
    "lay_3_3",
    "lay_qov",
    "lay_eventos_raros",
    "lay_lucro_certo",
    "lay_over_35",
    "lay_over_45",
    "lay_over_limit_pressure",
  ];

  function defaultEnabledMarkets() {
    return {
      lay_3_3: true,
      lay_qov: true,
      lay_eventos_raros: false,
      lay_lucro_certo: false,
      lay_over_35: false,
      lay_over_45: false,
      lay_over_limit_pressure: true,
    };
  }

  function normalizeEnabledMarkets(raw) {
    void raw;
    // Allowlist técnica fixa. A interface não escolhe mais filtros isolados.
    return defaultEnabledMarkets();
  }

  function isMarketKeyEnabled(key) {
    const em = normalizeEnabledMarkets(STATE.enabledMarkets);
    const k = SIGNAL_MARKET_KEYS.includes(key) ? key : marketKeyFromScore(key);
    if (k === "lay_lucro_certo" || k === "lay_eventos_raros") return false;
    if (!SIGNAL_MARKET_KEYS.includes(k)) return false;
    return em[k] !== false;
  }

  function isScoreMarketEnabled(score) {
    return isMarketKeyEnabled(marketKeyFromScore(score));
  }

  /** Mercado do sinal: Lucro certo tem toggle próprio (não usa Eventos raros). */
  function marketKeyFromSignal(score, kind) {
    if (isOverSelection(score)) return "lay_over_limit_pressure";
    if (String(kind || "") === "lucro-certo") return "lay_lucro_certo";
    if (String(kind || "") === "lay-3x3-live-20-60") return "lay_3_3";
    // LOLP partilha as linhas do Over Limite: sem o kind, Over 3.5/4.5 cairiam
    // no toggle e na stake da outra estratégia.
    if (isLolpKind(kind)) return "lay_over_limit_pressure";
    if (String(kind || "") === "qov-lay-zebra") return "lay_qov";
    return marketKeyFromScore(score);
  }

  /** Posição green (Lay 3x3 / lay_back) — único dono de openPosition no storage. */
  function isGreenPosition(pos) {
    if (!pos) return false;
    const score = String(pos.score || "").trim();
    const key = marketKeyFromScore(score);
    return key === "lay_3_3" || key === "lay_qov" || key === "lay_over_limit_pressure";
  }

  function isHoldSignalLocal(score, kind, exitMode) {
    const mkt = marketKeyFromSignal(score, kind);
    return (
      String(exitMode || "").toLowerCase() === "hold" ||
      mkt === "lay_eventos_raros" ||
      mkt === "lay_lucro_certo" ||
      String(kind || "") === "lucro-certo"
    );
  }

  function pageEventIdFromUrl() {
    try {
      const m = String(location.href || "").match(/\/event\/(\d+)/i);
      return m ? String(m[1]) : "";
    } catch {
      return "";
    }
  }

  function isSignalMarketEnabled(score, kind) {
    const signalKind = String(kind || "");
    if (signalKind === "lucro-certo" || signalKind === "eventos-raros") {
      return false;
    }
    return isMarketKeyEnabled(marketKeyFromSignal(score, kind));
  }

  function enabledMarketLabels() {
    const em = normalizeEnabledMarkets(STATE.enabledMarkets);
    return SIGNAL_MARKET_KEYS.filter((k) => em[k]).map((k) => {
      if (k === "lay_3_3") return "3-3";
      if (k === "lay_qov") return "QOV zebra";
      if (k === "lay_eventos_raros") return "Eventos raros";
      if (k === "lay_lucro_certo") return "Lucro certo";
      if (k === "lay_over_35") return "Over 3.5";
      if (k === "lay_over_45") return "Over 4.5";
      if (k === "lay_over_limit_pressure") return "Over Limite · Pressão";
      return k;
    });
  }

  function firstEnabledMarketKey() {
    const em = normalizeEnabledMarkets(STATE.enabledMarkets);
    return SIGNAL_MARKET_KEYS.find((k) => em[k]) || "lay_3_3";
  }

  function readEnabledMarketsFromUi() {
    // HUD unificado não escolhe filtros. Checkbox ausente NÃO vira true
    // (antes ligava Lucro certo / Eventos raros e comia a banca).
    STATE.enabledMarkets = defaultEnabledMarkets();
    return STATE.enabledMarkets;
  }

  /**
   * Config de trade é só da extensão. Mantém overrides marcados por compatibilidade.
   */
  function markLocalOverride(key) {
    const current = STATE.localOverrides || {};
    if (current[key]) return;
    STATE.localOverrides = { ...current, [key]: true };
    void chrome.storage.sync.set({ localOverrides: STATE.localOverrides });
  }

  /** Trava chaves de operação — admin nunca volta a sobrescrever. */
  function lockExtOwnedSettings() {
    const keys = [
      "profitPct",
      "stakePct",
      "stakePctEr",
      "stakeFixedEr",
      "stakeFixedLc",
      "reservedLucroCerto",
      "stakePctOver",
      "stakePctOver45",
      "stakePctQov",
      "stakePctLolp",
      "enabledMarkets",
    ];
    const current = STATE.localOverrides || {};
    let changed = false;
    const next = { ...current };
    for (const k of keys) {
      if (!next[k]) {
        next[k] = true;
        changed = true;
      }
    }
    if (!changed) return;
    STATE.localOverrides = next;
    void chrome.storage.sync.set({ localOverrides: next });
  }

  /** Contexto dos sinais do painel, por evento:placar — base do reporte. */
  const TIPS3X3_CTX = new Map();
  const TIPS3X3_CTX_MAX = 40;

  function ctxKey(eventId, score) {
    return `${String(eventId || "")}:${String(score || "")}`;
  }

  function rememberTips3x3Signal(p) {
    const eventId = String(p?.eventId || "");
    const score = String(p?.score || "");
    if (!eventId || !score) return;
    const marketKey = marketKeyFromScore(score);
    const kind =
      p.kind ||
      (marketKey === "lay_eventos_raros" ? "eventos-raros" : "lay-3x3");
    STATE.lastSignalKind = String(kind || "");
    TIPS3X3_CTX.set(ctxKey(eventId, score), {
      eventId,
      score,
      eventName: p.eventName || "",
      kind,
      home: p.home || "",
      away: p.away || "",
      minute: Number.isFinite(Number(p.minute)) ? Number(p.minute) : null,
      liveScore: p.liveScore || "",
      layOdds: Number(p.layOdds) || 0,
    });
    while (TIPS3X3_CTX.size > TIPS3X3_CTX_MAX) {
      TIPS3X3_CTX.delete(TIPS3X3_CTX.keys().next().value);
    }
  }

  /** Sem sinal do painel (entrada manual), monta o contexto pelo HUD. */
  function resolveOperationCtx(eventId, score) {
    const direct = TIPS3X3_CTX.get(ctxKey(eventId, score));
    if (direct) return direct;

    const id = String(eventId || STATE.lastEventId || "");
    const sc = String(score || STATE.targetScore || "");
    if (!id || !sc) return null;
    const marketKey = marketKeyFromScore(sc);
    if (
      marketKey !== "lay_3_3" &&
      marketKey !== "lay_qov" &&
      marketKey !== "lay_over_limit_pressure"
    ) {
      return null;
    }
    return {
      eventId: id,
      score: sc,
      eventName: STATE.lastEventName || "",
      kind:
        marketKey === "lay_qov"
          ? "qov-lay-zebra"
          : marketKey === "lay_over_limit_pressure"
            ? "over-dynamic"
            : "lay-3x3",
      home: "",
      away: "",
      minute: null,
      liveScore: STATE.liveScore?.label || "",
      layOdds: 0,
    };
  }

  /**
   * Manda o passo da ordem para o painel — é o que o master vê em /admin,
   * já atribuído ao usuário logado pelo cookie de sessão.
   */
  function reportOperation(type, opts = {}) {
    const ctx = resolveOperationCtx(opts.eventId, opts.score);
    if (!ctx) return;
    const layOdds = Number(opts.layOdds ?? ctx.layOdds);
    if (!(layOdds > 1.01)) return;

    // O valor da operação é sempre o do Lay: no back-sent, opts.stake é a
    // stake do Back e não pode virar o valor da entrada.
    const entryStake =
      Number(opts.entryStake) > 0
        ? Number(opts.entryStake)
        : type !== "back-sent" && Number(opts.stake) > 0
          ? Number(opts.stake)
          : null;

    try {
      chrome.runtime.sendMessage(
        {
          type: "BA_REPORT_OPERATION",
          payload: {
            operationId: String(
              opts.operationId || STATE.openPosition?.operationId || "",
            ),
            kind: ctx.kind,
            eventId: ctx.eventId,
            eventName: ctx.eventName,
            home: ctx.home,
            away: ctx.away,
            scoreLabel: ctx.score,
            layOdds,
            minute: ctx.minute,
            liveScoreLabel: STATE.liveScore?.label || ctx.liveScore || null,
            stake: entryStake,
            // Responsabilidade é o valor que sai do saldo no Lay.
            liability: Number(opts.liability) > 0 ? Number(opts.liability) : null,
            marketId: String(
              opts.marketId || STATE.openPosition?.marketId || "",
            ),
            runnerId: String(
              opts.runnerId || STATE.openPosition?.runnerId || "",
            ),
            expectedProfit:
              Number.isFinite(Number(opts.expectedProfit))
                ? Number(opts.expectedProfit)
                : null,
            execStatus:
              opts.execStatus || (type === "failed" ? "failed" : "placed"),
            event: {
              type,
              odds: Number.isFinite(Number(opts.odds)) ? Number(opts.odds) : null,
              stake: Number(opts.stake) > 0 ? Number(opts.stake) : null,
              profit: Number.isFinite(Number(opts.profit))
                ? Number(opts.profit)
                : null,
              message: opts.message ? String(opts.message).slice(0, 300) : "",
            },
          },
        },
        () => void chrome.runtime.lastError,
      );
    } catch {
      /* reporte nunca pode derrubar a operação */
    }
  }

  function paintMarketToggles() {
    if (!ui) return;
    const em = normalizeEnabledMarkets(STATE.enabledMarkets);
    STATE.enabledMarkets = em;

    // Garante toggles Eventos raros / Lucro certo se o HTML antigo estiver em cache.
    const toggles = ui.wrap?.querySelector(".bm-market-toggles");
    const ensureMktToggle = (key, title, sub) => {
      if (!toggles || ui.wrap.querySelector(`[data-mkt="${key}"]`)) return;
      const label = document.createElement("label");
      label.className = "bm-market-toggle is-on";
      label.setAttribute("data-mkt-row", key);
      label.innerHTML =
        `<span>${title}<em>${sub}</em></span>` +
        `<span class="bm-switch"><input type="checkbox" data-mkt="${key}" checked />` +
        '<span class="bm-slider"></span></span>';
      // Lucro certo fica logo após Eventos raros
      const erRow = toggles.querySelector('[data-mkt-row="lay_eventos_raros"]');
      if (key === "lay_lucro_certo" && erRow?.nextSibling) {
        toggles.insertBefore(label, erRow.nextSibling);
      } else if (key === "lay_lucro_certo" && erRow) {
        erRow.after(label);
      } else {
        toggles.appendChild(label);
      }
      const input = label.querySelector("[data-mkt]");
      if (input) {
        input.addEventListener("change", () => {
          readEnabledMarketsFromUi();
          paintMarketToggles();
          void persistSettings();
        });
      }
    };
    ensureMktToggle("lay_qov", "QOV zebra", "Any other da zebra · lay→back");
    ensureMktToggle(
      "lay_over_limit_pressure",
      "Over Limite · Pressão",
      "Over 0.5–4.5 · lay→back",
    );

    // Mercado é escolha do painel (pills). Aqui só mostra, para o cliente não
    // desligar num lado e continuar a ver o filtro ligado no outro.
    const fromPanel = STATE.marketsFromPanel === true;
    for (const key of SIGNAL_MARKET_KEYS) {
      const input = ui.wrap?.querySelector(`[data-mkt="${key}"]`);
      const row = ui.wrap?.querySelector(`[data-mkt-row="${key}"]`);
      if (input) {
        input.checked = !!em[key];
        input.disabled = fromPanel;
      }
      if (row) {
        row.classList.toggle("is-on", !!em[key]);
        row.classList.toggle("is-off", !em[key]);
        row.classList.toggle("is-locked", fromPanel);
        row.title = fromPanel ? "Definido pelos filtros do painel tips3x3" : "";
      }
    }
    if (ui.marketSub) {
      const labels = enabledMarketLabels();
      if (!labels.length) {
        ui.marketSub.textContent = "Nenhum mercado ativo · sinais ignorados";
      } else if (labels.length === SIGNAL_MARKET_KEYS.length) {
        ui.marketSub.textContent = "Segue 3-3 + Eventos raros · tips3x3";
      } else {
        ui.marketSub.textContent = `Ativos: ${labels.join(" · ")}`;
      }
    }
    const settingsSub = ui.wrap?.querySelector("[data-market-sub-settings]");
    if (settingsSub) {
      const labels = enabledMarketLabels();
      const base = labels.length
        ? `Sinais só entram em: ${labels.join(" · ")}`
        : "Nenhum mercado ativo · sinais ignorados";
      settingsSub.textContent = fromPanel
        ? `${base} · definido pelos filtros do painel`
        : base;
    }
  }

  /** Slip compacto em Mercados ativos (estilo bilhete do site). */
  function paintActiveEntryCard(pos, pct) {
    if (!ui?.marketSummary) return;
    const active = !!(pos && Number(pos.layOdds) > 1.01);
    ui.marketSummary.classList.toggle("is-active", active);
    if (!active) {
      if (ui.entryPhase) ui.entryPhase.textContent = "—";
      if (ui.entryMarket) ui.entryMarket.textContent = "—";
      if (ui.entrySel) ui.entrySel.textContent = "—";
      if (ui.entryOdd) ui.entryOdd.textContent = "—";
      if (ui.entryStake) ui.entryStake.textContent = "—";
      if (ui.entryValue) ui.entryValue.textContent = "—";
      if (ui.entryBack) ui.entryBack.textContent = "—";
      if (ui.entryId) ui.entryId.textContent = "—";
      return;
    }

    const score = pos.score || STATE.targetScore || "3-3";
    const phase = pos.backProposed
      ? "Back enviado"
      : pos.layMatched
        ? "Aguardando Back"
        : "Aguardando Lay";
    const offerId = String(pos.offerId || "").trim();
    const trackedLay = (STATE.trackedOffers || []).find(
      (t) =>
        t.side === "lay" &&
        (t.score || "") === score &&
        (!pos.eventId ||
          !t.eventId ||
          String(t.eventId) === String(pos.eventId)),
    );
    const entryId =
      offerId ||
      String(trackedLay?.offerId || "").trim() ||
      (pos.eventId ? String(pos.eventId).slice(-10) : "");
    const stake = Number(pos.layStake) > 0 ? Number(pos.layStake) : null;
    const liab = Number(pos.liability) > 0 ? Number(pos.liability) : null;

    if (ui.entryTitle) {
      ui.entryTitle.textContent = pos.eventName
        ? String(pos.eventName).slice(0, 48)
        : STATE.lastEventName
          ? String(STATE.lastEventName).slice(0, 48)
          : "Entrada ativa";
    }
    if (ui.entryPhase) ui.entryPhase.textContent = phase;
    if (ui.entryMarket) ui.entryMarket.textContent = `Lay ${score}`;
    if (ui.entrySel) {
      ui.entrySel.textContent =
        (ui.selection?.textContent || "").trim() ||
        `Placar Exato · ${score}`;
    }
    if (ui.entryOdd) ui.entryOdd.textContent = formatHudOdd(pos.layOdds);
    if (ui.entryStake) {
      ui.entryStake.textContent = stake != null ? `R$ ${money(stake)}` : "—";
    }
    if (ui.entryValue) {
      ui.entryValue.textContent = liab != null ? `R$ ${money(liab)}` : "—";
    }
    if (ui.entryBack) {
      ui.entryBack.textContent =
        Number(pos.backTarget) > 1.01
          ? `x${formatHudOdd(pos.backTarget)} · ${pct}%`
          : "—";
    }
    if (ui.entryId) {
      ui.entryId.textContent = entryId || "—";
      ui.entryId.title = offerId
        ? `Offer ID ${offerId}`
        : pos.eventId
          ? `Event ${pos.eventId}`
          : "";
    }
  }

  const TEXT = {
    placeBet: [
      /colocar\s*\d*\s*apostas?/i,
      /colocar\s*apostas?/i,
      /^colocar$/i,
      /^submeter$/i,
      /^submit$/i,
      /enviar\s*(ordem|aposta)?/i,
      /confirmar\s*(aposta|ordem)?/i,
      /place\s*(bet|order)/i,
      /^apostar$/i,
      /fazer\s*aposta/i,
    ],
    acceptOdds: [
      /aceitar\s*(altera|mudan|odd|cota)/i,
      /accept\s*(odds|changes|any)/i,
      /aceitar\s*qualquer/i,
      /odds\s*change/i,
    ],
    confirm: [/confirmar/i, /confirme/i, /continuar/i, /^ok$/i, /^sim$/i],
    lay: [/^lay$/i, /^contra$/i, /contra\s*\(\s*lay\s*\)/i, /\blay\b/i],
    back: [/^back$/i, /^a\s*favor$/i, /a\s*favor\s*\(\s*back\s*\)/i, /\bback\b/i],
  };

  let ui = null;

  function qsAll(sel, root = document) {
    try {
      return Array.from(root.querySelectorAll(sel));
    } catch {
      return [];
    }
  }

  function visible(el) {
    if (!el || !(el instanceof HTMLElement)) return false;
    const st = getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width > 2 && r.height > 2;
  }

  function textOf(el) {
    return (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function matchesAny(text, patterns) {
    return patterns.some((re) => re.test(text));
  }

  function findByText(patterns) {
    const nodes = qsAll(
      "button, a, [role='button'], input[type='button'], input[type='submit'], label, div, span",
    );
    let best = null;
    for (const el of nodes) {
      if (!visible(el)) continue;
      const t = textOf(el);
      if (!t || t.length > 80) continue;
      if (!matchesAny(t, patterns)) continue;
      const btn =
        el.closest("button, a, [role='button']") ||
        (el.matches("button, a, [role='button'], input") ? el : null);
      if (!btn || !visible(btn)) continue;
      if (!best || textOf(btn).length < textOf(best).length) best = btn;
    }
    return best;
  }

  function realClick(el) {
    if (!el) return false;
    el.focus?.({ preventScroll: true });
    const opts = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent("pointerdown", opts));
    el.dispatchEvent(new MouseEvent("mousedown", opts));
    el.dispatchEvent(new PointerEvent("pointerup", opts));
    el.dispatchEvent(new MouseEvent("mouseup", opts));
    el.dispatchEvent(new MouseEvent("click", opts));
    if (typeof el.click === "function") el.click();
    return true;
  }

  function log(msg) {
    STATE.lastLog = msg;
    paintUi();
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function isOurUi(el) {
    if (!el) return false;
    try {
      if (el.id === "ba-root-host" || el.id === "bm-root-host") return true;
      if (el.closest?.("#ba-root-host, #bm-root-host")) return true;
      const root = el.getRootNode?.();
      if (root instanceof ShadowRoot) {
        const host = root.host;
        if (host?.id === "ba-root-host" || host?.id === "bm-root-host") return true;
        if (host?.closest?.("#ba-root-host, #bm-root-host")) return true;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  /** Documentos da página + iframes same-origin (bilhete pode estar em iframe). */
  function eachDocument(fn) {
    const docs = [document];
    try {
      for (const iframe of document.querySelectorAll("iframe")) {
        try {
          const d = iframe.contentDocument;
          if (d && d !== document) docs.push(d);
        } catch {
          /* cross-origin */
        }
      }
    } catch {
      /* ignore */
    }
    for (const d of docs) {
      try {
        fn(d);
      } catch {
        /* ignore */
      }
    }
  }

  /** Área do jogo aberto (página do evento), sem sidebar/lista. */
  function getOpenEventRoot() {
    const path = location.pathname.toLowerCase();
    const onEventUrl =
      /\/odds\//.test(path) ||
      /\/event\//.test(path) ||
      (/\/live\//.test(path) && !/\/live\/?$/.test(path) && path.split("/").filter(Boolean).length > 2);

    const candidates = qsAll(
      "main, [role='main'], [class*='event' i], [class*='market' i], [class*='fixture' i], [id*='event' i]",
    ).filter((el) => visible(el) && !isOurUi(el) && el.clientHeight > 200);

    // Heurística: container que tem aba Populares/Gols (página do jogo)
    for (const el of candidates) {
      const t = textOf(el).slice(0, 2000);
      if (/populares/i.test(t) && (/gols/i.test(t) || /resultado/i.test(t))) {
        return el;
      }
    }

    if (onEventUrl && candidates.length) {
      return candidates.sort((a, b) => b.clientHeight - a.clientHeight)[0];
    }
    return null;
  }

  /** Card do jogo em destaque na lista live (com placar + odds). */
  function getOpenLiveMatchCard() {
    const cards = qsAll("article, [class*='event' i], [class*='match' i], [class*='fixture' i], li, div").filter(
      (el) => {
        if (!visible(el) || isOurUi(el)) return false;
        if (el.clientHeight < 80 || el.clientHeight > 420) return false;
        if (el.clientWidth < 220) return false;
        const t = textOf(el);
        if (t.length < 20 || t.length > 500) return false;
        // Placares live: "1 0" / minuto / odds
        const hasScore = /\b\d+\s+\d+\b/.test(t) || /\b\d+:\d{2}\b/.test(t);
        const hasOdds = /\b\d+[.,]\d{2}\b/.test(t);
        return hasScore && hasOdds;
      },
    );

    if (!cards.length) return null;

    // Prefere o card mais central / maior no viewport
    const mid = window.innerHeight / 2;
    return cards.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const da = Math.abs(ra.top + ra.height / 2 - mid);
      const db = Math.abs(rb.top + rb.height / 2 - mid);
      return da - db;
    })[0];
  }

  function findClickableInRoot(root, patterns, { maxLen = 48, preferTab = true } = {}) {
    if (!root) return null;
    const candidates = qsAll(
      "button, a, [role='tab'], [role='button'], [class*='tab' i], li, span, div, h2, h3, h4",
      root,
    );

    let best = null;
    let bestScore = Infinity;

    for (const el of candidates) {
      if (!visible(el) || isOurUi(el)) continue;
      const t = textOf(el);
      if (!t || t.length > maxLen) continue;
      if (!matchesAny(t, patterns)) continue;

      let clickable =
        el.closest("button, a, [role='tab'], [role='button']") ||
        (el.matches("button, a, [role='tab'], [role='button'], h2, h3, h4") ? el : null);

      // Cabeçalho de mercado (accordion): clica o próprio título
      if (!clickable && matchesAny(t, patterns) && t.length < 40) {
        clickable = el;
      }
      if (!clickable || !visible(clickable) || isOurUi(clickable)) continue;

      let score = textOf(clickable).length;
      if (preferTab && clickable.getAttribute("role") === "tab") score -= 25;
      if (/populares|gols|handicap|especiais|todos/i.test(textOf(clickable)) && patterns !== MARKETS.resultado?.category) {
        // leve preferência por abas curtas
        score -= 5;
      }
      if (score < bestScore) {
        bestScore = score;
        best = clickable;
      }
    }
    return best;
  }

  /** Filtro horizontal da lista live (Empate Anula / Chance Dupla / Próximo gol…). */
  function findLiveMarketFilter(patterns) {
    // Procura faixa com vários mercados curtos lado a lado
    const strips = qsAll("nav, [role='tablist'], [class*='tab' i], [class*='filter' i], [class*='market' i], div").filter(
      (el) => {
        if (!visible(el) || isOurUi(el)) return false;
        const r = el.getBoundingClientRect();
        if (r.top > 280 || r.height > 90 || r.width < 180) return false;
        const kids = qsAll("button, a, [role='tab'], [role='button'], span, div", el).filter(
          (k) => visible(k) && textOf(k).length > 2 && textOf(k).length < 28,
        );
        return kids.length >= 3;
      },
    );

    for (const strip of strips) {
      const hit = findClickableInRoot(strip, patterns, { maxLen: 36, preferTab: true });
      if (hit) return hit;
    }
    return findClickableInRoot(document.body, patterns, { maxLen: 36 });
  }

  function clickEl(el) {
    if (!el) return false;
    try {
      el.scrollIntoView({ block: "nearest", inline: "center", behavior: "auto" });
    } catch {
      /* ignore */
    }
    return realClick(el);
  }

  async function openPreferredMarket(marketKey = STATE.preferredMarket) {
    const def = MARKETS[marketKey];
    if (!def) {
      return { ok: false, error: "Mercado inválido" };
    }

    STATE.preferredMarket = marketKey;
    const eventRoot = getOpenEventRoot();
    const tradeLocked =
      !!STATE.openPosition ||
      !!STATE.entryInflight ||
      STATE.tradePhase === "await_back";

    // 1) Página do jogo aberto
    if (eventRoot) {
      if (def.category?.length) {
        const cat = findClickableInRoot(eventRoot, def.category, { maxLen: 24 });
        if (cat) {
          clickEl(cat);
          await sleep(280);
        }
      }

      // "Todos" / mais mercados se não achar
      let section = findClickableInRoot(eventRoot, def.patterns, { maxLen: 56 });
      if (!section) {
        const todos = findClickableInRoot(eventRoot, [/^todos$/i, /mais\s*mercados/i, /^mais$/i], {
          maxLen: 24,
        });
        if (todos) {
          clickEl(todos);
          await sleep(320);
          section = findClickableInRoot(eventRoot, def.patterns, { maxLen: 56 });
        }
      }

      if (section) {
        clickEl(section);
        log(`Mercado no jogo: ${def.label}`);
        return { ok: true, market: def.label, scope: "event", log: STATE.lastLog };
      }
    }

    // Durante trade: NÃO clica em outro card da lista live (trocaria de jogo).
    if (tradeLocked) {
      return {
        ok: false,
        error: "Trade ativo · não troca de jogo na lista live",
        blocked: true,
      };
    }

    // 2) Lista live — muda o mercado do card do jogo visível
    const liveFilter = findLiveMarketFilter(def.patterns);
    if (liveFilter) {
      clickEl(liveFilter);
      await sleep(200);

      // Garante foco no jogo aberto (card central) — clica no nome/placar p/ abrir evento se possível
      const card = getOpenLiveMatchCard();
      if (card) {
        const already = matchesAny(textOf(card), def.patterns);
        if (!already) {
          // tenta abrir o jogo (área do time, não a odd)
          const openMatch =
            qsAll("a, [class*='team' i], [class*='participant' i]", card).find((el) => visible(el) && textOf(el).length > 2) ||
            null;
          if (openMatch) {
            clickEl(openMatch);
            await sleep(450);
            const root2 = getOpenEventRoot();
            if (root2) {
              if (def.category?.length) {
                const cat2 = findClickableInRoot(root2, def.category, { maxLen: 24 });
                if (cat2) {
                  clickEl(cat2);
                  await sleep(250);
                }
              }
              const section2 = findClickableInRoot(root2, def.patterns, { maxLen: 56 });
              if (section2) {
                clickEl(section2);
                log(`Jogo aberto → ${def.label}`);
                return { ok: true, market: def.label, scope: "live-to-event", log: STATE.lastLog };
              }
            }
          }
        }
      }

      log(`Mercado na lista: ${def.label}`);
      return { ok: true, market: def.label, scope: "live", log: STATE.lastLog };
    }

    // 3) Fallback global — também bloqueado durante trade
    if (tradeLocked) {
      return {
        ok: false,
        error: "Trade ativo · mercado não achado no jogo aberto",
        blocked: true,
      };
    }
    const any = findClickableInRoot(document.body, def.patterns, { maxLen: 56 });
    if (any) {
      clickEl(any);
      log(`Mercado: ${def.label}`);
      return { ok: true, market: def.label, scope: "page", log: STATE.lastLog };
    }

    return {
      ok: false,
      error: `"${def.label}" não achado no jogo aberto`,
    };
  }

  function acceptOddsChange() {
    if (STATE.oddsPolicy === "ask") return false;

    for (const input of qsAll("input[type='checkbox']")) {
      if (!visible(input)) continue;
      const label = input.closest("label") || input.parentElement;
      const t = textOf(label) + " " + (input.getAttribute("aria-label") || "");
      if (matchesAny(t, TEXT.acceptOdds) || /odd|cota|altera/i.test(t)) {
        if (!input.checked) {
          input.checked = true;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
          realClick(input);
          log("Odd change aceita (checkbox)");
          return true;
        }
      }
    }

    const btn = findByText(TEXT.acceptOdds);
    if (btn) {
      realClick(btn);
      log(`Odd change: ${textOf(btn)}`);
      return true;
    }
    return false;
  }

  function stripUiBarriers() {
    if (!STATE.stripBarriers) return;
    document.documentElement.classList.add("bm-fast");

    for (const el of qsAll(
      "[class*='loading'], [class*='Loading'], [class*='spinner'], [class*='Spinner'], [class*='overlay'], [class*='Overlay'], [class*='backdrop'], [class*='Backdrop']",
    )) {
      const t = textOf(el).toLowerCase();
      if (/aguarde|carregando|processando|please wait|loading/i.test(t) && visible(el)) {
        el.style.setProperty("display", "none", "important");
        el.style.setProperty("pointer-events", "none", "important");
      }
    }

    for (const btn of qsAll(
      "button[aria-disabled='true'], [role='button'][aria-disabled='true']",
    )) {
      const t = textOf(btn);
      if (matchesAny(t, TEXT.placeBet) || matchesAny(t, TEXT.confirm)) {
        btn.setAttribute("aria-disabled", "false");
        btn.classList.remove("disabled", "is-disabled");
        btn.style.pointerEvents = "auto";
        btn.style.opacity = "1";
      }
    }
  }

  function qsAllDeep(sel, root = document) {
    const out = [];
    const visit = (node) => {
      if (!node) return;
      try {
        if (node.querySelectorAll) out.push(...node.querySelectorAll(sel));
      } catch {}
      try {
        const all = node.querySelectorAll ? node.querySelectorAll("*") : [];
        for (const el of all) {
          if (el.shadowRoot) visit(el.shadowRoot);
        }
      } catch {}
    };
    visit(root);
    return out;
  }

  function normalizeStake(raw) {
    const s = String(raw ?? "")
      .replace(/[^\d.,]/g, "")
      .replace(",", ".");
    if (!s) return "";
    const n = Number(s);
    if (!Number.isFinite(n) || n < 0) return "";
    return String(n);
  }

  /** Inputs do bilhete: data-slot="input" inputmode=decimal (ex.: odd value="38") */
  function findDecimalInputs(root = document) {
    const sels = [
      'input[data-slot="input"][inputmode="decimal"]',
      'input[data-slot="input"]',
      'input[inputmode="decimal"]',
      "input.w-16",
      'input[type="text"]',
      'input[type="number"]',
    ];
    const seen = new Set();
    const list = [];
    const roots = root === document || root === document.body ? null : [root];

    const scan = (r) => {
      for (const sel of sels) {
        for (const el of qsAllDeep(sel, r)) {
          if (seen.has(el) || isOurUi(el) || el.disabled) continue;
          const type = (el.type || "text").toLowerCase();
          if (["hidden", "checkbox", "radio", "button", "submit", "file"].includes(type)) continue;
          seen.add(el);
          list.push(el);
        }
      }
    };

    if (roots) {
      scan(root);
    } else {
      eachDocument((doc) => scan(doc));
    }
    return list;
  }

  function findBetslipRoot() {
    const decimals = findDecimalInputs();
    for (const input of decimals) {
      const n = Number(normalizeStake(input.value || input.getAttribute("value") || ""));
      // Odd preenchida no bilhete
      if (n >= 1.01 && n < 1000) {
        let node = input.parentElement;
        for (let i = 0; i < 16 && node; i++) {
          const t = textOf(node);
          if (/odd/i.test(t) && (/stake|responsab|contra|lay|colocar/i.test(t) || /\d\s*[-–x×]\s*\d/.test(t))) {
            return node;
          }
          node = node.parentElement;
        }
      }
    }

    let best = null;
    let bestLen = Infinity;
    eachDocument((doc) => {
      for (const el of qsAllDeep("div, section, aside, form, article", doc.body || doc)) {
        if (isOurUi(el)) continue;
        const t = textOf(el);
        if (t.length < 20 || t.length > 6000) continue;
        if (!/contra\s*\(\s*lay\s*\)/i.test(t) && !(/\bodd\b/i.test(t) && /\bstake\b/i.test(t))) continue;
        if (!/\bodd\b/i.test(t)) continue;
        if (t.length < bestLen) {
          bestLen = t.length;
          best = el;
        }
      }
    });
    return best || document.body;
  }

  function inputNearText(input) {
    const wrap = input.closest("[data-slot], label, div, td, li, section, form") || input.parentElement;
    return (
      textOf(wrap) +
      " " +
      (input.getAttribute("placeholder") || "") +
      " " +
      (input.getAttribute("aria-label") || "") +
      " " +
      (input.getAttribute("data-slot") || "") +
      " " +
      (input.className || "")
    );
  }

  function findInputByLabel(root, labelRe) {
    const nodes = qsAllDeep("label, span, div, p, td, th, strong, b", root);
    for (const n of nodes) {
      if (isOurUi(n)) continue;
      const t = textOf(n).trim().replace(/\*/g, "").trim();
      if (!t || t.length > 24) continue;
      if (!labelRe.test(t)) continue;
      const field = n.closest("label, div, section, li, td") || n.parentElement;
      let input =
        field?.querySelector?.('input[data-slot="input"], input[inputmode="decimal"], input') || null;
      if (!input) {
        let sib = n.nextElementSibling;
        for (let i = 0; i < 6 && sib && !input; i++) {
          if (sib.matches?.("input")) input = sib;
          else input = sib.querySelector?.("input") || null;
          sib = sib.nextElementSibling;
        }
      }
      if (!input && field?.parentElement) {
        input = field.parentElement.querySelector?.(
          'input[data-slot="input"], input[inputmode="decimal"], input',
        );
      }
      if (input && !isOurUi(input)) return input;
    }
    return null;
  }

  function classifySlipInput(el) {
    const cls = String(el.className || "");
    const near = inputNearText(el);
    if (/responsab|liability/i.test(near)) return "liability";
    if (/\bodd\b|\bcota\b|\bodds\b/i.test(near) && !/stake|responsab/i.test(near)) return "odd";
    if (/\bstake\b/i.test(near) && !/odd|responsab/i.test(near)) return "stake";
    if (/max-w-20|md:max-w-full/i.test(cls)) return "liability";
    if (/w-full/i.test(cls) && /min-w-10/i.test(cls) && !/w-16/i.test(cls)) return "liability";
    if (/w-16|rounded-l|rounded-r-none|border-r-0/i.test(cls)) return "odd";
    return "";
  }

  function findSlipInputsByRole(root) {
    const scope = root || findBetslipRoot();
    let odd = findInputByLabel(scope, /^(odd|cota|odds)$/i);
    let stake = findInputByLabel(scope, /^(stake|aposta)$/i);
    let liability = findInputByLabel(scope, /^(responsabilidade|liability)$/i);

    // Todos os data-slot decimal da página (e iframes)
    let pool = findDecimalInputs().filter((el) => {
      if (scope && scope !== document.body && scope.contains && !scope.contains(el)) {
        // se o root do bilhete é específico, ainda aceita inputs fora se forem data-slot
        const slot = el.getAttribute("data-slot") === "input";
        if (!slot) return false;
      }
      const cls = String(el.className || "");
      const slot = el.getAttribute("data-slot") === "input";
      const dec = el.inputMode === "decimal" || /decimal/i.test(el.getAttribute("inputmode") || "");
      return slot || dec || /w-16|min-w-10|max-w-20|text-center|h-6/i.test(cls);
    });

    // Preferir inputs perto de "Contra (Lay)" / bilhete
    const nearSlip = pool.filter((el) => {
      let p = el.parentElement;
      for (let i = 0; i < 10 && p; i++) {
        const t = textOf(p);
        if (/contra\s*\(\s*lay\s*\)|\bodd\b.*\bstake\b|\bstake\b.*\bodd\b/i.test(t)) return true;
        p = p.parentElement;
      }
      return false;
    });
    if (nearSlip.length) pool = nearSlip;

    pool = [...pool].sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return ra.top - rb.top || ra.left - rb.left;
    });

    for (const input of pool) {
      const kind = classifySlipInput(input);
      if (kind === "liability" && !liability) liability = input;
      else if (kind === "odd" && !odd) odd = input;
      else if (kind === "stake" && !stake) stake = input;
    }

    if (!odd) {
      odd =
        pool.find((el) => {
          const n = Number(normalizeStake(el.value || ""));
          return n >= 1.01 && n < 1000;
        }) || pool[0] || null;
    }
    if (!liability) {
      liability =
        pool.find((el) => el !== odd && classifySlipInput(el) === "liability") ||
        pool.find((el) => el !== odd && !normalizeStake(el.value || "") && /max-w-20|w-full/i.test(String(el.className || ""))) ||
        pool.filter((el) => el !== odd).slice(-1)[0] ||
        null;
    }
    if (!stake) {
      stake = pool.find((el) => el !== odd && el !== liability) || null;
    }

    return { odd, stake, liability, all: pool };
  }

  function findStakeInputs() {
    const { stake, liability } = findSlipInputsByRole();
    if ((STATE.betSide || "lay") === "lay") return liability ? [liability] : stake ? [stake] : [];
    return stake ? [stake] : liability ? [liability] : [];
  }

  function setNativeValue(input, value) {
    if (!input) return false;
    const str = String(value);
    const win = input.ownerDocument?.defaultView || window;
    const proto = win.HTMLInputElement?.prototype || HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, "value");

    input.focus?.({ preventScroll: true });
    try {
      input.select?.();
    } catch {}

    const prev = input.value;
    try {
      const tracker = input._valueTracker;
      if (tracker) tracker.setValue(prev);
    } catch {}

    if (desc?.set) desc.set.call(input, str);
    else input.value = str;
    try {
      input.setAttribute("value", str);
    } catch {}

    const opts = { bubbles: true, cancelable: true, composed: true };
    input.dispatchEvent(new Event("input", opts));
    input.dispatchEvent(new Event("change", opts));
    try {
      input.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          cancelable: true,
          composed: true,
          data: str,
          inputType: "insertText",
        }),
      );
    } catch {}

    // Confirma se gravou
    return normalizeStake(input.value) === normalizeStake(str);
  }

  function readStakeFromPage() {
    const { stake, liability } = findSlipInputsByRole();
    const el = (STATE.betSide || "lay") === "lay" ? liability || stake : stake || liability;
    if (!el) return "";
    return normalizeStake(el.value || el.getAttribute("value") || "") || "";
  }

  function isQuickAmount(n) {
    return n === 10 || n === 20 || n === 50 || n === 100 || n === 200 || n === 500;
  }

  function looksLikeOdd(n) {
    if (!Number.isFinite(n) || n < 1.01 || n >= 1000) return false;
    // 10/20/100 = responsabilidade/atalho — nunca odd do book
    if (isQuickAmount(n) && Number.isInteger(n)) return false;
    return true;
  }

  function readOddFromPage() {
    const { odd, all } = findSlipInputsByRole();
    if (odd) {
      const n = Number(normalizeStake(odd.value || odd.getAttribute("value") || ""));
      if (looksLikeOdd(n)) return String(n);
    }
    for (const el of all) {
      if (classifySlipInput(el) === "liability" || classifySlipInput(el) === "stake") continue;
      const n = Number(normalizeStake(el.value || ""));
      if (looksLikeOdd(n)) return String(n);
    }
    for (const el of findDecimalInputs()) {
      if (el.getAttribute("data-slot") !== "input") continue;
      if (classifySlipInput(el) === "liability" || classifySlipInput(el) === "stake") continue;
      const n = Number(normalizeStake(el.value || ""));
      if (looksLikeOdd(n)) return String(n);
    }
    return STATE.lastApiOdd || "";
  }

  function remoteApiQuote(score, opts = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            type: "BA_API_QUOTE",
            score: score || STATE.targetScore || "3-3",
            eventId: opts.eventId || STATE.lastEventId || undefined,
            pageUrl: location.href,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function remoteApiPlace(amount, side, score, opts = {}) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          {
            type: "BA_API_PLACE",
            amount: String(amount || STATE.savedStake || "100"),
            side: side || STATE.betSide || "lay",
            score: score || STATE.targetScore || "3-3",
            odds: opts.odds != null && opts.odds !== "" ? Number(opts.odds) : undefined,
            eventId: opts.eventId || STATE.lastEventId || undefined,
            marketId: opts.marketId || undefined,
            runnerId: opts.runnerId || undefined,
            operationId:
              opts.operationId || STATE.openPosition?.operationId || undefined,
            eventName:
              opts.eventName || STATE.openPosition?.eventName || undefined,
            minute: opts.minute ?? STATE.lastSignalMinute ?? undefined,
            expectedProfit: opts.expectedProfit,
            pageUrl: location.href,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function remoteApiOffers() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "BA_API_OFFERS", pageUrl: location.href },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function remoteApiOffer(offerId) {
    const id = String(offerId || "").trim();
    return new Promise((resolve) => {
      if (!id) {
        resolve({ ok: false, error: "sem offerId" });
        return;
      }
      try {
        chrome.runtime.sendMessage(
          { type: "BA_API_OFFER", pageUrl: location.href, offerId: id },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  async function lookupOfferById(offerId) {
    const one = await remoteApiOffer(offerId);
    return one?.ok && one.offer ? one.offer : null;
  }

  function remoteApiCancel(offerIds, opts = {}) {
    const ids = (Array.isArray(offerIds) ? offerIds : [offerIds])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    const pos = STATE.openPosition;
    return new Promise((resolve) => {
      if (!ids.length) {
        resolve({ ok: false, error: "sem offerId" });
        return;
      }
      try {
        chrome.runtime.sendMessage(
          {
            type: "BA_API_CANCEL",
            offerIds: ids,
            operationId: opts.operationId || pos?.operationId || undefined,
            eventId: opts.eventId || pos?.eventId || STATE.lastEventId || undefined,
            eventName: opts.eventName || pos?.eventName || undefined,
            marketId: opts.marketId || pos?.marketId || undefined,
            score: opts.score || pos?.score || STATE.targetScore || undefined,
            pageUrl: location.href,
          },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function remoteApiBalance() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "BA_API_BALANCE", pageUrl: location.href },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function normalizeFixedLcStake(raw) {
    const n = Number(String(raw ?? "").replace(",", "."));
    if (Number.isFinite(n) && n >= 1) return String(Math.round(n * 100) / 100);
    return "1001";
  }

  /** Eventos raros: mesmo formato do Lucro certo (stake fixa em R$). */
  function normalizeFixedErStake(raw) {
    const n = Number(String(raw ?? "").replace(",", "."));
    if (Number.isFinite(n) && n >= 1) return String(Math.round(n * 100) / 100);
    return "500";
  }

  function normalizeReservedLc(raw) {
    const n = Number(String(raw ?? "").replace(",", "."));
    if (Number.isFinite(n) && n >= 0) return String(Math.round(n * 100) / 100);
    return normalizeFixedLcStake(STATE.stakeFixedLc);
  }

  /** Banca utilizável do Lay→Back. Hold/LC vive na extensão Lucro Certo. */
  function balanceForMarket(kind, score) {
    void kind;
    void score;
    const bal = Number(STATE.balance);
    if (!Number.isFinite(bal) || bal < 0) return 0;
    return bal;
  }

  function estimateUnhedgedLayLiability() {
    try {
      const tracked = Array.isArray(STATE.trackedOffers) ? STATE.trackedOffers : [];
      const pos = STATE.openPosition;
      if (pos && pos.layMatched !== true && Number(pos.liability) > 0) {
        return Number(pos.liability) || 0;
      }
      if (pos && pos.layMatched === true && !pos.backProposed) {
        return Number(pos.liability) || 0;
      }
      let total = 0;
      for (const t of tracked) {
        if (!t || t.side === "back") continue;
        if (t.layMatched === true || t.status === "matched" || t.open) {
          const liab = Number(t.liability || t.resp || 0);
          if (liab > 0) total += liab;
        }
      }
      return Math.round(total * 100) / 100;
    } catch {
      return 0;
    }
  }

  /** Valor de entrada Lay (responsabilidade) — % da banca do produto Lay→Back. */
  function resolveEntryAmount(score, kind) {
    const k = String(kind || STATE.lastSignalKind || "");
    const mk = marketKeyFromSignal(score, k);
    if (
      mk === "lay_lucro_certo" ||
      k === "lucro-certo" ||
      mk === "lay_eventos_raros" ||
      k === "eventos-raros"
    ) {
      return "0";
    }
    if (STATE.stakeMode === "percent") {
      const bal = balanceForMarket(k, score);
      const pct = resolveStakePct(score, k);
      if (Number.isFinite(bal) && bal > 0 && Number.isFinite(pct) && pct > 0) {
        // Folga mínima: evita 99% bater no teto da exchange (arredondamento/taxa).
        const buffer = Math.max(0.5, Math.round(bal * 0.005 * 100) / 100);
        const maxLay = Math.max(0, Math.round((bal - buffer) * 100) / 100);
        const raw = Math.round(bal * (pct / 100) * 100) / 100;
        const v = Math.min(raw, maxLay);
        if (v >= 1) return String(v);
        return "0";
      }
      return "0";
    }
    return normalizeStake(STATE.savedStake) || "100";
  }

  function syncStakeFromBalance(score) {
    if (STATE.stakeMode !== "percent") {
      if (ui?.stake) ui.stake.readOnly = false;
      return;
    }
    const sc = score || STATE.targetScore || "3-3";
    const pct = resolveStakePct(sc);
    const amt = resolveEntryAmount(sc);
    STATE.savedStake = amt;
    if (ui?.stake) {
      ui.stake.value = amt;
      ui.stake.readOnly = true;
    }
    if (ui?.stakePct) ui.stakePct.value = String(STATE.stakePct ?? 50);
    if (ui?.stakeFixedEr) {
      ui.stakeFixedEr.value = normalizeFixedErStake(STATE.stakeFixedEr);
    }
    if (ui?.stakeFixedLc) {
      ui.stakeFixedLc.value = normalizeFixedLcStake(STATE.stakeFixedLc);
    }
    if (ui?.stakePctOver) ui.stakePctOver.value = String(STATE.stakePctOver ?? 10);
    if (ui?.stakePctOver45) ui.stakePctOver45.value = String(STATE.stakePctOver45 ?? 10);
    if (ui?.stakePctQov) ui.stakePctQov.value = String(STATE.stakePctQov ?? 20);
    if (ui?.stakePctLolp) ui.stakePctLolp.value = String(STATE.stakePctLolp ?? 5);
    if (ui?.stakeHint) {
      const usable = balanceForMarket(STATE.lastSignalKind, sc);
      const bal =
        Number.isFinite(usable) ? money(usable) : STATE.balance != null ? money(STATE.balance) : "—";
      const key = marketKeyFromSignal(sc, STATE.lastSignalKind);
      const kind =
        key === "lay_qov"
          ? "QOV"
          : key === "lay_over_limit_pressure"
            ? "Over Limite · Pressão"
            : isOverSelection(sc)
              ? "Over"
              : "3-3";
      ui.stakeHint.textContent = `${kind} · ${pct}% do disponível R$ ${bal} = R$ ${money(amt)}`;
    }
  }

  function paintBalance() {
    if (!ui?.balance) return;
    if (STATE.balance != null && Number.isFinite(Number(STATE.balance))) {
      ui.balance.textContent = `R$ ${money(STATE.balance)}`;
      ui.balance.removeAttribute("title");
      ui.balance.classList.remove("off", "muted");
      ui.balance.classList.add("on");
    } else {
      ui.balance.textContent = "R$ —";
      ui.balance.removeAttribute("title");
      ui.balance.classList.remove("on");
      ui.balance.classList.add("off", "muted");
    }
    syncStakeFromBalance();
    if (ui.bankBal || ui.bankLiab) paintHud();
  }

  function scrapeBalanceLocal() {
    const parseBrl = (raw) => {
      const s = String(raw || "").replace(/\u00a0/g, " ").trim();
      if (!s) return null;
      const currencyMatch =
        s.match(/R\$\s*(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)/i) ||
        s.match(/R\$\s*(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)/i) ||
        s.match(/(?:^|[^A-Za-z0-9])(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)\s*R\$/i) ||
        s.match(/(?:^|[^A-Za-z0-9])(\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})(?!\d)\s*R\$/i);
      const plainMatch = s.match(
        /^(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2}|\d{1,3}(?:,\d{3})+\.\d{2}|\d+\.\d{2})$/,
      );
      const token = (currencyMatch || plainMatch)?.[1];
      if (!token) return null;
      const amount =
        token.lastIndexOf(",") > token.lastIndexOf(".")
          ? Number(token.replace(/\./g, "").replace(",", "."))
          : Number(token.replace(/,/g, ""));
      return Number.isFinite(amount) ? amount : null;
    };

    const candidates = [];
    /** Aceita R$ 0,62 — saldo disponível pode ser < 1 com exposição aberta. */
    const push = (n, source, weight = 0) => {
      if (n == null || !Number.isFinite(n) || n < 0 || n > 5_000_000) return;
      candidates.push({
        balance: Math.round(n * 100) / 100,
        source,
        weight,
      });
    };

    // 1) storage (peso baixo — costuma ter lixo / volume / ids)
    try {
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const k = store.key(i) || "";
          if (!/saldo|balance|wallet|fund|available|exposure|user|account|member/i.test(k)) {
            continue;
          }
          const raw = store.getItem(k);
          if (!raw) continue;
          push(parseBrl(raw), `storage:${k}`, -20);
          try {
            const j = JSON.parse(raw);
            const walk = (obj, d = 0) => {
              if (!obj || d > 5) return;
              if (typeof obj === "number") {
                push(obj, `storage-json:${k}`, -20);
                return;
              }
              if (typeof obj !== "object") return;
              for (const [kk, vv] of Object.entries(obj)) {
                if (/available[-_]?to[-_]?bet|availableToBet|disponivel/i.test(kk)) {
                  if (typeof vv === "number") push(vv, `storage-json:${k}.${kk}`, 40);
                  else push(parseBrl(String(vv)), `storage-json:${k}.${kk}`, 40);
                } else if (/saldo|balance|available|fund|wallet|amount|credit/i.test(kk)) {
                  if (typeof vv === "number") push(vv, `storage-json:${k}.${kk}`, -10);
                  else push(parseBrl(String(vv)), `storage-json:${k}.${kk}`, -10);
                } else if (vv && typeof vv === "object") walk(vv, d + 1);
              }
            };
            walk(j);
          } catch {
            /* ignore */
          }
        }
      }
    } catch {
      /* ignore */
    }

    // 2) hook de rede (se já capturou) — aceita 0 disponível
    try {
      const hooked = Number(window.__BA_LAST_BALANCE__);
      const meta = window.__BA_LAST_BALANCE_META__ || {};
      if (Number.isFinite(hooked) && hooked > 0) {
        push(hooked, "fetch-hook", 30);
      } else if (hooked === 0 && meta.source === "available") {
        push(0, "fetch-hook", 55);
      }
    } catch {
      /* ignore */
    }

    // 3) DOM + shadow: header / labels / R$
    const nodes = qsAllDeep(
      "header, nav, [class*='header'], [class*='Header'], [class*='toolbar'], [class*='balance'], [class*='Balance'], [class*='saldo'], [class*='Saldo'], [class*='wallet'], [class*='Wallet'], [class*='fund'], [class*='money'], [class*='credit'], [data-balance], [data-saldo], [data-testid*='balance']",
    );
    for (const el of nodes) {
      if (isOurUi(el)) continue;
      const labeled =
        el.getAttribute?.("aria-label") ||
        el.getAttribute?.("title") ||
        el.getAttribute?.("data-balance") ||
        "";
      push(parseBrl(labeled), "dom-attr", 25);
      push(parseBrl(el.textContent || ""), "dom-node", 15);
    }

      // 4) texto completo — prioriza "disponível" (não banca total)
    try {
      const blob = (document.body?.innerText || "").replace(/\s+/g, " ");
      let m;
      const reAvail =
        /(?:Saldo\s*dispon[ií]vel|Dispon[ií]vel(?:\s*para\s*apostar)?|Available(?:\s*to\s*bet)?)[^\dR$]{0,32}(R\$\s*[\d.,]+|[\d.,]+\s*R\$|[\d.]+,\d{2})/gi;
      while ((m = reAvail.exec(blob))) {
        push(parseBrl(m[1]), "dom-available", 60);
      }
      const re =
        /(?:Saldo(?:\s*da\s*conta)?|Balance|Carteira|Wallet|Funds)[^\dR$]{0,32}(R\$\s*[\d.,]+|[\d.,]+\s*R\$|[\d.]+,\d{2})/gi;
      while ((m = re.exec(blob))) {
        push(parseBrl(m[1]), "dom-label", 35);
      }
      // fallback: R$ no topo (header) — peso médio
      const head = blob.slice(0, 2500);
      const all = [
        ...head.matchAll(
          /R\$\s*[\d.]+,\d{2}|R\$\s*[\d,]+\.\d{2}|[\d.]+,\d{2}\s*R\$|[\d,]+\.\d{2}\s*R\$/g,
        ),
      ];
      for (const x of all) push(parseBrl(x[0]), "dom-head-rs", 10);
    } catch {
      /* ignore */
    }

    if (!candidates.length) return null;

    // NÃO pegar o maior: volume/responsabilidade poluem o scrape.
    // Preferir label/API e, entre candidatos bons, o menor valor "de carteira".
    const sorted = [...candidates].sort((a, b) => {
      if (b.weight !== a.weight) return b.weight - a.weight;
      return a.balance - b.balance;
    });
    // Zero de bilhete/apostas abertas vencia o desempate por menor valor.
    const positive = sorted.filter((c) => c.balance > 0);
    const ranked = positive.length ? positive : sorted;
    const trusted = ranked.filter((c) => c.weight >= 25);
    const pool = trusted.length ? trusted : ranked.filter((c) => c.weight >= 0);
    const use = pool.length ? pool : ranked;
    const walletSized = use.filter((c) => c.balance <= 50_000);
    const pick = (walletSized.length ? walletSized : use)[0];
    return { ok: true, balance: pick.balance, via: pick.source, currency: "BRL" };
  }

  function installBalanceFetchHook() {
    try {
      chrome.runtime.sendMessage({ type: "BA_INSTALL_BALANCE_HOOK", pageUrl: location.href }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      /* ignore */
    }
  }

  const BAL_TTL_MS = 10_000;

  function invalidateBalanceCache(reason) {
    STATE.balanceAt = 0;
    if (reason) {
      /* silent — caller loga se precisar */
    }
  }

  /** Após Lay enviado: reduz disponível local e invalida cache p/ próximo sinal. */
  function noteLayLiabilitySpent(liability) {
    const spent = Number(liability);
    if (Number.isFinite(spent) && spent > 0 && Number.isFinite(Number(STATE.balance))) {
      STATE.balance = Math.max(0, Math.round((Number(STATE.balance) - spent) * 100) / 100);
      paintBalance();
      syncStakeFromBalance(STATE.targetScore);
      if (Number(STATE.balance) < 1) {
        try {
          chrome.runtime.sendMessage({
            type: "BA_SET_NO_FUNDS",
            reason: `após Lay · disp R$ ${STATE.balance}`,
          });
        } catch {
          /* ignore */
        }
      }
    }
    invalidateBalanceCache("lay-spent");
  }

  function notifyNoFundsPause(reason) {
    try {
      chrome.runtime.sendMessage({
        type: "BA_SET_NO_FUNDS",
        reason: String(reason || "SEM SALDO").slice(0, 200),
      });
    } catch {
      /* ignore */
    }
  }
  let _balPromise = null;

  /** Leitura rápida: só hook + "disponível" no texto (sem varrer storage/DOM pesado). */
  function scrapeBalanceLocalFast() {
    try {
      const hooked = Number(window.__BA_LAST_BALANCE__);
      const meta = window.__BA_LAST_BALANCE_META__ || {};
      if (Number.isFinite(hooked) && hooked > 0) {
        return { ok: true, balance: hooked, via: "fetch-hook" };
      }
      if (hooked === 0 && meta.source === "available") {
        return { ok: true, balance: 0, via: "fetch-hook" };
      }
    } catch {
      /* ignore */
    }
    try {
      const blob = (document.body?.innerText || "").replace(/\s+/g, " ").slice(0, 3500);
      const reAvail =
        /(?:Saldo\s*dispon[ií]vel|Dispon[ií]vel(?:\s*para\s*apostar)?|Available(?:\s*to\s*bet)?)[^\dR$]{0,32}(R\$\s*[\d.,]+|[\d.,]+\s*R\$|[\d.]+,\d{2})/i;
      const m = blob.match(reAvail);
      if (m) {
        const s = m[1];
        let n = null;
        let mm = s.match(/(?:R\$\s*)?([\d.]+),(\d{2})(?:\s*R\$)?/i);
        if (mm) n = Number(mm[1].replace(/\./g, "") + "." + mm[2]);
        else {
          mm = s.match(/(?:R\$\s*)?([\d,]+)\.(\d{2})(?:\s*R\$)?/i);
          if (mm) n = Number(mm[1].replace(/,/g, "") + "." + mm[2]);
        }
        if (n != null && Number.isFinite(n) && n >= 0) {
          return { ok: true, balance: Math.round(n * 100) / 100, via: "dom-available" };
        }
      }
    } catch {
      /* ignore */
    }
    return null;
  }

  async function refreshBalance(forceLog = false, opts = {}) {
    const force = opts.force === true || forceLog === true;
    // Cache fresco: pinta e sai (HUD deixa de ficar em "—" / travado).
    if (
      !force &&
      STATE.balance != null &&
      Number.isFinite(Number(STATE.balance)) &&
      Date.now() - Number(STATE.balanceAt || 0) < BAL_TTL_MS
    ) {
      paintBalance();
      return { ok: true, cached: true, balance: STATE.balance };
    }
    if (_balPromise) return _balPromise;

    _balPromise = (async () => {
      try {
        // 1) mostra algo imediatamente (hook/DOM leve) enquanto a API responde
        const localFast = scrapeBalanceLocalFast();
        if (
          localFast?.ok &&
          localFast.balance != null &&
          (STATE.balance == null || !Number.isFinite(Number(STATE.balance)))
        ) {
          STATE.balance = Number(localFast.balance);
          STATE.balanceAt = Date.now();
          STATE.balanceVia = localFast.via || "";
          STATE.balanceError = "";
          paintBalance();
        }

        const api = await remoteApiBalance();
        // Scraping pesado só se API falhar
        const local =
          api?.ok && api.balance != null
            ? localFast || scrapeBalanceLocalFast()
            : scrapeBalanceLocalFast() || scrapeBalanceLocal();

        let res = null;
        const apiOk =
          api?.ok && api.balance != null && Number.isFinite(Number(api.balance));
        if (apiOk) {
          const apiBal = Number(api.balance);
          const locBal = local?.ok ? Number(local.balance) : NaN;
          const apiVia = String(api.via || "");
          const apiTrusted = /page-api|api|fetch-hook/i.test(apiVia);
          // Available-to-bet = 0 da API é verdade — NÃO preferir DOM (volume/evento).
          if (apiTrusted && apiBal < 1) {
            res = api;
          } else if (
            apiTrusted &&
            Number.isFinite(locBal) &&
            locBal + 0.009 < apiBal / 5 &&
            apiBal > 1 &&
            /dom-available|dom-label|dom-attr|dom-node|dom-head/i.test(local?.via || "")
          ) {
            res = local;
          } else {
            res = api;
          }
        } else if (local?.ok && local.balance != null) {
          res = local;
        }

        if (res?.ok && res.balance != null && Number.isFinite(Number(res.balance))) {
          const prev = STATE.balance;
          STATE.balance = Number(res.balance);
          STATE.balanceAt = Date.now();
          STATE.balanceVia = res.via || "";
          STATE.balanceError = "";
          syncStakeFromBalance();
          paintBalance();
          if (forceLog || (prev != null && Math.abs(prev - STATE.balance) >= 0.01)) {
            const entry = resolveEntryAmount(STATE.targetScore);
            log(
              `Disponível R$ ${money(STATE.balance)} · ${resolveStakePct(STATE.targetScore)}% · Lay R$ ${money(entry)} · via ${STATE.balanceVia || "?"}`,
            );
          }
          return { ok: true, balance: STATE.balance, via: STATE.balanceVia };
        }

        STATE.balanceError = res?.error || api?.error || "não lido";
        paintBalance();
        return { ok: false, error: STATE.balanceError };
      } finally {
        _balPromise = null;
      }
    })();

    return _balPromise;
  }

  /**
   * Lay usa responsabilidade = amount. Usa available-to-bet.
   * Sem disponível suficiente (ou sem leitura), não envia a ordem.
   */
  async function ensureBalanceForLay(amount) {
    // Sempre força leitura fresca antes de enviar — cache de 10s deixava
    // segundo Lay (hold paralelo / novo sinal) passar com saldo velho.
    await refreshBalance(false, { force: true });
    if (!(Number(STATE.balance) >= 0) || !Number.isFinite(Number(STATE.balance))) {
      await new Promise((r) => setTimeout(r, 200));
      await refreshBalance(false, { force: true });
    }

    const need = Number(amount);
    const bal = Number(STATE.balance);
    if (!(need > 0) || !Number.isFinite(need)) {
      return { ok: false, error: "Responsabilidade inválida para o Lay" };
    }
    if (!Number.isFinite(bal) || bal < 0) {
      return {
        ok: false,
        error: `Saldo indisponível · não envia Lay de R$ ${money(need)}`,
        balance: null,
        amount: need,
      };
    }
    // Com exposição aberta o disponível pode ser ~R$0,xx — bloqueia qualquer Lay.
    if (bal < 1) {
      return {
        ok: false,
        error: `Disponível R$ ${money(bal)} · sem margem para novo Lay`,
        balance: bal,
        amount: need,
        insufficientBalance: true,
      };
    }
    if (bal + 0.009 < need) {
      return {
        ok: false,
        error: `Disponível R$ ${money(bal)} < resp R$ ${money(need)} · Lay bloqueado`,
        balance: bal,
        amount: need,
        insufficientBalance: true,
      };
    }
    return { ok: true, balance: bal, amount: need };
  }

  function paintReofferGate() {
    if (!ui?.reoffer) return;
    const row = ui.reoffer.closest?.(".bm-row") || ui.reoffer.parentElement;
    if (row) {
      row.title = STATE.entryTriggered
        ? "Recoloca automaticamente se a ordem for cancelada"
        : "Só age depois do ENVIAR (gatilho da entrada)";
    }
    if (ui.reofferHint) {
      ui.reofferHint.textContent = STATE.entryTriggered
        ? "Watch ativo nesta entrada"
        : "Aguarda gatilho ENVIAR";
      ui.reofferHint.hidden = false;
    }
  }

  function armEntryTrigger() {
    STATE.entryTriggered = true;
    try {
      void chrome.storage.local.set({ entryTriggered: true, entryTriggeredAt: Date.now() });
    } catch {
      /* ignore */
    }
    paintReofferGate();
  }

  function disarmEntryTrigger() {
    STATE.entryTriggered = false;
    try {
      void chrome.storage.local.set({ entryTriggered: false });
    } catch {
      /* ignore */
    }
    paintReofferGate();
  }

  function trackOfferFromPlace(res, meta) {
    if (!res?.ok) return null;
    const side = (meta.side || res.side || "lay").toLowerCase();
    const score = meta.score || STATE.targetScore || "3-3";
    const eventName =
      meta.event ||
      res.quote?.eventName ||
      STATE.openPosition?.eventName ||
      "";
    const stake = Number(res.stake || meta.stake || 0);
    const odds = Number(res.odds || meta.odds || 0);
    // Lay: mostrar Resp efetiva do mercado (stake×(odd−1)), não o valor pedido
    let amountStr = String(meta.amount || "");
    if (side === "lay") {
      const eff =
        Number(res.liability) ||
        (stake > 0 && odds > 1 ? Math.round(stake * (odds - 1) * 100) / 100 : NaN);
      if (Number.isFinite(eff) && eff > 0) amountStr = String(eff);
    } else if (Number(res.stake) > 0) {
      amountStr = String(res.stake);
    }
    const entry = {
      key: `${side}-${score}`,
      offerId: String(res.offerId || ""),
      side,
      odds,
      stake,
      amount: amountStr,
      score,
      eventId: String(res.eventId || res.quote?.eventId || STATE.lastEventId || ""),
      eventName,
      marketId: String(res.marketId || res.quote?.marketId || ""),
      runnerId: String(res.runnerId || res.quote?.runnerId || ""),
      operationId: String(
        meta.operationId || STATE.openPosition?.operationId || "",
      ),
      note: String(meta.note || ""),
      reoffers: 0,
      placedAt: Date.now(),
      lastStatus: "open",
    };
    STATE.trackedOffers = (STATE.trackedOffers || []).filter((t) => t.key !== entry.key);
    STATE.trackedOffers.push(entry);
    persistTrackedOffers();
    void attachOfferIdIfMissing(entry);

    pushSessionHistory({
      type: meta.reoffer ? "reoffer" : "place",
      side,
      score,
      odds: entry.odds,
      stake: entry.stake,
      amount: entry.amount,
      event: eventName || `Event ${entry.eventId || "—"}`,
      eventId: entry.eventId,
      offerId: entry.offerId,
      status: meta.reoffer ? "recolocado" : "proposto",
      note: meta.note || "",
    });
    return entry;
  }

  function pushSessionHistory(row) {
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: Date.now(),
      type: row.type || "place",
      side: String(row.side || "").toLowerCase(),
      score: row.score || STATE.targetScore || "3-3",
      odds: row.odds != null ? Number(row.odds) : null,
      stake: row.stake != null ? Number(row.stake) : null,
      amount: row.amount != null ? String(row.amount) : "",
      event: row.event || "",
      eventId: row.eventId || "",
      offerId: row.offerId || "",
      status: row.status || "proposto",
      note: row.note || "",
      profit:
        row.profit != null && Number.isFinite(Number(row.profit))
          ? Math.round(Number(row.profit) * 100) / 100
          : null,
    };
    STATE.sessionHistory = [item, ...(STATE.sessionHistory || [])].slice(0, 80);
    persistSessionHistory();
    paintHistory();
    paintHud();
    return item;
  }

  function persistSessionHistory() {
    try {
      void chrome.storage.local.set({
        sessionHistory: STATE.sessionHistory || [],
        sessionHistoryAt: Date.now(),
      });
    } catch {
      /* ignore */
    }
  }

  async function restoreSessionHistory() {
    try {
      const data = await chrome.storage.local.get({ sessionHistory: [], sessionHistoryAt: 0 });
      const rows = Array.isArray(data.sessionHistory) ? data.sessionHistory : [];
      // Descarta histórico com mais de 12h
      const age = Date.now() - Number(data.sessionHistoryAt || 0);
      if (!rows.length || age > 12 * 60 * 60 * 1000) return;
      if ((STATE.sessionHistory || []).length) return;
      STATE.sessionHistory = rows.slice(0, 80);
    } catch {
      /* ignore */
    }
  }

  function formatHistTime(ts) {
    try {
      return new Date(ts).toLocaleTimeString("pt-BR", {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });
    } catch {
      return "—";
    }
  }

  function money(n) {
    const v = Number(n);
    if (!Number.isFinite(v)) return "—";
    return v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function parseMoneyBr(raw) {
    const s = String(raw || "").trim();
    if (!s) return null;
    // "1.234,56" ou "35,42" ou "1.26"
    if (s.includes(",")) {
      const n = Number(s.replace(/\./g, "").replace(",", "."));
      return Number.isFinite(n) ? n : null;
    }
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function startOfLocalDay(ts = Date.now()) {
    const d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  /** Lucro estimado da posição aberta (green Lay→Back). */
  function estimatePositionProfit(pos, backOdds) {
    if (!pos) return null;
    const m = tradeMath();
    const layOdds = Number(pos.layOdds);
    const layStake = Number(pos.layStake);
    const B = Number(backOdds);
    if (m && layStake > 0 && layOdds > 1.01 && B > 1.01) {
      const p = m.greenProfit(layStake, layOdds, B);
      if (p != null && Number.isFinite(p)) return Math.round(p * 100) / 100;
    }
    const liab = Number(pos.liability);
    const pct = Number(pos.profitPct || STATE.profitPct) || 1;
    if (liab > 0) return Math.round(((liab * pct) / 100) * 100) / 100;
    return null;
  }

  function paintHistory() {
    if (!ui?.histList) return;
    const rows = STATE.sessionHistory || [];
    if (ui.histCount) {
      ui.histCount.textContent = String(rows.length);
      ui.histCount.hidden = rows.length === 0;
    }
    if (!rows.length) {
      ui.histList.innerHTML = `<p class="bm-hist-empty">Nenhuma ordem nesta sessão.</p>`;
      return;
    }
    ui.histList.innerHTML = rows
      .map((r) => {
        const side = (r.side || "").toUpperCase();
        const sideCls = r.side === "back" ? "back" : "lay";
        const valor =
          r.side === "lay"
            ? `Resp R$ ${money(r.amount || r.stake)} · stake ${money(r.stake)}`
            : `Stake R$ ${money(r.stake || r.amount)}`;
        return `<article class="bm-hist-item">
          <header>
            <span class="bm-hist-side ${sideCls}">${side || "—"}</span>
            <span class="bm-hist-status">${r.status || "—"}</span>
            <time>${formatHistTime(r.at)}</time>
          </header>
          <p class="bm-hist-event">${escapeHtml(r.event || "Evento —")}</p>
          <p class="bm-hist-meta">${escapeHtml(r.score || "3-3")} · odd <strong>x${r.odds ?? "—"}</strong></p>
          <p class="bm-hist-meta">${escapeHtml(valor)}${r.offerId ? ` · id ${escapeHtml(String(r.offerId).slice(-8))}` : ""}</p>
          ${
            r.profit != null
              ? `<p class="bm-hist-note">Lucro R$ ${money(r.profit)}</p>`
              : r.note
                ? `<p class="bm-hist-note">${escapeHtml(r.note)}</p>`
                : ""
          }
        </article>`;
      })
      .join("");
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function setHistoryOpen(open) {
    STATE.historyOpen = !!open;
    if (!ui?.histPop) return;
    if (STATE.historyOpen) {
      ui.histPop.hidden = false;
      ui.histPop.removeAttribute("hidden");
      ui.histPop.classList.add("is-open");
      paintHistory();
    } else {
      ui.histPop.hidden = true;
      ui.histPop.setAttribute("hidden", "");
      ui.histPop.classList.remove("is-open");
    }
  }

  function findOfferMatch(offers, tracked, { allowFingerprint = true } = {}) {
    if (!Array.isArray(offers) || !tracked) return null;
    // Com id conhecido: só casa por id + mesmo lado (evita BACK herdar id do LAY)
    if (tracked.offerId) {
      const byId = offers.find((o) => o.id && String(o.id) === String(tracked.offerId));
      if (!byId) return null;
      if (tracked.side && byId.side && String(byId.side).toLowerCase() !== String(tracked.side).toLowerCase()) {
        return null;
      }
      return byId;
    }
    if (!allowFingerprint) return null;
    const hits = offers.filter((o) => {
      if (tracked.runnerId && o.runnerId && o.runnerId !== tracked.runnerId) return false;
      if (tracked.marketId && o.marketId && o.marketId !== tracked.marketId) return false;
      if (tracked.side && o.side && o.side !== tracked.side) return false;
      if (tracked.odds && o.odds != null && Math.abs(Number(o.odds) - Number(tracked.odds)) > 0.011) {
        return false;
      }
      if (
        Number(tracked.stake) > 0 &&
        o.stake != null &&
        Math.abs(Number(o.stake) - Number(tracked.stake)) > 0.02
      ) {
        return false;
      }
      return true;
    });
    if (!hits.length) return null;
    hits.sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
    return hits[0];
  }

  function classifyLocal(offer) {
    if (!offer) return "cancelled";
    const st = String(offer.status || "").toLowerCase().trim();
    const rem = offer.remaining;
    const sizeMatched = Number(offer.sizeMatched);
    const stake = Number(offer.stake);
    if (/(cancel|void|fail|laps|dead|withdraw|closed|delet|remov|anulado|expir)/i.test(st)) {
      return "cancelled";
    }
    const statusMatched = /(match|filled|executed|settled|correspond|casad)/i.test(st);
    const remainingGone = rem != null && rem <= 0.009;
    const filledBySize =
      Number.isFinite(sizeMatched) &&
      sizeMatched > 0.009 &&
      (remainingGone ||
        (Number.isFinite(stake) && stake > 0 && sizeMatched >= stake - 0.02));
    if (statusMatched || filledBySize) return "matched";
    // remaining 0 sem status de cancel → tratado como casado só se status “vivo”
    if (remainingGone) {
      if (!st || ["open", "edited", "delayed", "pending", "matched"].includes(st)) {
        return "matched";
      }
      return "cancelled";
    }
    if (["open", "edited", "delayed", "pending"].includes(st)) return "open";
    if (!st && rem != null && rem > 0) return "open";
    // status desconhecido mas oferta ainda listada → não recoloca (evita duplicar)
    return "unknown";
  }

  function persistTrackedOffers() {
    try {
      void chrome.storage.local.set({
        trackedOffers: (STATE.trackedOffers || []).map((t) => ({
          key: t.key,
          offerId: t.offerId || "",
          side: t.side,
          odds: t.odds,
          stake: t.stake,
          amount: t.amount,
          score: t.score,
          eventId: t.eventId || "",
          eventName: t.eventName || "",
          marketId: t.marketId || "",
          runnerId: t.runnerId || "",
          reoffers: t.reoffers || 0,
          placedAt: t.placedAt || Date.now(),
          lastStatus: t.lastStatus || "open",
          missingSince: t.missingSince || 0,
          abandon: !!t.abandon,
          layMatched: t.layMatched === true,
        })),
      });
    } catch {
      /* ignore */
    }
  }

  const ACTIVE_TRADE_MAX_AGE_MS = 4 * 3600 * 1000;

  function upsertActiveTrade(partial = {}) {
    try {
      const prev =
        STATE.activeTrade && typeof STATE.activeTrade === "object"
          ? STATE.activeTrade
          : {};
      const next = {
        ...prev,
        ...partial,
        startedAt: prev.startedAt || Date.now(),
        updatedAt: Date.now(),
      };
      if (!next.phase) next.phase = "attempted";
      STATE.activeTrade = next;
      void chrome.storage.local.set({ activeTrade: next });
    } catch {
      /* ignore */
    }
  }

  function clearActiveTrade(reason) {
    const had = !!STATE.activeTrade;
    STATE.activeTrade = null;
    try {
      void chrome.storage.local.set({ activeTrade: null });
    } catch {
      /* ignore */
    }
    if (had && reason) log(`Ledger trade encerrado · ${reason}`);
  }

  async function restoreActiveTrade() {
    try {
      const data = await chrome.storage.local.get({ activeTrade: null });
      const t = data.activeTrade;
      if (!t || typeof t !== "object") {
        STATE.activeTrade = null;
        return null;
      }
      const age = Date.now() - Number(t.updatedAt || t.startedAt || t.at || 0);
      if (age > ACTIVE_TRADE_MAX_AGE_MS || t.phase === "closed") {
        clearActiveTrade(age > ACTIVE_TRADE_MAX_AGE_MS ? "expirado" : "já fechado");
        return null;
      }
      STATE.activeTrade = t;
      return t;
    } catch {
      STATE.activeTrade = null;
      return null;
    }
  }

  /** Reidrata openPosition a partir do ledger / tracked — anti-abandono. */
  async function resumeActiveTrade() {
    if (STATE.openPosition) return STATE.openPosition;
    const t = STATE.activeTrade || (await restoreActiveTrade());
    if (!t) return null;
    // Hold (só Lay) não usa green slot
    if (t.flowMode === "lay" || t.exitMode === "hold") return null;
    if (!["attempted", "unmatched", "matched", "awaiting_back"].includes(t.phase)) {
      return null;
    }
    const layOdds = Number(t.layOdds);
    if (!(layOdds > 1.01)) return null;

    const pageEid = pageEventIdFromUrl();
    const tradeEid = String(t.eventId || "");
    if (tradeEid && pageEid && tradeEid !== pageEid) {
      // Outra aba/evento — não reidrata aqui (storage compartilhado).
      return null;
    }

    log(
      `Anti-abandono · retomando ${t.phase} · Lay ${layOdds} · ${t.score || "3-3"} · ${tradeEid || "—"}`,
    );
    armEntryTrigger();
    return syncOpenPositionFromLay({
      score: t.score || "3-3",
      odds: layOdds,
      stake: t.layStake,
      amount: t.liability,
      eventId: t.eventId || "",
      eventName: t.eventName || "",
      offerId: t.offerId || "",
      marketId: t.marketId || "",
      runnerId: t.runnerId || "",
      layMatched:
        t.phase === "matched" ||
        t.phase === "awaiting_back" ||
        t.layMatched === true,
      backProposed: t.phase === "awaiting_back" || t.backProposed === true,
    });
  }

  async function restoreTrackedOffers() {
    // Anti-abandono: restaura watches abertos (antes apagava tudo no reload).
    try {
      const data = await chrome.storage.local.get({ trackedOffers: [] });
      const rows = Array.isArray(data.trackedOffers) ? data.trackedOffers : [];
      const maxAge = ACTIVE_TRADE_MAX_AGE_MS;
      STATE.trackedOffers = rows
        .filter(
          (t) =>
            t &&
            !t.abandon &&
            Date.now() - Number(t.placedAt || 0) < maxAge &&
            (t.side === "lay" || t.side === "back"),
        )
        .map((t) => ({
          ...t,
          abandon: false,
          offerId: String(t.offerId || ""),
          eventId: String(t.eventId || ""),
        }));
      if (STATE.trackedOffers.length) {
        log(`Watch restaurado · ${STATE.trackedOffers.length} oferta(s) ativa(s)`);
        armEntryTrigger();
        persistTrackedOffers();
      }
    } catch {
      STATE.trackedOffers = [];
    }
  }

  async function attachOfferIdIfMissing(entry) {
    if (!entry || entry.offerId) return entry;
    const pack = await remoteApiOffers();
    if (!pack?.ok) return entry;
    const hit = findOfferMatch(pack.offers || [], entry, { allowFingerprint: true });
    if (hit?.id) {
      entry.offerId = String(hit.id);
      if (Number(hit.stake) > 0) entry.stake = Number(hit.stake);
      persistTrackedOffers();
      // Atualiza o card do histórico da sessão com o id real
      const hist = (STATE.sessionHistory || []).find(
        (h) =>
          !h.offerId &&
          h.side === entry.side &&
          h.score === entry.score &&
          Math.abs(Number(h.odds || 0) - Number(entry.odds || 0)) < 0.02,
      );
      if (hist) {
        hist.offerId = entry.offerId;
        if (entry.side === "lay" && Number(entry.stake) > 0 && Number(entry.odds) > 1) {
          hist.amount = String(Math.round(entry.stake * (entry.odds - 1) * 100) / 100);
          hist.stake = entry.stake;
        }
        persistSessionHistory();
        paintHistory();
      }
      log(`Watch · id capturado ${String(hit.id).slice(-8)}`);
    }
    return entry;
  }

  async function reofferTracked(tracked) {
    if (!tracked || tracked.abandon) {
      return { ok: false, error: "oferta abandonada" };
    }
    // Após FT não recoloca Back
    if (tracked.side === "back" && !STATE.openPosition) {
      tracked.abandon = true;
      persistTrackedOffers();
      return { ok: false, error: "sem posição · não recoloca Back" };
    }
    const max = Number(STATE.maxReoffers) || 15;
    if (!STATE.entryTriggered) {
      return { ok: false, error: "sem gatilho de entrada" };
    }
    if (tracked.reofferBusy) return { ok: false, error: "reoffer busy" };
    if (tracked.reoffers >= max) {
      log(`Recolocar ${tracked.side} parado · máx ${max} tentativas`);
      return { ok: false, error: "max reoffers" };
    }

    tracked.reofferBusy = true;
    try {
      // Anti-duplicata: se já existe oferta aberta igual, só reidrata o id
      const pack = await remoteApiOffers();
      if (pack?.ok) {
        const twin = (pack.offers || []).find((o) => {
          if (classifyLocal(o) !== "open") return false;
          if (tracked.side && o.side && o.side !== tracked.side) return false;
          if (tracked.runnerId && o.runnerId && o.runnerId !== tracked.runnerId) return false;
          if (tracked.marketId && o.marketId && o.marketId !== tracked.marketId) return false;
          if (
            tracked.odds &&
            o.odds != null &&
            Math.abs(Number(o.odds) - Number(tracked.odds)) > 0.011
          ) {
            return false;
          }
          return true;
        });
        if (twin?.id) {
          tracked.offerId = String(twin.id);
          tracked.placedAt = Date.now();
          tracked.missingSince = 0;
          tracked.lastStatus = "open";
          persistTrackedOffers();
          log(
            `Recolocar ${tracked.side} ignorado · já há aberta id ${String(twin.id).slice(-8)}`,
          );
          return { ok: true, deduped: true, res: { offerId: twin.id } };
        }
      }

      tracked.reoffers += 1;
      log(
        `Ordem ${tracked.side} cancelada antes de casar · recolocando #${tracked.reoffers} @ ${tracked.odds}…`,
      );
      pushSessionHistory({
        type: "cancelled",
        side: tracked.side,
        score: tracked.score,
        odds: tracked.odds,
        stake: tracked.stake,
        amount: tracked.amount,
        event: tracked.eventName || `Event ${tracked.eventId || "—"}`,
        eventId: tracked.eventId,
        offerId: tracked.offerId,
        status: "cancelado",
        note: `recolocar #${tracked.reoffers}`,
      });
      setStatusNote(`RECOLOCAR ${tracked.side.toUpperCase()}…`);

      const amount =
        tracked.side === "lay"
          ? tracked.amount || STATE.savedStake
          : String(
              Number(tracked.stake) > 0
                ? tracked.stake
                : tracked.amount || tracked.stake || "",
            );
      if (!amount || Number(amount) <= 0) {
        log(`Recolocar ${tracked.side} abortado · stake/valor inválido`);
        return { ok: false, error: "stake inválida no watch" };
      }
      if (tracked.side === "lay") {
        const balCheck = await ensureBalanceForLay(amount);
        if (!balCheck.ok) {
          log(`Recolocar Lay bloqueado · ${balCheck.error}`);
          setStatusNote("SEM SALDO");
          return {
            ok: false,
            error: balCheck.error,
            insufficientBalance: true,
          };
        }
      }
      if (
        isRecentDuplicateProposal(
          tracked.side,
          tracked.score,
          tracked.odds,
          tracked.side === "back" ? tracked.stake : tracked.amount || tracked.stake,
          tracked.eventId,
          25000,
        ) ||
        isIdenticalBetCooling(
          tracked.side,
          tracked.score,
          tracked.odds,
          tracked.side === "back" ? tracked.stake : tracked.amount || tracked.stake,
          tracked.eventId,
        )
      ) {
        log(`Recolocar ${tracked.side} bloqueado · proposta idêntica recente`);
        return { ok: false, error: "duplicata recente" };
      }
      const res = await remoteApiPlace(amount, tracked.side, tracked.score, {
        odds: tracked.odds,
        eventId: tracked.eventId || STATE.openPosition?.eventId,
        operationId:
          tracked.operationId || STATE.openPosition?.operationId || undefined,
        eventName: tracked.eventName || STATE.openPosition?.eventName,
      });
      if (!res?.ok) {
        if (res?.identicalTooSoon || /identical\s*bet|too\s*quickly/i.test(res?.error || "")) {
          markIdenticalBetCooldown(
            tracked.side,
            tracked.score,
            tracked.odds,
            tracked.side === "back" ? tracked.stake : amount,
            tracked.eventId,
            30_000,
          );
          const twin = await recoverOpenTwinOffer(
            tracked.side,
            tracked.score,
            tracked.odds,
            tracked.eventId,
          );
          if (twin?.id) {
            tracked.offerId = String(twin.id);
            tracked.placedAt = Date.now();
            tracked.missingSince = 0;
            tracked.lastStatus = "open";
            persistTrackedOffers();
            log(
              `Recolocar ${tracked.side}: bolsa recusou duplicata · mantém aberta id ${String(twin.id).slice(-8)}`,
            );
            return { ok: true, deduped: true, res: { offerId: twin.id, identicalTooSoon: true } };
          }
        }
        log(`Falha ao recolocar ${tracked.side}: ${res?.error || "?"}`);
        if (
          tracked.side === "back" &&
          isMarketDeadError(res?.error) &&
          STATE.openPosition?.layMatched
        ) {
          tracked.abandon = true;
          persistTrackedOffers();
          await finalizeTradeOnFullTime({
            eventId: tracked.eventId || STATE.openPosition.eventId,
            score: STATE.liveScore?.label || "",
            status: "FT",
          });
          return { ok: false, error: res?.error, marketDead: true };
        }
        pushSessionHistory({
          type: "error",
          side: tracked.side,
          score: tracked.score,
          odds: tracked.odds,
          stake: tracked.stake,
          amount: tracked.amount,
          event: tracked.eventName || "",
          eventId: tracked.eventId,
          offerId: tracked.offerId,
          status: "erro",
          note: res?.error || "falha reoffer",
        });
        return res;
      }
      tracked.offerId = String(res.offerId || "");
      tracked.stake = Number(res.stake || tracked.stake);
      tracked.odds = Number(res.odds || tracked.odds);
      tracked.placedAt = Date.now();
      tracked.lastStatus = "open";
      tracked.missingSince = 0;
      if (res.marketId) tracked.marketId = String(res.marketId);
      if (res.runnerId) tracked.runnerId = String(res.runnerId);
      if (res.eventId || res.quote?.eventId) {
        tracked.eventId = String(res.eventId || res.quote.eventId);
      }
      if (res.quote?.eventName) tracked.eventName = res.quote.eventName;
      persistTrackedOffers();
      void attachOfferIdIfMissing(tracked);
      pushSessionHistory({
        type: "reoffer",
        side: tracked.side,
        score: tracked.score,
        odds: tracked.odds,
        stake: tracked.stake,
        amount: tracked.amount,
        event: tracked.eventName || res.quote?.eventName || "",
        eventId: tracked.eventId,
        offerId: tracked.offerId,
        status: "recolocado",
        note: `#${tracked.reoffers}`,
      });
      log(`Recolocado ${tracked.side} · id ${tracked.offerId || "?"} · odd ${tracked.odds}`);
      if (tracked.side === "lay") {
        syncOpenPositionFromLay(tracked);
        const sc = tracked.score || STATE.targetScore || "3-3";
        if (!hasTrackedBack(sc) && !STATE.openPosition?.backProposed) {
          void tryAutoBack();
        }
      }
      return { ok: true, res };
    } finally {
      tracked.reofferBusy = false;
    }
  }

  function syncOpenPositionFromLay(tracked) {
    const layOdds = Number(tracked.odds);
    if (!(layOdds > 1.01)) return null;
    const score = tracked.score || STATE.targetScore || "3-3";
    const alreadyBack = hasTrackedBack(score) || !!STATE.openPosition?.backProposed;
    const stake = Number(tracked.stake) || 0;
    const liab =
      Number(tracked.amount) ||
      (stake > 0 ? Math.round(stake * (layOdds - 1) * 100) / 100 : 0);
    // Só marca casado com flag explícita — `undefined !== false` virava true
    // e disparava Back com Lay ainda unmatched (ex.: após reoffer / suspend).
    const layMatched = tracked.layMatched === true;

    armEntryTrigger();
    const pos = lockLayEntry({
      score,
      layOdds,
      layStake: stake,
      liability: liab,
      requestedLiability: liab,
      eventId: tracked.eventId || STATE.lastEventId || "",
      eventName: tracked.eventName || "",
      offerId: tracked.offerId || "",
      profitPct: STATE.profitPct,
      backProposed: alreadyBack,
      placeMode: "synced",
      layMatched,
    });
    if (alreadyBack) {
      STATE.tradePhase = "idle";
      persistOpenPosition();
    } else if (layMatched) {
      setStatusNote(
        pos?.backTarget
          ? `AGUARDANDO BACK · — / ${pos.backTarget}`
          : "AGUARDANDO BACK",
      );
    } else {
      setStatusNote(
        pos?.backTarget
          ? `AGUARDANDO LAY CASAR · depois Back ≥ ${pos.backTarget}`
          : "AGUARDANDO LAY CASAR",
      );
    }
    return pos;
  }

  /** Cotação utilizável = mercado não suspenso / com book. */
  function quoteLooksLive(q) {
    const lay = Number(q?.odds ?? q?.layOdds);
    const back = Number(q?.backOdds);
    return (
      (Number.isFinite(lay) && lay > 1.01) ||
      (Number.isFinite(back) && back > 1.01)
    );
  }

  async function marketLooksTradable(score, opts = {}) {
    try {
      const q = await remoteApiQuote(score || STATE.targetScore || "3-3", {
        eventId: opts.eventId || STATE.lastEventId || undefined,
        marketId: opts.marketId || undefined,
        runnerId: opts.runnerId || undefined,
      });
      if (!q?.ok || !quoteLooksLive(q)) {
        return { live: false, quote: q || null };
      }
      return { live: true, quote: q };
    } catch {
      return { live: false, quote: null };
    }
  }

  function hasTrackedBack(score) {
    const s = score || STATE.targetScore || "3-3";
    return (STATE.trackedOffers || []).some(
      (t) =>
        t.side === "back" &&
        t.score === s &&
        !t.abandon &&
        t.lastStatus !== "matched" &&
        t.lastStatus !== "cancelled",
    );
  }

  function isMarketDeadError(err) {
    return /market\s*(closed|not\s*open|inactive|finished|settled)|mercado\s*(fechado|encerrado|suspenso|finalizado)|evento\s*encerrado|no\s*longer\s*(available|open)|betting\s*(closed|suspended)|not\s*accepting/i.test(
      String(err || ""),
    );
  }

  /** Mesma proposta (lado+placar+odd+stake+evento) nos últimos N ms? */
  function isRecentDuplicateProposal(side, score, odds, stake, eventId, windowMs = 20000) {
    const rows = STATE.sessionHistory || [];
    const now = Date.now();
    const o = Number(odds);
    const st = Number(stake);
    return rows.some((r) => {
      if (now - Number(r.at || 0) > windowMs) return false;
      if (String(r.side || "").toLowerCase() !== String(side || "").toLowerCase()) return false;
      if ((r.score || "3-3") !== (score || "3-3")) return false;
      if (eventId && r.eventId && String(r.eventId) !== String(eventId)) return false;
      if (Number.isFinite(o) && r.odds != null && Math.abs(Number(r.odds) - o) > 0.05) return false;
      if (Number.isFinite(st) && r.stake != null && Math.abs(Number(r.stake) - st) > 0.05) return false;
      return /proposto|recolocado|id[eê]ntic|duplicat/i.test(String(r.status || r.note || ""));
    });
  }

  /** Cooldown após "identical bet so quickly" da API da bolsa. */
  const _identicalBetCooldown = new Map();
  function placeFingerprint(side, score, odds, stake, eventId) {
    return [
      String(side || "lay").toLowerCase(),
      String(score || "3-3"),
      Number(odds).toFixed(2),
      Number(stake).toFixed(2),
      String(eventId || ""),
    ].join("|");
  }
  function isIdenticalBetCooling(side, score, odds, stake, eventId) {
    const key = placeFingerprint(side, score, odds, stake, eventId);
    const until = _identicalBetCooldown.get(key) || 0;
    return Date.now() < until;
  }
  function markIdenticalBetCooldown(side, score, odds, stake, eventId, ms = 25_000) {
    const key = placeFingerprint(side, score, odds, stake, eventId);
    _identicalBetCooldown.set(key, Date.now() + ms);
  }

  async function recoverOpenTwinOffer(side, score, odds, eventId) {
    const pack = await remoteApiOffers();
    if (!pack?.ok) return null;
    const wantOdd = Number(odds);
    return (
      (pack.offers || []).find((o) => {
        if (classifyLocal(o) !== "open") return false;
        if (String(o.side || "").toLowerCase() !== String(side || "lay").toLowerCase()) {
          return false;
        }
        if (eventId && o.eventId && String(o.eventId) !== String(eventId)) return false;
        if (
          Number.isFinite(wantOdd) &&
          o.odds != null &&
          Math.abs(Number(o.odds) - wantOdd) > 0.05
        ) {
          return false;
        }
        return true;
      }) || null
    );
  }

  let _watchBusy = false;
  let _offersFailAt = 0;
  let _layTimeoutBusy = false;

  /** Máx. ticks que a cotação Lay pode subir vs entrada antes de desistir. */
  const LAY_DRIFT_MAX_TICKS = 4;

  function ticksBetweenOdds(fromOdds, toOdds) {
    const m = tradeMath();
    if (m && typeof m.ticksBetween === "function") {
      return m.ticksBetween(fromOdds, toOdds);
    }
    return NaN;
  }

  function unmatchedLayTimeoutMs() {
    const n = Number(STATE.layMatchTimeoutMs);
    return Number.isFinite(n) && n >= 5_000 ? n : 30_000;
  }

  async function abandonUnmatchedLay(pos, opts = {}) {
    const score = opts.score || pos.score || STATE.targetScore || "3-3";
    const cancelIds = [...new Set((opts.cancelIds || []).map((id) => String(id || "").trim()).filter(Boolean))];

    disarmEntryTrigger();
    STATE.trackedOffers = (STATE.trackedOffers || []).filter((t) => {
      if (t.side !== "lay") return true;
      if ((t.score || "") !== score) return true;
      if (pos.eventId && t.eventId && String(t.eventId) !== String(pos.eventId)) {
        return true;
      }
      t.abandon = true;
      return false;
    });
    persistTrackedOffers();

    setStatusNote(opts.busyNote || "CANCELANDO LAY…");
    log(opts.logLine || `Lay desistiu · ${opts.note || "cancelando"}`);

    const cancelRes = cancelIds.length
      ? await remoteApiCancel(cancelIds, {
          operationId: pos.operationId,
          eventId: pos.eventId,
          eventName: pos.eventName,
          marketId: pos.marketId,
          score,
        })
      : { ok: false, error: "sem offerId aberto" };

    if (!cancelRes?.ok && (await ensureLayMatched(pos))) {
      log("Cancel Lay falhou · Lay já casado — seguindo Back");
      await promoteLayMatched(pos, {
        offerId: cancelIds[0] || pos.offerId || "",
        score,
        odds: pos.layOdds,
        stake: pos.layStake,
        eventId: pos.eventId,
        eventName: pos.eventName,
      });
      return false;
    }

    if (!cancelRes?.ok) {
      setStatusNote("AGUARDANDO LAY CASAR");
      log(`Cancel Lay falhou · mantém operação · ${cancelRes?.error || "erro"}`);
      return false;
    }

    pushSessionHistory({
      type: "cancelled",
      side: "lay",
      score,
      odds: pos.layOdds,
      stake: pos.layStake,
      amount: String(pos.liability || ""),
      event: pos.eventName || `Event ${pos.eventId || "—"}`,
      eventId: pos.eventId,
      offerId: cancelIds[0] || pos.offerId || "",
      status: opts.status || "cancelled",
      note: opts.note || "cancelado",
    });

    reportOperation("failed", {
      operationId: pos.operationId,
      eventId: pos.eventId,
      score: pos.score,
      layOdds: pos.layOdds,
      odds: pos.layOdds,
      stake: pos.layStake,
      liability: pos.liability,
      execStatus: "failed",
      message: opts.message || opts.note || "Lay cancelado",
    });

    clearOpenPosition(opts.note || "Lay cancelado");
    setStatusNote(opts.doneNote || "LAY DESISTIU");
    flashHud();
    return true;
  }

  /**
   * Lay aberto sem casar:
   * - Aguarda enquanto houver cotação e a odd NÃO subiu > 4 ticks vs a entrada.
   * - Desiste (cancela) se a cotação Lay subiu mais de 4 ticks.
   * - Desiste (cancela) se passou o timeout sem casar (default 30s).
   * - Oferta ausente não é confirmação: só status/valor explicitamente casados
   *   autorizam o Back.
   */
  async function cancelStaleUnmatchedLay() {
    if (_layTimeoutBusy) return false;
    const pos = STATE.openPosition;
    if (!pos || pos.layMatched === true || pos.backProposed) return false;
    const age = Date.now() - Number(pos.at || 0);
    // Grace pós-envio: deixa a ordem entrar no book / cotação estabilizar.
    if (age < 5_000) return false;

    _layTimeoutBusy = true;
    try {
      const score = pos.score || STATE.targetScore || "3-3";
      const entryLay = Number(pos.layOdds);
      const trackedIds = (STATE.trackedOffers || [])
        .filter(
          (t) =>
            t.side === "lay" &&
            (t.score || "") === score &&
            (!pos.eventId ||
              !t.eventId ||
              String(t.eventId) === String(pos.eventId)),
        )
        .map((t) => t.offerId)
        .filter(Boolean);
      const offerIds = [
        ...new Set([pos.offerId, ...trackedIds].filter(Boolean)),
      ];

      if (await ensureLayMatched(pos)) return false;

      let openHit = null;
      const pack = await remoteApiOffers();
      if (pack?.ok) {
        const offers = pack.offers || [];
        if (offerIds.length) {
          openHit = offers.find((o) => {
            const oid = String(o.id || o.offerId || o.betId || "");
            return (
              offerIds.some((id) => String(id) === oid) &&
              classifyLocal(o) === "open"
            );
          });
        }
        if (!openHit) {
          const fp = findOfferMatch(
            offers,
            {
              side: "lay",
              score,
              odds: pos.layOdds,
              stake: pos.layStake,
              eventId: pos.eventId,
            },
            { allowFingerprint: true },
          );
          if (fp && classifyLocal(fp) === "open") openHit = fp;
        }
      }

      // Cotação atual — também decide se sumiço de /offers = casado ou suspend.
      let marketLay = Number(STATE.liveLayOdds);
      try {
        const q = await remoteApiQuote(score, {
          eventId: pos.eventId || STATE.lastEventId || undefined,
          marketId: pos.marketId || undefined,
          runnerId: pos.runnerId || undefined,
        });
        const qLay = Number(q?.odds);
        if (Number.isFinite(qLay) && qLay > 1.01) {
          marketLay = qLay;
          applyLiveQuote(q, { allowEventBind: true });
        } else if (!q?.ok || !quoteLooksLive(q)) {
          marketLay = NaN;
        }
      } catch {
        /* usa liveLayOdds se houver */
      }

      if (!openHit) {
        for (const id of offerIds) {
          const found = await lookupOfferById(id);
          if (!found) continue;
          const st = classifyLocal(found);
          if (st === "matched") {
            log(`Lay confirmado fora da lista aberta · id ${id}`);
            await promoteLayMatched(pos, {
              offerId: id,
              odds: found.matchedOdds || found.odds || pos.layOdds,
              stake: found.sizeMatched || found.stake || pos.layStake,
              eventId: found.eventId || pos.eventId,
              eventName: pos.eventName,
              score,
            });
            return false;
          }
          if (st === "open") {
            openHit = found;
            break;
          }
        }
      }

      if (!openHit) {
        // A API pode omitir uma ordem cancelada, expirada ou suspensa. Nunca
        // inferir match pelo desaparecimento: sem status matched + stake
        // matched, manter o Back bloqueado.
        log("Lay ausente em /offers sem confirmação explícita · Back bloqueado");
        setStatusNote("LAY NÃO CONFIRMADO · BACK BLOQUEADO");
        return false;
      }

      const timedOut = age >= unmatchedLayTimeoutMs();
      if (!(entryLay > 1.01) || !(marketLay > 1.01)) {
        if (!timedOut) {
          setStatusNote("AGUARDANDO LAY CASAR · mercado suspenso");
          return false;
        }
      }

      const driftedUp = marketLay > entryLay + 1e-9;
      const ticksUp = driftedUp
        ? ticksBetweenOdds(entryLay, marketLay)
        : 0;
      const driftCancel =
        driftedUp && Number.isFinite(ticksUp) && ticksUp > LAY_DRIFT_MAX_TICKS;

      if (driftCancel || timedOut) {
        const cancelIds = [
          ...new Set(
            [openHit.id || openHit.offerId, ...offerIds]
              .map((x) => String(x || "").trim())
              .filter(Boolean),
          ),
        ];
        const ageSec = Math.round(age / 1000);
        const note = driftCancel
          ? `cancelado · cotação +${ticksUp} ticks (${formatHudOdd(entryLay)}→${formatHudOdd(marketLay)})`
          : `cancelado · Lay unmatched ${ageSec}s ≥ ${Math.round(unmatchedLayTimeoutMs() / 1000)}s`;
        return abandonUnmatchedLay(pos, {
          score,
          cancelIds,
          status: driftCancel ? "drift" : "timeout",
          note,
          message: driftCancel
            ? `Lay cancelado por drift de ${ticksUp} ticks`
            : `Lay cancelado por timeout de ${ageSec}s`,
          logLine: driftCancel
            ? `Lay desistiu · cotação ${formatHudOdd(entryLay)} → ${formatHudOdd(marketLay)} (+${ticksUp} ticks > ${LAY_DRIFT_MAX_TICKS}) · cancelando`
            : `Lay desistiu · unmatched ${ageSec}s · cancelando`,
          busyNote: driftCancel
            ? `CANCELANDO LAY · +${ticksUp} ticks`
            : `CANCELANDO LAY · ${ageSec}s`,
          doneNote: driftCancel
            ? `LAY DESISTIU · +${ticksUp} ticks (${formatHudOdd(entryLay)}→${formatHudOdd(marketLay)})`
            : `LAY DESISTIU · timeout ${ageSec}s`,
        });
      }

      // Ainda tem cotação dentro de 4 ticks — aguarda casar.
      const tickLabel =
        driftedUp && Number.isFinite(ticksUp) && ticksUp > 0
          ? ` · book ${formatHudOdd(marketLay)} (+${ticksUp}tk)`
          : marketLay + 1e-9 < entryLay
            ? ` · book ${formatHudOdd(marketLay)} (melhor)`
            : ` · book ${formatHudOdd(marketLay)}`;
      setStatusNote(`AGUARDANDO LAY CASAR${tickLabel}`);
      return false;
    } finally {
      _layTimeoutBusy = false;
    }
  }

  /** Marca Lay como casado, reporta e dispara Back (green) se aplicável. */
  /**
   * Após Lay casar, a BetBra quase sempre não mostra a entrada sem reload.
   * Na BetEspecial o reload interrompe o Back no mesmo ciclo — pulamos.
   */
  let _siteRefreshTimer = 0;
  let _siteRefreshAt = 0;
  function scheduleSiteRefreshAfterLay(reason = "lay-matched") {
    const host = String(location?.hostname || "");
    if (/betespecial/i.test(host)) {
      STATE._siteRefreshPending = false;
      return false;
    }
    if (STATE._skipNextSiteRefresh) {
      STATE._skipNextSiteRefresh = false;
      return false;
    }
    const now = Date.now();
    if (now - _siteRefreshAt < 50_000) return false;
    if (_siteRefreshTimer) return true;

    _siteRefreshAt = now;
    STATE._siteRefreshPending = true;
    const pos = STATE.openPosition;
    persistOpenPosition();
    try {
      void chrome.storage.local.set({
        siteRefreshAfterLay: {
          at: now,
          eventId: String(pos?.eventId || STATE.lastEventId || ""),
          offerId: String(pos?.offerId || ""),
          reason: String(reason || "lay-matched"),
        },
      });
    } catch {
      /* ignore */
    }

    log(`Atualizando site após Lay casado · ${reason}`);
    setStatusNote("LAY CASADO · atualizando site…");
    _siteRefreshTimer = window.setTimeout(() => {
      _siteRefreshTimer = 0;
      try {
        location.reload();
      } catch (e) {
        STATE._siteRefreshPending = false;
        log(`Falha ao atualizar site: ${e?.message || e}`);
      }
    }, 900);
    return true;
  }

  async function consumeSiteRefreshFlag() {
    try {
      const data = await chrome.storage.local.get({ siteRefreshAfterLay: null });
      const flag = data.siteRefreshAfterLay;
      if (!flag || !(Number(flag.at) > 0)) return false;
      // Flag recente = acabamos de recarregar por Lay casado
      if (Date.now() - Number(flag.at) < 90_000) {
        STATE._skipNextSiteRefresh = true;
        STATE._siteRefreshPending = false;
        log("Site atualizado após Lay casado · retomando saída Back");
        setStatusNote(
          STATE.openPosition?.backTarget
            ? `LAY CASADO · AGUARDANDO BACK ≥ ${STATE.openPosition.backTarget}`
            : "LAY CASADO · AGUARDANDO BACK",
        );
      }
      void chrome.storage.local.set({ siteRefreshAfterLay: null });
      return true;
    } catch {
      return false;
    }
  }

  async function promoteLayMatched(pos, trackedLike = {}) {
    if (!pos) return false;
    const score =
      trackedLike.score || pos.score || STATE.targetScore || "3-3";
    const offerId = String(trackedLike.offerId || pos.offerId || "");
    pos.layMatched = true;
    if (offerId && !pos.offerId) pos.offerId = offerId;
    persistOpenPosition();
    upsertActiveTrade({
      phase: pos.backProposed ? "awaiting_back" : "matched",
      score,
      layOdds: pos.layOdds,
      layStake: pos.layStake,
      liability: pos.liability,
      backTarget: pos.backTarget,
      offerId: pos.offerId || offerId,
      eventId: pos.eventId || trackedLike.eventId || "",
      eventName: pos.eventName || trackedLike.eventName || "",
      layMatched: true,
      backProposed: !!pos.backProposed,
    });

    const tracked = {
      side: "lay",
      score,
      odds: Number(trackedLike.odds || pos.layOdds) || pos.layOdds,
      stake: Number(trackedLike.stake || pos.layStake) || pos.layStake,
      amount: String(pos.liability || ""),
      eventId: trackedLike.eventId || pos.eventId || "",
      eventName: trackedLike.eventName || pos.eventName || "",
      offerId,
      layMatched: true,
    };

    pushSessionHistory({
      type: "matched",
      side: "lay",
      score,
      odds: tracked.odds,
      stake: tracked.stake,
      amount: tracked.amount,
      event: tracked.eventName || `Event ${tracked.eventId || "—"}`,
      eventId: tracked.eventId,
      offerId,
      status: "casado",
      note: "Lay casado (confirmado fora de /offers abertas)",
    });
    reportOperation("lay-matched", {
      eventId: tracked.eventId,
      score,
      layOdds: Number(tracked.odds),
      odds: Number(tracked.odds),
      stake: Number(tracked.stake),
      liability:
        Number(pos.liability) ||
        Number(tracked.stake) * (Number(tracked.odds) - 1),
    });

    if (STATE.flowMode !== "lay") {
      syncOpenPositionFromLay(tracked);
      if (STATE.openPosition) {
        STATE.openPosition.layMatched = true;
        persistOpenPosition();
      }
      // Atualiza a página para a bolsa mostrar a entrada casada;
      // o Back segue no reload (restoreOpenPosition → tryAutoBack).
      const refreshing = scheduleSiteRefreshAfterLay("promote");
      if (
        !refreshing &&
        !hasTrackedBack(score) &&
        !STATE.openPosition?.backProposed
      ) {
        void tryAutoBack();
      }
    }
    setStatusNote(
      STATE._siteRefreshPending
        ? "LAY CASADO · atualizando site…"
        : "LAY CASADO · AGUARDANDO BACK",
    );
    flashHud();
    return true;
  }

  async function watchAndReoffer() {
    if (_watchBusy) return;
    if (STATE.reofferIfCancelled === false) return;
    // Só após o gatilho ENVIAR da entrada
    if (!STATE.entryTriggered) return;
    const list = (STATE.trackedOffers || []).filter((t) => !t.abandon);
    if (!list.length) return;

    _watchBusy = true;
    try {
      const pack = await remoteApiOffers();
      if (!pack?.ok) {
        if (Date.now() - _offersFailAt > 8000) {
          _offersFailAt = Date.now();
          log(`Watch /offers falhou: ${pack?.error || "sem resposta"}`);
        }
        return;
      }
      const offers = pack.offers || [];
      const keep = [];

      for (const tracked of list) {
        let hit = findOfferMatch(offers, tracked);
        if (!hit && tracked.offerId) {
          hit = await lookupOfferById(tracked.offerId);
        }
        const status = hit ? classifyLocal(hit) : "";
        if (!hit) {
          if (!tracked.missingSince) tracked.missingSince = Date.now();
          const ageMs = Date.now() - (tracked.placedAt || 0);
          const goneMs = Date.now() - tracked.missingSince;
          const graceMs = tracked.side === "back" ? 6000 : 5000;
          if (ageMs < graceMs || goneMs < graceMs) {
            keep.push(tracked);
            continue;
          }
          if (tracked.side === "lay" && tracked.offerId && !tracked.abandon) {
            log(
              `Ordem Lay ausente em /offers · sem confirmação de match · Back bloqueado · id ${tracked.offerId}`,
            );
            keep.push(tracked);
            if (STATE.openPosition && !STATE.openPosition.layMatched) {
              setStatusNote("LAY NÃO CONFIRMADO · BACK BLOQUEADO");
            }
            continue;
          }
        }
        tracked.lastStatus = status || "unknown";

        if (status === "open") {
          tracked.missingSince = 0;
          if (hit?.id && String(hit.id) !== String(tracked.offerId || "")) {
            tracked.offerId = String(hit.id);
          }
          keep.push(tracked);
          continue;
        }

        if (status === "matched") {
          log(`Ordem ${tracked.side} casada · odd ${tracked.odds} · id ${tracked.offerId || "?"}`);
          let settleProfit = null;
          if (tracked.side === "back") {
            settleProfit = estimatePositionProfit(
              STATE.openPosition,
              tracked.odds,
            );
          }
          const forcedExit =
            tracked.side === "back" &&
            (STATE.openPosition?.adverseStopReason === "adverse-goal" ||
              /saída forçada/i.test(String(tracked.note || "")));
          pushSessionHistory({
            type: tracked.side === "back" ? "settle" : "matched",
            side: tracked.side,
            score: tracked.score,
            odds: tracked.odds,
            stake: tracked.stake,
            amount: tracked.amount,
            event: tracked.eventName || `Event ${tracked.eventId || "—"}`,
            eventId: tracked.eventId,
            offerId: tracked.offerId,
            status:
              tracked.side === "back"
                ? forcedExit
                  ? "forced-exit"
                  : "green"
                : "casado",
            profit: settleProfit,
            note:
              forcedExit && settleProfit != null
                ? `SAÍDA FORÇADA · P&L R$ ${money(settleProfit)}`
                : forcedExit
                  ? "SAÍDA FORÇADA"
                  : settleProfit != null
                    ? `GREEN · lucro ~R$ ${money(settleProfit)}`
                    : tracked.side === "back"
                      ? "GREEN · TRADE OK"
                      : "",
          });
          if (tracked.side === "lay") {
            reportOperation("lay-matched", {
              eventId: tracked.eventId,
              score: tracked.score,
              layOdds: Number(tracked.odds),
              odds: Number(tracked.odds),
              stake: Number(tracked.stake),
              liability:
                Number(STATE.openPosition?.liability) ||
                Number(tracked.stake) * (Number(tracked.odds) - 1),
            });
          }
          if (tracked.side === "lay" && STATE.flowMode !== "lay") {
            syncOpenPositionFromLay({ ...tracked, layMatched: true });
            if (STATE.openPosition) {
              STATE.openPosition.layMatched = true;
              persistOpenPosition();
            }
            const sc = tracked.score || STATE.targetScore || "3-3";
            const refreshing = scheduleSiteRefreshAfterLay("watch-matched");
            if (
              !refreshing &&
              !hasTrackedBack(sc) &&
              !STATE.openPosition?.backProposed
            ) {
              void tryAutoBack();
            }
          }
          if (tracked.side === "back") {
            playSoundAlert("exit");
            // Não fecha GREEN se ainda houver Lay unmatched no book (falso casamento).
            const posNow = STATE.openPosition;
            const wantEvent = String(
              posNow?.eventId || tracked.eventId || "",
            );
            const entryLay = Number(posNow?.layOdds || 0);
            const openLayTwin = (offers || []).find((o) => {
              if (String(o.side || "").toLowerCase() !== "lay") return false;
              if (classifyLocal(o) !== "open") return false;
              if (
                wantEvent &&
                o.eventId &&
                String(o.eventId) !== wantEvent
              ) {
                return false;
              }
              if (
                entryLay > 1.01 &&
                o.odds != null &&
                Math.abs(Number(o.odds) - entryLay) > 0.5
              ) {
                return false;
              }
              return true;
            });
            if (openLayTwin) {
              log(
                `Back casou mas Lay ainda unmatched no book · NÃO encerra GREEN · mantém operação`,
              );
              setStatusNote("ALERTA · Back casou com Lay aberto");
              if (posNow) {
                posNow.layMatched = false;
                persistOpenPosition();
              }
              tracked.lastStatus = "matched";
              keep.push(tracked);
              continue;
            }
            const closeStatus = forcedExit ? "forced-exit" : "green";
            log(
              forcedExit
                ? `SAÍDA FORÇADA confirmada · Back casado @ ${tracked.odds} · P&L R$ ${money(settleProfit || 0)}`
                : settleProfit != null
                  ? `GREEN confirmado · Back casado @ ${tracked.odds} · stake ${tracked.stake} · lucro R$ ${money(settleProfit)}`
                  : `GREEN confirmado · Back casado @ ${tracked.odds} · stake ${tracked.stake}`,
            );
            setStatusNote(
              forcedExit
                ? `SAÍDA FORÇADA · R$ ${money(settleProfit || 0)}`
                : settleProfit != null
                  ? `GREEN · +R$ ${money(settleProfit)}`
                  : "GREEN · TRADE OK",
            );
            reportOperation(closeStatus, {
              eventId: tracked.eventId || STATE.openPosition?.eventId,
              score: tracked.score || STATE.openPosition?.score,
              layOdds: Number(STATE.openPosition?.layOdds),
              odds: Number(tracked.odds),
              stake: Number(STATE.openPosition?.layStake),
              liability: Number(STATE.openPosition?.liability),
              profit: settleProfit,
              message: forcedExit ? "saída forçada por gol adverso" : undefined,
            });
            clearOpenPosition(
              forcedExit ? "saída forçada · gol adverso" : "green",
            );
            flashHud();
          }
          continue; // remove do watch
        }

        if (status === "unknown" && hit) {
          // Oferta ainda listada com status estranho — espera, não duplica
          tracked.missingSince = 0;
          keep.push(tracked);
          continue;
        }

        // cancelled ou sumiu da lista
        if (!tracked.missingSince) tracked.missingSince = Date.now();
        const ageMs = Date.now() - (tracked.placedAt || 0);
        const goneMs = Date.now() - tracked.missingSince;
        // grace maior: API /offers atrasa e gerava várias propostas (“identical bet”)
        const graceMs = tracked.side === "back" ? 6000 : 5000;
        if (ageMs < graceMs || goneMs < graceMs) {
          keep.push(tracked);
          continue;
        }

        // Uma ordem Lay ausente pode estar cancelada, expirada ou em suspend.
        // Nunca promovê-la a match por inferência; só o status matched com
        // valores correspondidos permite propor Back.
        if (tracked.side === "lay" && tracked.offerId && !tracked.abandon) {
          log(
            `Ordem Lay ausente em /offers · sem confirmação de match · Back bloqueado · id ${tracked.offerId}`,
          );
          tracked.missingSince = tracked.missingSince || Date.now();
          keep.push(tracked);
          if (STATE.openPosition && !STATE.openPosition.layMatched) {
            setStatusNote("LAY NÃO CONFIRMADO · BACK BLOQUEADO");
          }
          continue;
        }

        if (
          isIdenticalBetCooling(
            tracked.side,
            tracked.score,
            tracked.odds,
            tracked.side === "back" ? tracked.stake : tracked.amount || tracked.stake,
            tracked.eventId,
          )
        ) {
          log(`Recolocar ${tracked.side} pausado · cooldown anti-duplicata da bolsa`);
          keep.push(tracked);
          continue;
        }
        log(
          `Ordem ${tracked.side} sumiu/cancelada · odd ${tracked.odds} · id ${tracked.offerId || "?"} · recolocando…`,
        );
        const redo = await reofferTracked(tracked);
        if (redo?.ok || tracked.reoffers < (Number(STATE.maxReoffers) || 15)) {
          keep.push(tracked);
        } else if (
          tracked.side === "lay" &&
          STATE.openPosition &&
          (tracked.score || "") === (STATE.openPosition.score || "") &&
          !STATE.openPosition.layMatched
        ) {
          clearOpenPosition("Lay cancelada e sem recolocação");
          setStatusNote("LAY CANCELADA");
        }
      }

      STATE.trackedOffers = keep;
      persistTrackedOffers();
    } finally {
      _watchBusy = false;
    }
  }

  function parseScoreParts(raw) {
    if (!raw) return null;
    if (typeof raw === "object" && raw.home != null && raw.away != null) {
      const home = Number(raw.home);
      const away = Number(raw.away);
      if (!Number.isFinite(home) || !Number.isFinite(away)) return null;
      return { home, away, label: `${home}-${away}` };
    }
    const m = String(raw)
      .trim()
      .replace(/\s+/g, "")
      .match(/^(\d+)[-–:xX](\d+)$/);
    if (!m) return null;
    return { home: Number(m[1]), away: Number(m[2]), label: `${m[1]}-${m[2]}` };
  }

  /** Lay 3-3: se algum time marca 4+, o 3-3 fica impossível (ainda em jogo). */
  function isCorrectScore33Impossible(score) {
    const s = parseScoreParts(score);
    if (!s) return false;
    return s.home > 3 || s.away > 3;
  }

  function isExactScore33(score) {
    const s = parseScoreParts(score);
    return !!s && s.home === 3 && s.away === 3;
  }

  /** No FT, qualquer placar ≠ 3-3 = Lay venceu (mesmo 2-2 / 1-1). */
  function isLay33WonAtFullTime(score) {
    const s = parseScoreParts(score);
    if (!s) return false;
    return !(s.home === 3 && s.away === 3);
  }

  function setLiveScore(raw, { paint = true } = {}) {
    const s = parseScoreParts(raw);
    if (!s) return null;
    const prev = STATE.liveScore?.label;
    STATE.liveScore = s;
    STATE.liveScoreAt = Date.now();
    if (paint && prev !== s.label) paintEventScore();
    return s;
  }

  /** Placar só sobe (gols). Queda ou salto absurdo = lixo (mercado CS / outro jogo). */
  function isScoreProgressionOk(prev, next) {
    if (!next) return false;
    if (next.home > 12 || next.away > 12) return false;
    if (next.home + next.away > 18) return false;
    if (!prev) return true;
    if (next.home < prev.home || next.away < prev.away) return false;
    const jump = next.home - prev.home + (next.away - prev.away);
    // Mais de 2 gols num tick sem histórico intermediário → suspeito.
    if (jump > 2) return false;
    return true;
  }

  /**
   * Candidatos de placar LIVE — NÃO usar o 1º "5-0" do body:
   * na página Placar Exato os runners (Against 5-0, 4-0…) poluem o scrape.
   */
  function scrapeScoreCandidates() {
    const pos = STATE.openPosition;
    if (!pos || String(pos.score || "") !== "3-3") return [];

    const out = [];
    const push = (home, away, weight, via) => {
      if (!Number.isFinite(home) || !Number.isFinite(away)) return;
      if (home < 0 || away < 0 || home > 12 || away > 12) return;
      if (home + away > 18) return;
      out.push({
        home,
        away,
        label: `${home}-${away}`,
        weight,
        via,
      });
    };

    const liveHint =
      /\b(?:\d{1,3}\s*'|1[ºo°]|2[ºo°]|HT|INT(?:ERVALO)?|INTERVAL|AO\s*VIVO|LIVE)\b/i;
    const marketJunk =
      /\b(?:against|lay|back|apostar|responsab|stake|odd|liquidity|volume|matched)\b/i;

    const roots = [];
    const card = getOpenLiveMatchCard();
    if (card) roots.push({ el: card, w: 40 });
    for (const sel of [
      "[class*='scoreboard' i]",
      "[class*='Scoreboard' i]",
      "[class*='live-score' i]",
      "[class*='match-header' i]",
      "[class*='event-header' i]",
      "header",
    ]) {
      document.querySelectorAll(sel).forEach((el) => {
        if (!isOurUi(el)) roots.push({ el, w: 35 });
      });
    }

    const eventName = String(pos.eventName || STATE.lastEventName || "");
    const nameBits = eventName
      .split(/\s+vs\.?\s+|\s+x\s+/i)
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);

    for (const { el, w } of roots) {
      if (!el) continue;
      const text = textOf(el).slice(0, 1200);
      if (!text) continue;
      // Mercado CS (Against 5-0, 4-0…) sem contexto live — ignora.
      if (marketJunk.test(text) && !liveHint.test(text)) continue;
      const hits = text.match(/\b\d{1,2}\s*[-–:]\s*\d{1,2}\b/g) || [];
      // Lista de runners do Placar Exato (dezenas de placares).
      if (hits.length >= 6 && !liveHint.test(text)) continue;
      let m;
      const re = /\b(\d{1,2})\s*[-–:]\s*(\d{1,2})\b/g;
      while ((m = re.exec(text))) {
        let weight = w;
        if (liveHint.test(text)) weight += 25;
        if (
          nameBits.length &&
          nameBits.every((b) =>
            text.toLowerCase().includes(b.toLowerCase().slice(0, 6)),
          )
        ) {
          weight += 20;
        }
        if (hits.length >= 6) weight -= 40;
        push(Number(m[1]), Number(m[2]), weight, "dom");
      }
    }

    // Fallback estreito: só trechos com minuto ao lado do placar.
    if (!out.length) {
      const blob = textOf(document.body).slice(0, 4000);
      const nearMin =
        /\b(\d{1,2})\s*[-–:]\s*(\d{1,2})\b[^\n]{0,40}(?:\d{1,3}\s*'|1[ºo°]|2[ºo°]|HT|INTERVALO)|\b(?:\d{1,3}\s*'|1[ºo°]|2[ºo°]|HT|INTERVALO)[^\n]{0,40}\b(\d{1,2})\s*[-–:]\s*(\d{1,2})\b/gi;
      let nm;
      while ((nm = nearMin.exec(blob))) {
        if (nm[1] != null && nm[2] != null) push(Number(nm[1]), Number(nm[2]), 50, "dom-minute");
        else if (nm[3] != null && nm[4] != null) push(Number(nm[3]), Number(nm[4]), 50, "dom-minute");
      }
    }

    out.sort((a, b) => b.weight - a.weight);
    return out;
  }

  /** Lê placar no DOM do exchange (cabeçalho / card live) — sem liquidar. */
  function scrapeLiveScoreFromPage() {
    const pos = STATE.openPosition;
    if (!pos || String(pos.score || "") !== "3-3") return STATE.liveScore;

    const candidates = scrapeScoreCandidates().filter((c) => c.weight >= 30);
    if (!candidates.length) return STATE.liveScore;

    const prev = STATE.liveScore;
    const pick =
      candidates.find((c) => isScoreProgressionOk(prev, c)) ||
      (prev ? null : candidates[0]);
    if (!pick) return STATE.liveScore;
    return setLiveScore(pick, { paint: false });
  }

  /**
   * Aceita placar e, se for crítico p/ settle, exige confirmação.
   * source: scrape | tips3x3 | tips3x3-ft
   * @returns {{ score, settled }}
   */
  function applyTrustedScore(raw, source = "unknown") {
    const score = parseScoreParts(raw);
    if (!score) return { score: null, settled: false };

    const prev = STATE.liveScore;
    if (prev && !isScoreProgressionOk(prev, score)) {
      log(
        `Placar rejeitado · ${score.label} (antes ${prev.label || "—"}) · ${source}`,
      );
      return { score: prev, settled: false };
    }

    // Primeiro placar já com 4+ gols via scrape = quase sempre runner CS (ex. 5-0).
    if (
      !prev &&
      source === "scrape" &&
      (isCorrectScore33Impossible(score) || score.home + score.away >= 5)
    ) {
      log(`Placar scrape inicial suspeito · ${score.label} · ignora`);
      return { score: null, settled: false };
    }

    setLiveScore(score, { paint: true });

    const critical =
      isCorrectScore33Impossible(score) || isExactScore33(score);
    if (!critical) {
      STATE.scoreConfirm = null;
      return { score, settled: false };
    }

    // tips3x3 vs book: se o DOM live ainda mostra placar possível, não liquida.
    if (source === "tips3x3" || source === "tips3x3-ft") {
      const page = scrapeScoreCandidates().find((c) => c.weight >= 40);
      if (
        page &&
        page.label !== score.label &&
        !isCorrectScore33Impossible(page) &&
        !isExactScore33(page) &&
        isScoreProgressionOk(prev, page)
      ) {
        log(
          `Settle bloqueado · ${source} ${score.label} ≠ live ${page.label}`,
        );
        setLiveScore(page, { paint: true });
        STATE.scoreConfirm = null;
        return { score: page, settled: false };
      }
    }

    // Scrape sozinho: 2 leituras iguais com ≥1,5s de intervalo.
    if (source === "scrape") {
      const now = Date.now();
      const c = STATE.scoreConfirm;
      if (!c || c.label !== score.label) {
        STATE.scoreConfirm = { label: score.label, n: 1, at: now, source };
        log(`Placar crítico ${score.label} · conf 1/2 (${source})`);
        return { score, settled: false };
      }
      if (now - c.at < 1500) return { score, settled: false };
      c.n += 1;
      c.at = now;
      if (c.n < 2) {
        log(`Placar crítico ${score.label} · conf ${c.n}/2 (${source})`);
        return { score, settled: false };
      }
    }

    STATE.scoreConfirm = null;
    const settled = settleLay33ByScore(score);
    return { score, settled };
  }

  function paintEventScore() {
    if (!ui) return;
    const score = STATE.liveScore;
    if (ui.scoreEl) {
      ui.scoreEl.textContent = score?.label ? score.label : "—";
    }
    if (!ui.outcomeEl) return;
    const note = STATE.lastOutcomeNote || "";
    const kind = STATE.lastOutcome || "";
    ui.outcomeEl.classList.remove("is-green", "is-red", "is-wait");
    if (kind === "green_lay" || kind === "green_trade") {
      ui.outcomeEl.classList.add("is-green");
      ui.outcomeEl.textContent = note || "GREEN";
    } else if (kind === "red_no_back" || kind === "red") {
      ui.outcomeEl.classList.add("is-red");
      ui.outcomeEl.textContent = note || "RED";
    } else if (STATE.openPosition) {
      ui.outcomeEl.classList.add("is-wait");
      const pos = STATE.openPosition;
      if (score?.label && String(pos.score || "") === "3-3") {
        if (isCorrectScore33Impossible(score)) {
          ui.outcomeEl.textContent = "3-3 impossível · só Lay";
        } else if (isExactScore33(score)) {
          ui.outcomeEl.textContent = "3-3 · risco sem Back";
        } else {
          ui.outcomeEl.textContent = pos.layMatched
            ? "Aguardando Back"
            : "Aguardando Lay casar";
        }
      } else {
        ui.outcomeEl.textContent = pos.layMatched
          ? "Aguardando Back"
          : "Aguardando Lay casar";
      }
    } else {
      ui.outcomeEl.textContent = note || "—";
    }
  }

  /**
   * Lay 3-3: liquida pelo placar.
   * - time com 4+ gols → GREEN só Lay (3-3 impossível)
   * - placar 3-3 sem Back → RED (não saiu)
   * @returns {boolean} true se encerrou a operação
   */
  function settleLay33ByScore(scoreRaw, opts = {}) {
    const pos = STATE.openPosition;
    if (!pos || String(pos.score || "") !== "3-3") return false;
    const score = parseScoreParts(scoreRaw) || parseScoreParts(STATE.liveScore);
    if (!score) return false;
    const atFullTime = opts.atFullTime === true;

    const hasLayExposure =
      pos.layMatched === true ||
      Number(pos.layStake) > 0 ||
      Number(pos.liability) > 0;

    // GREEN: 3-3 impossível (4+) OU fim de jogo com placar final ≠ 3-3
    const layWon =
      isCorrectScore33Impossible(score) ||
      (atFullTime && isLay33WonAtFullTime(score));
    if (layWon && hasLayExposure) {
      const layStake = Number(pos.layStake) || 0;
      const liab = Number(pos.liability) || 0;
      const profit =
        layStake > 0
          ? Math.round(layStake * 100) / 100
          : liab > 0 && Number(pos.layOdds) > 1.01
            ? Math.round((liab / (Number(pos.layOdds) - 1)) * 100) / 100
            : null;

      STATE.lastOutcome = "green_lay";
      STATE.lastOutcomeNote = atFullTime
        ? `GREEN só Lay · FT ${score.label}`
        : `GREEN só Lay · ${score.label}`;
      pushSessionHistory({
        type: "settle",
        side: "lay",
        score: "3-3",
        odds: pos.layOdds,
        stake: pos.layStake,
        amount: String(pos.liability || ""),
        event: pos.eventName || `Event ${pos.eventId || "—"}`,
        eventId: pos.eventId,
        offerId: pos.offerId,
        status: "green",
        profit,
        note: atFullTime
          ? `GREEN só Lay · FT ${score.label} · Back não casou`
          : `GREEN só Lay · placar ${score.label} · 3-3 impossível`,
      });
      setStatusNote(
        profit != null
          ? `GREEN SÓ LAY · ${score.label} · +R$ ${money(profit)}`
          : `GREEN SÓ LAY · ${score.label}`,
      );
      reportOperation("green", {
        eventId: pos.eventId,
        score: pos.score,
        layOdds: Number(pos.layOdds),
        stake: Number(pos.layStake),
        liability: Number(pos.liability),
        profit,
      });
      clearOpenPosition(
        atFullTime
          ? `FT ${score.label} · Lay green (sem Back)`
          : `3-3 impossível (${score.label})`,
      );
      paintEventScore();
      flashHud();
      return true;
    }

    // RED: saiu 3-3 — com ou sem Back unmatched (Back não casou = RED no Lay)
    if (isExactScore33(score)) {
      const loss = Number(pos.liability) || 0;
      const profit = loss > 0 ? Math.round(-loss * 100) / 100 : null;
      STATE.lastOutcome = "red_no_back";
      STATE.lastOutcomeNote = `RED sem Back · ${score.label}`;
      pushSessionHistory({
        type: "settle",
        side: "lay",
        score: "3-3",
        odds: pos.layOdds,
        stake: pos.layStake,
        amount: String(pos.liability || ""),
        event: pos.eventName || `Event ${pos.eventId || "—"}`,
        eventId: pos.eventId,
        offerId: pos.offerId,
        status: "red",
        profit,
        note: atFullTime
          ? `RED · FT 3-3 · saída Back não casou`
          : `RED · placar 3-3 sem saída Back`,
      });
      setStatusNote(
        profit != null
          ? `RED SEM BACK · 3-3 · R$ ${money(profit)}`
          : "RED SEM BACK · 3-3",
      );
      clearOpenPosition(atFullTime ? "FT 3-3 sem back" : "3-3 sem back");
      paintEventScore();
      flashHud();
      return true;
    }

    return false;
  }

  /** Cancela Back unmatched e marca abandon — para de recolocar após FT. */
  async function cancelUnmatchedExitOffers(pos) {
    if (!pos) return { ok: true, cancelled: 0 };
    const score = pos.score || STATE.targetScore || "3-3";
    const eventId = String(pos.eventId || STATE.lastEventId || "");
    const related = (STATE.trackedOffers || []).filter((t) => {
      if ((t.score || "") !== score) return false;
      if (eventId && t.eventId && String(t.eventId) !== eventId) return false;
      if (t.abandon) return false;
      if (t.lastStatus === "matched") return false;
      return t.side === "back" || (t.side === "lay" && pos.layMatched !== true);
    });
    const cancelIds = [
      ...new Set(related.map((t) => t.offerId).filter(Boolean)),
    ];
    if (cancelIds.length) {
      log(`FT · cancelando ofertas unmatched ${cancelIds.join(",")}`);
      await remoteApiCancel(cancelIds).catch(() => null);
    } else {
      try {
        const pack = await remoteApiOffers();
        if (pack?.ok) {
          const ids = (pack.offers || [])
            .filter((o) => {
              if (classifyLocal(o) !== "open") return false;
              const side = String(o.side || "").toLowerCase();
              if (side !== "back" && side !== "lay") return false;
              if (eventId && o.eventId && String(o.eventId) !== eventId) {
                return false;
              }
              // Lay já casado: não cancela matched; só open back/lay
              if (side === "lay" && pos.layMatched === true) return false;
              return true;
            })
            .map((o) => o.id || o.offerId)
            .filter(Boolean);
          if (ids.length) {
            log(`FT · cancelando book ${ids.join(",")}`);
            await remoteApiCancel(ids).catch(() => null);
          }
        }
      } catch {
        /* ignore */
      }
    }

    STATE.trackedOffers = (STATE.trackedOffers || []).map((t) => {
      if ((t.score || "") !== score) return t;
      if (eventId && t.eventId && String(t.eventId) !== eventId) return t;
      if (t.side === "back" || (t.side === "lay" && t.lastStatus !== "matched")) {
        return { ...t, abandon: true, lastStatus: "cancelled" };
      }
      if (t.side === "lay" && t.lastStatus === "matched") {
        return { ...t, abandon: true };
      }
      return t;
    });
    persistTrackedOffers();
    disarmEntryTrigger();
    STATE.entryInflight = false;
    return { ok: true, cancelled: cancelIds.length };
  }

  async function watchScoreAndSettle33() {
    const pos = STATE.openPosition;
    // Sem Lay 3-3 aberto: não raspa placar do DOM (inventava 6-13 etc.).
    if (!pos || String(pos.score || "") !== "3-3") {
      paintEventScore();
      return;
    }
    const candidates = scrapeScoreCandidates().filter((c) => c.weight >= 30);
    const prev = STATE.liveScore;
    const pick =
      candidates.find((c) => isScoreProgressionOk(prev, c)) || null;
    if (pick) {
      applyTrustedScore(pick, "scrape");
    } else {
      paintEventScore();
    }
  }

  function tradeMath() {
    return window.__BA_TRADE_MATH__ || self.__BA_TRADE_MATH__ || null;
  }

  function calcBackTarget(layOdd, pct) {
    const m = tradeMath();
    if (!m) return "";
    const b = m.targetBackFromLay(layOdd, pct);
    return b != null ? String(b) : "";
  }

  /**
   * Preenche Alvo Lay + Back a partir do sinal tips3x3, mesmo com automação OFF
   * (modo manual). Não envia ordem — só arma o visor/config.
   */
  function applyTips3x3Targets(opts = {}) {
    const layOdds = Number(opts.layOdds);
    if (!(layOdds > 1.01)) return null;
    const score = opts.score || STATE.targetScore || "3-3";
    const pct = 1;
    const back = calcBackTarget(layOdds, pct);

    STATE.targetScore = score;
    STATE.preferredMarket = marketKeyFromScore(score);
    STATE.layTargetOdds = String(layOdds);
    STATE.backTargetOdds = back || "";
    STATE.lastApiOdd = String(layOdds);
    if (opts.eventId) STATE.lastEventId = String(opts.eventId);
    if (opts.eventName) STATE.lastEventName = String(opts.eventName);

    if (!STATE.openPosition) {
      refreshTradeTargets();
      syncStakeFromBalance(score);
    } else if (ui?.layTarget) {
      ui.layTarget.value = STATE.layTargetOdds;
      if (ui.backTarget) ui.backTarget.value = back || "—";
    }

    paintMarketToggles();
    paintHud();
    updateBackButton();
    return { layOdds, back: back ? Number(back) : null, score, pct };
  }

  function maxLayForMeta(pct) {
    const m = tradeMath();
    if (!m || typeof m.maxLayForProfitPct !== "function") return null;
    return m.maxLayForProfitPct(pct);
  }

  /** Lay é viável p/ greening com a meta %? */
  function isLayViableForMeta(layOdd, pct, score) {
    const back = Number(calcBackTarget(layOdd, pct));
    if (!(Number.isFinite(back) && back > 1.01)) return false;
    const L = Number(layOdd);
    if (!(L > 1.01)) return false;
    // Over 2.5/3.5: gap lay→back é minúsculo (ex. 1.55→1.56); limiar 0.011 bloqueava tudo.
    if (isOverSelection(score || STATE.targetScore)) {
      return back > L;
    }
    return back > L + 0.011;
  }

  function persistOpenPosition() {
    try {
      const pos = STATE.openPosition || null;
      // Hold nunca escreve openPosition no storage — só o slot green.
      if (pos && !isGreenPosition(pos)) {
        return;
      }
      void (async () => {
        try {
          if (!pos) {
            const cur = await chrome.storage.local.get({ openPosition: null });
            const stored = cur.openPosition;
            // Não apagar green de outra aba
            if (stored && isGreenPosition(stored)) {
              const pageEid = pageEventIdFromUrl();
              const storedEid = String(stored.eventId || "");
              if (storedEid && pageEid && storedEid !== pageEid) return;
            }
          }
          const payload = {
            openPosition: pos,
            tradePhase: STATE.tradePhase || "idle",
            lockedEntryAt: Date.now(),
            entryTriggered: !!STATE.entryTriggered,
          };
          if (pos?.eventId) {
            payload.tradeLock = {
              eventId: String(pos.eventId),
              score: pos.score || STATE.targetScore || "3-3",
              operationId: String(pos.operationId || ""),
              phase: "active",
              at: Date.now(),
            };
          }
          await chrome.storage.local.set(payload);
        } catch {
          /* ignore */
        }
      })();
    } catch {
      /* ignore */
    }
  }

  function setEntryTradeLock(eventId, score, phase = "inflight", operationId = "") {
    if (phase === "inflight") STATE.entryInflight = true;
    else STATE.entryInflight = false;
    void (async () => {
      try {
        const cur = await chrome.storage.local.get({ openPosition: null });
        const greenEid = String(cur.openPosition?.eventId || "");
        // Hold / outro evento: não sobrescreve lock do green
        if (greenEid && eventId && greenEid !== String(eventId)) return;
        await chrome.storage.local.set({
          tradeLock: {
            eventId: String(eventId || ""),
            score: score || STATE.targetScore || "3-3",
            operationId:
              String(operationId || STATE.openPosition?.operationId || "").trim(),
            phase,
            at: Date.now(),
          },
        });
      } catch {
        /* ignore */
      }
    })();
  }

  function clearEntryTradeLock(operationId = "") {
    STATE.entryInflight = false;
    void (async () => {
      try {
        const requestedId = String(operationId || "").trim();
        if (!requestedId) return;
        if (STATE.openPosition) return;
        const cur = await chrome.storage.local.get({
          openPosition: null,
          tradeLock: null,
        });
        if (cur.openPosition) return; // green noutro contexto
        if (String(cur.tradeLock?.operationId || "") !== requestedId) return;
        await chrome.storage.local.set({ tradeLock: null });
      } catch {
        /* ignore */
      }
    })();
  }

  async function restoreOpenPosition() {
    try {
      const data = await chrome.storage.local.get({
        openPosition: null,
        tradePhase: "idle",
        lockedEntryAt: 0,
        entryTriggered: false,
      });
      const age = Date.now() - Number(data.lockedEntryAt || 0);
      if (!data.openPosition || age > 6 * 3600 * 1000) {
        // Ledger / histórico — não abandona operação no reload
        await resumeActiveTrade();
        if (!STATE.openPosition) recoverPendingExitFromHistory();
        if (!STATE.openPosition) await recoverUnmatchedLayFromOffers();
        return;
      }
      if (STATE.openPosition) return;
      // Só restaura green nesta aba se o eventId bater com a URL (evita hold herdar 3x3).
      const pageEid = pageEventIdFromUrl();
      const posEid = String(data.openPosition.eventId || "");
      if (posEid && pageEid && posEid !== pageEid) {
        return;
      }
      if (!isGreenPosition(data.openPosition)) {
        return;
      }
      STATE.openPosition = data.openPosition;
      STATE.tradePhase =
        data.tradePhase === "await_back" || !data.openPosition?.backProposed
          ? "await_back"
          : STATE.tradePhase;
      // Posição aberta = entrada já armada (reload não pode travar o Back)
      STATE.entryTriggered = true;
      if (STATE.openPosition?.layOdds) {
        STATE.lastApiOdd = String(STATE.openPosition.layOdds);
        if (STATE.openPosition.backTarget) {
          STATE.backTargetOdds = String(STATE.openPosition.backTarget);
        }
      }
      if (!STATE.openPosition.backProposed && STATE.flowMode !== "lay") {
        setStatusNote(
          STATE.openPosition.backTarget
            ? `AGUARDANDO BACK · — / ${STATE.openPosition.backTarget}`
            : "AGUARDANDO BACK",
        );
      }
      paintReofferGate();
      // trackedOffers é limpo no reload — valida se a Lay ainda existe no book
      void validateOpenPosition();
    } catch {
      /* ignore */
    }
  }

  /**
   * Se a posição sumiu (reload/HT) mas o histórico tem Lay CASADO sem Back,
   * reabre a saída. Nunca recupera Lay só “proposto” (ainda não correspondido).
   */
  let _recoverExitAt = 0;
  /** Recupera Lay CASADO (ou tentado com ledger ativo) sem Back. */
  function recoverPendingExitFromHistory() {
    if (STATE.openPosition) return null;
    if (STATE.flowMode === "lay") return null;
    // Evita spam: no máx. 1 tentativa / 20s
    if (Date.now() - _recoverExitAt < 20_000) return null;
    const preferScore = STATE.targetScore || STATE.activeTrade?.score || "";
    const rows = STATE.sessionHistory || [];
    if (!rows.length) return null;

    const ledger = STATE.activeTrade;
    const ledgerWantsUnmatched =
      ledger &&
      (ledger.phase === "unmatched" || ledger.phase === "attempted") &&
      Number(ledger.layOdds) > 1.01;

    // Qualquer Lay casado recente sem Back — ou proposto se ledger ainda ativo.
    const lay = rows.find((r) => {
      if (String(r.side || "").toLowerCase() !== "lay") return false;
      if (!(Number(r.odds) > 1.01)) return false;
      const st = String(r.status || "");
      const typ = String(r.type || "");
      const matched = /casado/i.test(st) || typ === "matched";
      const attempted =
        ledgerWantsUnmatched &&
        (/proposto|recolocado/i.test(st) || typ === "place" || typ === "reoffer");
      if (!matched && !attempted) return false;
      if (preferScore && (r.score || "") === preferScore) return true;
      return true;
    });
    if (!lay || !(Number(lay.odds) > 1.01)) return null;

    // Jogo inteiro + intervalo: até 4h
    if (Date.now() - Number(lay.at || 0) > 4 * 3600 * 1000) return null;

    const score = lay.score || preferScore || "3-3";
    const layAt = Number(lay.at || 0);
    const closedAfter = rows.some((r) => {
      if (Number(r.at || 0) + 500 < layAt) return false;
      if (lay.eventId && r.eventId && String(r.eventId) !== String(lay.eventId)) {
        return false;
      }
      const blob = `${r.side || ""} ${r.status || ""} ${r.type || ""} ${r.note || ""}`;
      // Back feito / green — não reabre. Ignora "cancelado drift" de OUTRA tentativa.
      if (String(r.side || "").toLowerCase() === "back") return true;
      if (/green|settle/i.test(blob)) return true;
      if (typMatchesClosedOp(r)) return true;
      return false;
    });
    if (closedAfter) return null;

    _recoverExitAt = Date.now();
    const layMatched =
      /casado/i.test(String(lay.status || "")) ||
      String(lay.type || "") === "matched" ||
      ledger?.phase === "matched" ||
      ledger?.phase === "awaiting_back";
    log(
      `Recuperando ${layMatched ? "saída" : "entrada"} · Lay ${lay.odds} ${layMatched ? "CASADO" : "tentado"} · ${score} · event ${lay.eventId || "—"}`,
    );
    if (score) STATE.targetScore = score;
    return syncOpenPositionFromLay({
      score,
      odds: lay.odds,
      stake: lay.stake,
      amount: lay.amount,
      eventId: lay.eventId || ledger?.eventId || STATE.lastEventId || "",
      eventName: lay.event || ledger?.eventName || "",
      offerId: lay.offerId || ledger?.offerId || "",
      layMatched,
    });
  }

  let _recoverUnmatchedAt = 0;
  /**
   * Se o HUD perdeu openPosition mas ainda há Lay unmatched no book
   * (ex.: falso GREEN / clear após suspend), reidrata a operação.
   */
  async function recoverUnmatchedLayFromOffers() {
    if (STATE.openPosition || STATE.entryInflight) return null;
    if (STATE.flowMode === "lay") return null;
    if (Date.now() - _recoverUnmatchedAt < 12_000) return null;

    const trackedOpen = (STATE.trackedOffers || []).find(
      (t) =>
        t.side === "lay" &&
        !t.abandon &&
        (t.lastStatus === "open" || !t.lastStatus),
    );
    if (trackedOpen && Number(trackedOpen.odds) > 1.01) {
      _recoverUnmatchedAt = Date.now();
      log(
        `Recuperando Lay unmatched tracked · x${trackedOpen.odds} · ${trackedOpen.score || "?"}`,
      );
      return syncOpenPositionFromLay({
        ...trackedOpen,
        layMatched: false,
      });
    }

    try {
      const pack = await remoteApiOffers();
      if (!pack?.ok) return null;
      const wantEvent = String(STATE.lastEventId || "");
      const wantScore = String(STATE.targetScore || "3-3");
      const hit = (pack.offers || []).find((o) => {
        if (String(o.side || "").toLowerCase() !== "lay") return false;
        if (classifyLocal(o) !== "open") return false;
        if (wantEvent && o.eventId && String(o.eventId) !== wantEvent) {
          return false;
        }
        return true;
      });
      if (!hit || !(Number(hit.odds) > 1.01)) return null;

      _recoverUnmatchedAt = Date.now();
      const stake = Number(hit.stake || hit.remaining || 0);
      const odds = Number(hit.odds);
      const liab =
        Number(hit.liability) ||
        (stake > 0 ? Math.round(stake * (odds - 1) * 100) / 100 : 0);
      log(
        `Recuperando Lay unmatched do book · x${odds} · event ${hit.eventId || wantEvent || "—"}`,
      );
      if (hit.eventId) STATE.lastEventId = String(hit.eventId);
      return syncOpenPositionFromLay({
        score: wantScore,
        odds,
        stake,
        amount: String(liab || ""),
        eventId: hit.eventId || wantEvent,
        eventName: hit.eventName || STATE.lastEventName || "",
        offerId: String(hit.id || hit.offerId || ""),
        marketId: hit.marketId || "",
        runnerId: hit.runnerId || "",
        layMatched: false,
      });
    } catch {
      return null;
    }
  }

  function typMatchesClosedOp(r) {
    const typ = String(r.type || "");
    const st = String(r.status || "");
    // settle/green explícitos; "cancelada" da operação completa (não drift de unmatched)
    if (typ === "settle") return true;
    if (/^green$/i.test(st)) return true;
    if (typ === "cancelled" && /layMatchedLeft|lay no book/i.test(String(r.note || ""))) {
      // usuário cancelou a saída mas Lay ficou — ainda deve recuperar
      return false;
    }
    return false;
  }

  /** Confirma se o Lay desta posição já casou (matched sai de /offers abertas). */
  async function ensureLayMatched(pos) {
    if (!pos) return false;
    if (pos.layMatched === true) return true;

    const offerId = String(pos.offerId || "");
    const tracked = (STATE.trackedOffers || []).find(
      (t) =>
        t.side === "lay" &&
        (t.score || "") === (pos.score || STATE.targetScore || "3-3") &&
        (!pos.eventId ||
          !t.eventId ||
          String(t.eventId) === String(pos.eventId)),
    );
    if (tracked?.abandon) return false;
    const id = offerId || String(tracked?.offerId || "");

    try {
      const pack = await remoteApiOffers();
      if (pack?.ok) {
        const offers = pack.offers || [];
        let hit = null;
        if (id) {
          hit = offers.find(
            (o) =>
              String(o.id || o.offerId || "") === id ||
              String(o.betId || o["bet-id"] || "") === id,
          );
        }
        if (!hit && tracked) hit = findOfferMatch(offers, tracked);
        if (!hit && id) hit = await lookupOfferById(id);

        if (hit) {
          const st = classifyLocal(hit);
          if (st === "open") {
            // Ainda no book — NÃO casou
            pos.layMatched = false;
            persistOpenPosition();
            return false;
          }
          if (st === "matched") {
            pos.layMatched = true;
            persistOpenPosition();
            return true;
          }
          // Ainda listada como cancelada / estranha → não é match
          if (st === "cancelled") return false;
          if (hit.remaining != null && hit.remaining > 0) return false;
        }

        // Uma ordem ausente não prova que foi correspondida. A Bolsa pode
        // remover ofertas canceladas/expiradas da lista antes de exibir o
        // status final. Sem confirmação explícita, o Back continua bloqueado.
        if (!hit && (id || tracked?.lastStatus === "matched")) {
          return false;
        }
        return false;
      }
    } catch {
      /* ignore */
    }
    return false;
  }

  function clearOpenPosition(reason) {
    const cleared = STATE.openPosition;
    const had = !!cleared;
    const reasonStr = String(reason || "");
    // Clears “fantasma”/suspeitos NÃO apagam o ledger — resumeActiveTrade reidrata.
    const softClear =
      /fantasma|sem evidência|não encontrado no book|saída abandonada|sem entrada ativa/i.test(
        reasonStr,
      );
    STATE.openPosition = null;
    STATE.tradePhase = "idle";
    STATE.entryTriggered = softClear ? STATE.entryTriggered : false;
    STATE.entryInflight = false;
    STATE.scoreConfirm = null;
    if (!softClear) {
      clearActiveTrade(reasonStr || "clear");
    }
    void (async () => {
      try {
        const cur = await chrome.storage.local.get({
          openPosition: null,
          tradeLock: null,
        });
        const stored = cur.openPosition;
        const clearedOperationId = String(cleared?.operationId || "");
        const lockOperationId = String(cur.tradeLock?.operationId || "");
        if (
          lockOperationId &&
          (!clearedOperationId || lockOperationId !== clearedOperationId)
        ) {
          return;
        }
        if (stored && cleared) {
          const storedOperationId = String(stored.operationId || "");
          const same = storedOperationId || clearedOperationId
            ? !!storedOperationId &&
              !!clearedOperationId &&
              storedOperationId === clearedOperationId
            : String(stored.eventId || "") === String(cleared.eventId || "") &&
              String(stored.score || "") === String(cleared.score || "");
          if (!same) {
            // Storage é de outro trade (ex.: green na outra aba) — não apagar
            return;
          }
        } else if (stored && !cleared && isGreenPosition(stored)) {
          const pageEid = pageEventIdFromUrl();
          const storedEid = String(stored.eventId || "");
          if (storedEid && pageEid && storedEid !== pageEid) return;
        }
        const payload = {
          openPosition: null,
          tradePhase: "idle",
          lockedEntryAt: Date.now(),
        };
        if (!softClear) {
          payload.entryTriggered = false;
          payload.tradeLock = null;
        }
        await chrome.storage.local.set(payload);
      } catch {
        /* ignore */
      }
    })();
    if (had && reason) log(`Operação encerrada · ${reason}`);
    if (had && !softClear) {
      void (async () => {
        try {
          await refreshBalance(false, { force: true });
          const bal = Number(STATE.balance);
          if (Number.isFinite(bal) && bal >= 1) {
            chrome.runtime.sendMessage({ type: "BA_CLEAR_NO_FUNDS" });
          }
        } catch {
          /* ignore */
        }
      })();
    }
    paintHud();
    updateBackButton();
  }

  /**
   * Remove posição fantasma: banner “em andamento” sem ordem Lay viva no book
   * e sem Lay casado confirmado recentemente.
   */
  async function validateOpenPosition() {
    const pos = STATE.openPosition;
    if (!pos) return false;

    const age = Date.now() - Number(pos.at || 0);
    // Dar tempo da oferta aparecer na API logo após o envio
    if (age >= 0 && age < 20_000) return true;

    // Posição velha demais (> 3h) — não mantém operação fantasma
    if (age > 3 * 3600 * 1000) {
      clearOpenPosition("posição expirada (>3h)");
      setStatusNote("PRONTO");
      return false;
    }

    const score = pos.score || STATE.targetScore || "3-3";
    const offerId = String(pos.offerId || "");
    const tracked = (STATE.trackedOffers || []).find(
      (t) =>
        t.side === "lay" &&
        (t.score || "") === score &&
        (!pos.eventId || !t.eventId || String(t.eventId) === String(pos.eventId)),
    );

    // Ainda tem watch ativo desta Lay → operação real
    if (tracked && tracked.lastStatus !== "cancelled") return true;

    try {
      const pack = await remoteApiOffers();
      if (!pack?.ok) return true; // sem API: não limpa no escuro

      const offers = pack.offers || [];
      let hit = null;
      if (offerId) {
        hit = offers.find(
          (o) =>
            String(o.id || o.offerId || "") === offerId ||
            String(o.betId || o["bet-id"] || "") === offerId,
        );
      }
      if (!hit) {
        hit = findOfferMatch(
          offers,
          {
            side: "lay",
            score,
            odds: pos.layOdds,
            stake: pos.layStake,
            eventId: pos.eventId,
            offerId,
          },
          { allowFingerprint: true },
        );
      }

      if (hit) {
        const st = classifyLocal(hit);
        if (st === "open" || st === "matched" || st === "unknown") {
          if (st === "matched" && !pos.layMatched) {
            pos.layMatched = true;
            persistOpenPosition();
          }
          return true;
        }
      }

      // Lay casado / aguardando Back: NUNCA abandona no intervalo (pode passar de 90min).
      if (isAwaitingBackExit(pos) && age < 4 * 3600 * 1000) {
        STATE.tradePhase = "await_back";
        if (!/AGUARDANDO BACK|BACK ENVIADO|BACK ABERTO/i.test(STATE.statusNote || "")) {
          setStatusNote(
            pos.backTarget
              ? `AGUARDANDO BACK · — / ${pos.backTarget}`
              : "AGUARDANDO BACK",
          );
        }
        return true;
      }

      const over = isOverSelection(score);
      // Over unmatched pode sumir de /offers sem ter casado — só promove
      // depois de GET /offers/{id} (ou /bets/{id}) confirmar correspondida.
      if (over && !pos.layMatched && age < 4 * 3600 * 1000) {
        if (offerId) {
          const found = await lookupOfferById(offerId);
          if (found && classifyLocal(found) === "matched") {
            pos.layMatched = true;
            persistOpenPosition();
            if (STATE.flowMode !== "lay" && !hasTrackedBack(score) && !pos.backProposed) {
              void tryAutoBack();
            }
            return true;
          }
        }
        setStatusNote("AGUARDANDO LAY CASAR");
        return true;
      }

      // CS: sumiu de /offers com offerId = casado — só se mercado estiver vivo.
      if (offerId && !tracked?.abandon && age < 4 * 3600 * 1000) {
        const mkt = await marketLooksTradable(score, {
          eventId: pos.eventId,
          marketId: pos.marketId,
          runnerId: pos.runnerId,
        });
        if (!mkt.live) {
          setStatusNote("AGUARDANDO LAY CASAR · mercado suspenso");
          return true;
        }
        pos.layMatched = true;
        persistOpenPosition();
        if (STATE.flowMode !== "lay" && !hasTrackedBack(score) && !pos.backProposed) {
          void tryAutoBack();
        }
        return true;
      }

      // Sem oferta, sem watch, sem match recente → fantasma (só CS / velho)
      // Nunca limpa se ainda aguarda Back com Lay marcado casado.
      if (isAwaitingBackExit(pos)) {
        STATE.tradePhase = "await_back";
        setStatusNote(
          pos.backTarget
            ? `AGUARDANDO BACK · — / ${pos.backTarget}`
            : "AGUARDANDO BACK",
        );
        return true;
      }
      // Ledger anti-abandono: se ainda há trade ativo, NÃO apaga — reidrata fase.
      const ledger = STATE.activeTrade;
      if (
        ledger &&
        ["attempted", "unmatched", "matched", "awaiting_back"].includes(ledger.phase)
      ) {
        const sameTrade =
          !ledger.eventId ||
          !pos.eventId ||
          String(ledger.eventId) === String(pos.eventId);
        if (sameTrade) {
          if (ledger.phase === "matched" || ledger.phase === "awaiting_back") {
            pos.layMatched = true;
            persistOpenPosition();
            setStatusNote(
              pos.backTarget
                ? `AGUARDANDO BACK · — / ${pos.backTarget}`
                : "AGUARDANDO BACK",
            );
            if (STATE.autoBack !== false && !pos.backProposed) void tryAutoBack();
            return true;
          }
          setStatusNote("AGUARDANDO LAY CASAR");
          return true;
        }
      }
      clearOpenPosition(
        pos.layMatched
          ? "sem evidência de Lay no book (saída abandonada)"
          : "Lay não encontrado no book (sem entrada ativa)",
      );
      // Soft clear mantém ledger; tenta retomar no próximo tick
      void resumeActiveTrade();
      setStatusNote("PRONTO");
      return false;
    } catch {
      return true;
    }
  }

  function isHalfTimePayloadStatus(status) {
    const s = String(status || "").trim();
    if (!s) return false;
    if (/^(ht|int|intervalo|half[\s-]?time)$/i.test(s)) return true;
    if (/\b(ht|intervalo|half[\s-]?time)\b/i.test(s)) return true;
    if (/fim\s+do\s+1[ºo°]?\s*tempo/i.test(s)) return true;
    if (/final\s+do\s+1[ºo°]?\s*tempo/i.test(s)) return true;
    if (/1[ºo°]?\s*tempo\s*(encerrado|finalizado)/i.test(s)) return true;
    return false;
  }

  /** Lay já casado (ou Back já enviado) — saída ainda em andamento. */
  function isAwaitingBackExit(pos = STATE.openPosition) {
    if (!pos) return false;
    if (STATE.flowMode === "lay") return false;
    return pos.layMatched === true || pos.backProposed === true;
  }

  /**
   * Fim de jogo real: cancela Back unmatched, para reoffer e liquida a operação.
   * (Antes o FT mantinha “aguardando Back” e a ordem ficava persistindo.)
   */
  let _ftFinalizeBusy = false;
  async function finalizeTradeOnFullTime(payload = {}) {
    const pos = STATE.openPosition;
    if (!pos) return false;
    if (_ftFinalizeBusy) return false;
    _ftFinalizeBusy = true;

    try {
    if (payload.score) {
      setLiveScore(payload.score, { paint: false });
    }

    log(
      `FT · encerrando operação · ${pos.score || "?"} · Lay ${pos.layOdds || "—"} · status ${payload.status || "FT"}`,
    );
    setStatusNote("JOGO ENCERRADO · encerrando saída…");
    await cancelUnmatchedExitOffers(pos);

    if (String(pos.score || "") === "3-3") {
      const score =
        parseScoreParts(payload.score) ||
        STATE.liveScore ||
        parseScoreParts(pos.lastScore);
      if (score && settleLay33ByScore(score, { atFullTime: true })) {
        paintHud();
        return true;
      }
      // Sem placar no FT: ainda assim para o Back e limpa (não fica recolocando).
      clearOpenPosition("FT · saída Back encerrada (sem placar)");
      setStatusNote("JOGO ENCERRADO · saída Back encerrada");
      paintEventScore();
      paintHud();
      return true;
    }

    // Over / Lucro certo / outros: mercado morto — não insiste no Back
    const score = parseScoreParts(payload.score) || STATE.liveScore;
    clearOpenPosition(
      payload.status
        ? `jogo encerrado (${payload.status})`
        : "jogo encerrado",
    );
    if (!STATE.lastOutcome) {
      setStatusNote(
        score?.label
          ? `JOGO ENCERRADO · ${score.label} · saída Back encerrada`
          : "JOGO ENCERRADO · saída Back encerrada",
      );
    }
    paintEventScore();
    paintHud();
    return true;
    } finally {
      _ftFinalizeBusy = false;
    }
  }

  async function finishOpenPositionForEvent(payload = {}) {
    const pos = STATE.openPosition;
    const eventId = String(payload.eventId || "");
    const posEvent = String(pos?.eventId || "");

    // Sem posição, ou FT de outro jogo: não pinta placar/evento inventado.
    if (!pos) return false;
    if (eventId && posEvent && eventId !== posEvent) return false;

    // Intervalo / fim do 1º tempo NÃO encerra trade — Back ainda deve sair.
    if (isHalfTimePayloadStatus(payload.status)) {
      log(
        `Intervalo recebido · mantém operação · ${pos.score || "?"} · Lay ${pos.layOdds || "—"}`,
      );
      if (isAwaitingBackExit(pos)) {
        STATE.tradePhase = "await_back";
        setStatusNote(
          pos.backTarget
            ? `AGUARDANDO BACK · intervalo · alvo ${pos.backTarget}`
            : "AGUARDANDO BACK · intervalo",
        );
      }
      paintEventScore();
      paintHud();
      return false;
    }

    // FT / encerrado: cancela Back persistente e liquida.
    return finalizeTradeOnFullTime(payload);
  }

  /**
   * Trava a entrada Lay e recalcula o Back só a partir dela + meta %.
   * Ex.: Lay 32 @ 1% → Back ≈ 46,38 (não usa o alvo genérico 50→98).
   */
  function lockLayEntry(opts) {
    const layOdds = Number(opts.layOdds);
    // Meta comercial fixa do produto: 1% em todas as novas posições.
    const pct = 1;
    if (!(layOdds > 1.01)) return null;

    let layStake = Number(opts.layStake) || 0;
    let liability = Number(opts.liability) || 0;
    const trustLiability = opts.trustLiability === true && liability > 0;

    // Alinha stake ↔ responsabilidade com a odd real do fill.
    // Se o mercado já mandou resp. confiável (fill), não sobrescreve com odd limite.
    if (trustLiability) {
      if (!(layStake > 0) && layOdds > 1.01) {
        layStake = Math.round((liability / (layOdds - 1)) * 100) / 100;
      }
    } else if (layStake > 0 && layOdds > 1.01) {
      liability = Math.round(layStake * (layOdds - 1) * 100) / 100;
    } else if (liability > 0 && layOdds > 1.01) {
      layStake = Math.round((liability / (layOdds - 1)) * 100) / 100;
    }

    const backRaw = calcBackTarget(layOdds, pct);
    const backTarget = Number(backRaw);
    if (!(backTarget > 1.01)) {
      const maxLay = maxLayForMeta(pct);
      log(
        `Meta ${pct}% impossível no Lay ${layOdds} (máx Lay ~${maxLay ?? "?"} · máx ~${(
          (1 / layOdds) *
          100
        ).toFixed(2)}%)`,
      );
    }

    const positionScore = opts.score || STATE.targetScore || "3-3";
    const overLine = overLineFromScore(positionScore);
    const entryScore = parseScoreParts(opts.liveScore || opts.entryScore);
    const inferredEntryTotal = entryScore ? entryScore.home + entryScore.away : null;
    const stopAtTotal =
      overLine != null
        ? Number.isFinite(Number(opts.stopAtTotal))
          ? Number(opts.stopAtTotal)
          : Math.floor(overLine)
        : null;
    const pos = {
      operationId: opts.operationId || opts.candidateId || "",
      candidateId: opts.candidateId || "",
      kind: opts.kind || STATE.lastSignalKind || "",
      flowMode: "lay_back",
      score: positionScore,
      overLine,
      entryScore: entryScore?.label || opts.entryScore || "",
      entryTotal:
        Number.isFinite(Number(opts.entryTotal)) && Number(opts.entryTotal) >= 0
          ? Number(opts.entryTotal)
          : inferredEntryTotal,
      stopAtTotal,
      goalLimit: overLine != null ? Math.ceil(overLine) : null,
      adverseStopPending: !!opts.adverseStopPending,
      adverseStopState: opts.adverseStopState || "",
      adverseStopReason: opts.adverseStopReason || "",
      adverseScoreConfirm: opts.adverseScoreConfirm || null,
      matchedBackStake: Number(opts.matchedBackStake) || 0,
      matchedBackWeighted: Number(opts.matchedBackWeighted) || 0,
      layOdds,
      layStake,
      liability,
      requestedLiability: Number(opts.requestedLiability) || Number(opts.amount) || liability,
      backTarget: Number.isFinite(backTarget) && backTarget > 1.01 ? backTarget : null,
      profitPct: pct,
      eventId: opts.eventId || STATE.lastEventId || "",
      eventName: opts.eventName || "",
      marketId: opts.marketId || "",
      runnerId: opts.runnerId || "",
      offerId: opts.offerId || "",
      at: Number(opts.at) > 0 ? Number(opts.at) : Date.now(),
      backProposed: !!opts.backProposed,
      fromTips3x3: !!opts.fromTips3x3,
      locked: true,
      placeMode: opts.placeMode || "",
      // Back só depois do Lay casado no exchange
      layMatched: opts.layMatched === true,
    };

    STATE.openPosition = pos;
    STATE.tradePhase = "await_back";
    STATE.lastOutcome = null;
    STATE.lastOutcomeNote = "";
    STATE.liveScore = entryScore || null;
    STATE.liveScoreAt = entryScore ? Date.now() : 0;
    STATE.scoreConfirm = null;
    STATE.lastApiOdd = String(layOdds);
    STATE.layTargetOdds = String(layOdds);
    if (pos.eventId) STATE.lastEventId = String(pos.eventId);
    if (pos.eventName) STATE.lastEventName = String(pos.eventName);
    // Nunca deixar alvo Back antigo (ex.: 50→98) contaminar Lay alto (170)
    STATE.backTargetOdds = pos.backTarget ? String(pos.backTarget) : "";
    persistOpenPosition();
    upsertActiveTrade({
      operationId: pos.operationId || "",
      phase: pos.backProposed
        ? "awaiting_back"
        : pos.layMatched
          ? "matched"
          : "unmatched",
      flowMode: "lay_back",
      score: pos.score,
      layOdds: pos.layOdds,
      layStake: pos.layStake,
      liability: pos.liability,
      backTarget: pos.backTarget,
      offerId: pos.offerId || "",
      eventId: pos.eventId || "",
      eventName: pos.eventName || "",
      marketId: pos.marketId || "",
      runnerId: pos.runnerId || "",
      layMatched: pos.layMatched === true,
      backProposed: !!pos.backProposed,
    });
    refreshTradeTargets();
    paintHud();
    return pos;
  }

  /**
   * Lay: odd maior = melhor, MAS só se a meta % ainda for possível.
   * Ex.: alvo 50 @ 1% → Back ≈98. Book 170 NÃO pode ser take-better (meta impossível).
   */
  function resolveLayPlaceOdds(targetOdds, marketOdds, profitPct) {
    const target = Number(targetOdds);
    const market = Number(marketOdds);
    const pct = Number(profitPct ?? STATE.profitPct) || 1;
    const hasTarget = Number.isFinite(target) && target > 1.01;
    const hasMarket = Number.isFinite(market) && market > 1.01;

    if (hasTarget && hasMarket) {
      if (market > target + 0.001) {
        if (isLayViableForMeta(market, pct, STATE.targetScore)) {
          return { placeOdds: market, mode: "take-better", target, market };
        }
        // Book “melhor” mas inviável p/ meta — fica no limite do alvo
        return {
          placeOdds: target,
          mode: "limit",
          target,
          market,
          capped: true,
          reason: "meta-impossivel-no-book",
        };
      }
      return { placeOdds: target, mode: "limit", target, market };
    }
    if (hasTarget) return { placeOdds: target, mode: "limit", target, market: hasMarket ? market : null };
    if (hasMarket) return { placeOdds: market, mode: "market", target: null, market };
    return { placeOdds: null, mode: "none", target: hasTarget ? target : null, market: hasMarket ? market : null };
  }

  async function resolveFilledLayOdds(res, requestedOdds) {
    const synced = await syncLayFillFromMarket(res, requestedOdds);
    return synced.layOdds;
  }

  /**
   * Lê odd/stake/responsabilidade reais da oferta no exchange.
   * A saída Back DEVE usar esses valores, não o % teórico da banca.
   * Resp. real = stake casado × (odd casada − 1); não a odd limite da ordem.
   */
  async function syncLayFillFromMarket(res, requestedOdds) {
    let layOdds = Number(res?.odds || requestedOdds || 0);
    let layStake = Number(res?.stake || 0);
    let liability = Number(res?.liability || 0);
    let fromMarket = false;
    const offerId = String(res?.offerId || "");

    const applyOffer = (hit) => {
      if (!hit) return;
      fromMarket = true;
      const raw = hit.raw || hit;
      const matchedOd = Number(
        hit.matchedOdds ??
          raw["average-odds"] ??
          raw.averageOdds ??
          raw["matched-odds"] ??
          raw.matchedOdds ??
          raw["avg-odds"] ??
          0,
      );
      const orderOd = Number(
        hit.orderOdds ?? hit.odds ?? raw.odds ?? raw["decimal-odds"] ?? 0,
      );
      // Odd efetiva do fill (take-better): média casada > odd limite da ordem
      if (matchedOd > 1.01) layOdds = matchedOd;
      else if (orderOd > 1.01) layOdds = orderOd;

      const original = Number(
        hit.stake ?? raw.stake ?? raw["original-stake"] ?? raw.originalStake ?? 0,
      );
      const remaining = Number(
        hit.remaining ?? raw.remaining ?? raw["remaining-stake"] ?? raw.remainingStake ?? NaN,
      );
      const sizeMatched = Number(
        hit.sizeMatched ??
          raw["size-matched"] ??
          raw.sizeMatched ??
          raw["matched-stake"] ??
          NaN,
      );

      if (Number.isFinite(sizeMatched) && sizeMatched > 0.009) {
        layStake = sizeMatched;
      } else if (Number.isFinite(remaining) && original > 0) {
        const matched =
          Math.round((original - Math.max(0, remaining)) * 100) / 100;
        if (matched > 0.009) layStake = matched;
        else if (remaining > 0.009) layStake = Math.min(original, remaining) || original;
        else layStake = original;
      } else if (original > 0) {
        layStake = original;
      }

      const rawLiab = Number(
        hit.liability ??
          raw.liability ??
          raw["potential-liability"] ??
          raw.potentialLiability ??
          raw["size-liability"] ??
          raw["matched-liability"] ??
          0,
      );

      // Fonte da verdade: stake_efetivo × (odd_casada − 1)
      if (layStake > 0 && layOdds > 1.01) {
        const calc = Math.round(layStake * (layOdds - 1) * 100) / 100;
        // Com odd casada conhecida, o cálculo reflete o book; senão usa API se houver
        if (matchedOd > 1.01 || !(rawLiab > 0)) liability = calc;
        else {
          // Odd só da ordem: se API liab ≈ stake×(order−1) e book pode ter casado melhor,
          // ainda recalcula com a odd que temos (melhor esforço)
          liability = calc;
        }
      } else if (rawLiab > 0) {
        liability = rawLiab;
      }
    };

    try {
      const listRes = await remoteApiOffers();
      const offers = Array.isArray(listRes?.offers)
        ? listRes.offers
        : Array.isArray(listRes)
          ? listRes
          : [];
      let hit = null;
      if (offerId) {
        hit = offers.find(
          (o) =>
            String(o.id || o.offerId || o["offer-id"] || "") === offerId ||
            String(o.betId || o["bet-id"] || "") === offerId,
        );
      }
      if (!hit) {
        hit = findOfferMatch(
          offers,
          {
            side: "lay",
            score: res?.score || STATE.openPosition?.score || STATE.targetScore,
            odds: layOdds || requestedOdds,
            stake: layStake,
            eventId: res?.eventId || STATE.openPosition?.eventId || STATE.lastEventId,
            offerId,
          },
          { allowFingerprint: true },
        );
      }
      applyOffer(hit);
    } catch {
      /* ignore */
    }

    // Fallback sem oferta na lista: resp = stake × (odd − 1)
    if (layStake > 0 && layOdds > 1.01) {
      const calc = Math.round(layStake * (layOdds - 1) * 100) / 100;
      if (!(liability > 0) || fromMarket) liability = calc;
    } else if (liability > 0 && layOdds > 1.01 && !(layStake > 0)) {
      layStake = Math.round((liability / (layOdds - 1)) * 100) / 100;
    }

    return {
      layOdds,
      layStake,
      liability,
      offerId,
      fromMarket,
      trustLiability: true,
    };
  }

  /**
   * Atualiza posição aberta com fill real do mercado (odd/stake/resp).
   */
  async function refreshOpenPositionFromMarket() {
    const pos = STATE.openPosition;
    if (!pos || !(pos.layOdds > 1)) return pos;
    const tracked = (STATE.trackedOffers || []).find(
      (t) => t.side === "lay" && t.score === (pos.score || STATE.targetScore),
    );
    const fill = await syncLayFillFromMarket(
      {
        offerId: tracked?.offerId || pos.offerId || "",
        odds: pos.layOdds,
        stake: pos.layStake,
        liability: pos.liability,
      },
      pos.layOdds,
    );
    if (!(fill.layOdds > 1.01) || !(fill.layStake > 0)) return pos;

    const changed =
      Math.abs(Number(pos.layOdds) - fill.layOdds) > 0.011 ||
      Math.abs(Number(pos.layStake) - fill.layStake) > 0.009 ||
      Math.abs(Number(pos.liability) - fill.liability) > 0.009;

    if (!changed) return pos;

    return lockLayEntry({
      ...pos,
      layOdds: fill.layOdds,
      layStake: fill.layStake,
      liability: fill.liability,
      trustLiability: fill.trustLiability !== false,
      requestedLiability: pos.requestedLiability,
      offerId: fill.offerId || pos.offerId,
      profitPct: pos.profitPct || STATE.profitPct,
      locked: true,
      backProposed: !!pos.backProposed,
      layMatched: !!pos.layMatched,
      at: pos.at,
    });
  }

  function refreshTradeTargets() {
    const pct = Number(STATE.profitPct) || 1;
    const pos = STATE.openPosition;
    const lay =
      pos?.layOdds > 1
        ? Number(pos.layOdds)
        : Number(STATE.layTargetOdds) > 1
          ? Number(STATE.layTargetOdds)
          : Number(STATE.lastApiOdd);
    const back = calcBackTarget(lay, pct);

    if (pos?.locked || pos?.layOdds > 1) {
      if (back) {
        pos.backTarget = Number(back);
        pos.profitPct = pct;
        STATE.backTargetOdds = back;
      }
      if (pos.layOdds > 1) STATE.layTargetOdds = String(pos.layOdds);
    } else if (back) {
      STATE.backTargetOdds = back;
    }

    if (ui?.layTarget) {
      ui.layTarget.value =
        lay > 1.01 ? String(lay) : STATE.layTargetOdds || "";
    }
    if (ui?.profitPct) ui.profitPct.value = String(STATE.profitPct ?? 1);
    if (ui?.backTarget) {
      ui.backTarget.value = pos?.backTarget
        ? String(pos.backTarget)
        : STATE.backTargetOdds || back || "—";
    }
    if (ui?.flowMode) ui.flowMode.value = STATE.flowMode === "lay" ? "lay" : "lay_back";
    if (ui?.autoBack) ui.autoBack.checked = STATE.autoBack !== false;
    if (ui?.reoffer) ui.reoffer.checked = STATE.reofferIfCancelled !== false;
    if (ui?.tradeHint) {
      if (pos?.layOdds > 1 && pos?.backTarget) {
        ui.tradeHint.textContent = `FIXO Lay ${pos.layOdds} → Back ${pos.backTarget} · lucro ${pct}%`;
      } else if (back && Number.isFinite(lay)) {
        ui.tradeHint.textContent = `Lay ${lay} → Back ${back} · lucro ${pct}%`;
      } else if (Number.isFinite(lay) && lay > 1) {
        ui.tradeHint.textContent = `% alto demais para lay ${lay} (máx ~${((1 / lay) * 100).toFixed(2)}%)`;
      } else {
        ui.tradeHint.textContent = "Defina odd alvo do Lay e % lucro";
      }
    }
  }

  function remoteReadSlip() {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "BA_READ_SLIP" }, (res) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(res || { ok: false });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  function remoteApplyAmount(amount, side) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(
          { type: "BA_APPLY_AMOUNT", amount: String(amount), side: side || "lay" },
          (res) => {
            if (chrome.runtime.lastError) {
              resolve({ ok: false, error: chrome.runtime.lastError.message });
              return;
            }
            resolve(res || { ok: false });
          },
        );
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  /** Lay → Responsabilidade. Em modo API não mexe no DOM (evita Back/odd errados). */
  async function applySavedStake(force = false) {
    const amount = normalizeStake(resolveEntryAmount(STATE.targetScore));
    if (!amount) return false;
    if (!force && !STATE.autoApplyStake) return false;

    // Modo API: só grava o valor local — a ordem usa POST /offers com side=lay
    if (STATE.useApi !== false) {
      STATE.savedStake = amount;
      if (ui?.stake) ui.stake.value = amount;
      if (force) {
        const pct = resolveStakePct(STATE.targetScore);
        log(
          `Responsabilidade R$ ${amount} · ${pct}% (${isOverSelection(STATE.targetScore) ? "Over" : "3-3"}) · API`,
        );
        await paintSlip();
      }
      return true;
    }

    const side = STATE.betSide || "lay";
    const res = await remoteApplyAmount(amount, side);

    if (res?.ok) {
      log((side === "lay" ? "Responsabilidade" : "Stake") + " aplicada: R$ " + amount);
      // Nunca sobrescrever odd da API com valor vindo do DOM apply
      if (res.odd && looksLikeOdd(Number(res.odd)) && ui?.odd) {
        ui.odd.textContent = "x" + res.odd;
      }
      return true;
    }

    const detail =
      res?.error ||
      (res?.frames ? `frames=${JSON.stringify(res.frames.map((f) => f.count))}` : "");
    log(
      (side === "lay" ? "Campo Responsabilidade não encontrado no bilhete" : "Campo Stake não encontrado") +
        (detail ? ` · ${detail}` : ""),
    );
    return false;
  }

  /**
   * Contexto real do "Último evento": só operação aberta, sinal tips3x3 armado
   * ou última entrada da sessão. Nunca inventa a partir do jogo aberto na aba.
   */
  function activeEventContext() {
    const pos = STATE.openPosition;
    if (pos) {
      return {
        source: "position",
        eventId: String(pos.eventId || STATE.lastEventId || ""),
        eventName: pos.eventName || STATE.lastEventName || "",
        score: pos.score || STATE.targetScore || "3-3",
        odd: Number(pos.layOdds) > 1.01 ? String(pos.layOdds) : "",
        selection: `Lay ${pos.score || "3-3"} (API)`,
      };
    }

    // Sinal armado OU última entrada tips3x3 (mesmo após TIMEOUT / reload).
    const armedLay = Number(STATE.layTargetOdds);
    const lastOdd = Number(STATE.lastApiOdd);
    const hasArmedOdd =
      (armedLay > 1.01 && armedLay !== 50) ||
      (lastOdd > 1.01 && !!STATE.lastEventId) ||
      (/SINAL|ALVO PREENCHIDO|TIPS3X3|LAY ENVIADO|AGUARDANDO/i.test(
        STATE.statusNote || "",
      ) &&
        armedLay > 1.01);
    if (hasArmedOdd && (STATE.lastEventId || STATE.lastEventName)) {
      const score = STATE.targetScore || "3-3";
      const odd = armedLay > 1.01 ? armedLay : lastOdd;
      return {
        source: "signal",
        eventId: String(STATE.lastEventId || ""),
        eventName: STATE.lastEventName || "",
        score,
        odd: odd > 1.01 ? String(odd) : String(STATE.layTargetOdds || ""),
        selection: `Lay ${score}`,
      };
    }

    const hist = (STATE.sessionHistory || []).find(
      (r) =>
        r &&
        (r.type === "place" ||
          r.type === "settle" ||
          r.type === "reoffer" ||
          r.type === "matched" ||
          r.type === "cancelled") &&
        (r.event || r.eventId),
    );
    if (hist) {
      const score = hist.score || STATE.targetScore || "3-3";
      const side = String(hist.side || "lay").toLowerCase() === "back" ? "Back" : "Lay";
      return {
        source: "history",
        eventId: String(hist.eventId || ""),
        eventName: hist.event || "",
        score,
        odd: Number(hist.odds) > 1.01 ? String(hist.odds) : "",
        selection: `${side} ${score}`,
      };
    }

    return null;
  }

  async function readSlipRemote() {
    const ctx = activeEventContext();

    // Sem operação/sinal/histórico: não cotiza o jogo da aba nem inventa card.
    if (!ctx) {
      return {
        match: "",
        selection: "",
        odd: "",
        stake: STATE.savedStake,
        side: "Lay",
        log: STATE.lastLog,
        empty: true,
      };
    }

    // Prefer odd real do book via API (evita marcar x100 da responsabilidade)
    if (STATE.useApi !== false && ctx.source !== "history") {
      const q = await remoteApiQuote(ctx.score || STATE.targetScore || "3-3", {
        eventId: ctx.eventId || undefined,
      });
      if (q?.ok && q.odds != null) {
        applyLiveQuote(q, { allowEventBind: true });
        paintLiveOdds();
        STATE.lastApiOdd = String(q.odds);
        return {
          match: ctx.eventName || q.eventName || "",
          selection: ctx.selection || `Lay ${q.runnerName || ctx.score || "3-3"} (API)`,
          odd: String(q.odds),
          stake: STATE.savedStake,
          side: "Lay",
          log: STATE.lastLog,
          api: true,
          liquidity: q.liquidity,
          hasAuth: q.hasAuth,
          fromContext: true,
        };
      }
    }

    if (ctx.source === "history" || ctx.source === "signal" || ctx.source === "position") {
      return {
        match: ctx.eventName || "",
        selection: ctx.selection || "",
        odd: ctx.odd || STATE.lastApiOdd || "",
        stake: STATE.savedStake,
        side: "Lay",
        log: STATE.lastLog,
        fromContext: true,
      };
    }

    const res = await remoteReadSlip();
    if (!res || !res.ok) {
      return readSlip();
    }
    let odd = res.odd || "";
    const oddN = Number(odd);
    if (odd && isQuickAmount(oddN) && Number.isInteger(oddN)) odd = STATE.lastApiOdd || "";
    // Só aceita match do bilhete se bater com o contexto ativo (evita inventar).
    const pageMatch = res.match || "";
    const usePage =
      !ctx.eventName ||
      !pageMatch ||
      pageMatch.toLowerCase().includes(
        String(ctx.eventName).split(/\s+vs\s+/i)[0]?.toLowerCase() || "___",
      );
    return {
      match: usePage ? pageMatch || ctx.eventName : ctx.eventName,
      selection: res.selection || ctx.selection || "Seleção no bilhete",
      odd,
      stake: res.liability || res.stake || STATE.savedStake,
      side: (STATE.betSide || "lay") === "lay" ? "Lay" : "Back",
      log: STATE.lastLog,
      count: res.count,
      fromContext: true,
    };
  }

  async function saveStakeFromPage() {
    const fromPage = readStakeFromPage();
    const fromUi = ui?.stake ? normalizeStake(ui.stake.value) : "";
    const stake = fromUi || fromPage || normalizeStake(STATE.savedStake);
    if (!stake) {
      log("Nenhum valor de stake para salvar");
      return false;
    }
    STATE.savedStake = stake;
    await persistSettings();
    if (ui?.stake) ui.stake.value = stake;
    log(`Campos salvos · stake R$ ${stake}`);
    await applySavedStake(true);
    return true;
  }

  function readSlip() {
    const root = findBetslipRoot();
    const text = textOf(root);

    const odd = readOddFromPage();

    let match = "";
    let selection = "";
    let side = "";

    if (/contra\s*\(\s*lay\s*\)|\blay\b/i.test(text)) side = "Lay";
    else if (/a\s*favor\s*\(\s*back\s*\)|\bback\b/i.test(text)) side = "Back";

    const scoreMatch = text.match(/\b(\d)\s*[-–x×]\s*(\d)\b/);
    if (scoreMatch) selection = `${scoreMatch[1]}-${scoreMatch[2]}`;

    const lines = text
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);

    for (const line of lines) {
      if (/vs\.?|×/i.test(line) && line.length < 100 && !match) {
        match = line.replace(/\s*-\s*placar.*/i, "").trim();
      }
    }
    if (!match) {
      const m = text.match(/([A-Za-zÀ-ú0-9 .']+)\s+vs\.?\s+([A-Za-zÀ-ú0-9 .']+)/i);
      if (m) match = `${m[1].trim()} vs ${m[2].trim()}`;
    }

    if (/placar\s*exato|correct\s*score/i.test(text)) {
      selection = selection ? `Placar Exato ${selection}` : "Placar Exato";
    }
    if (side) selection = `${side} ${selection || ""}`.trim();

    const stake = readStakeFromPage() || STATE.savedStake;

    return {
      match: match || "Bilhete aberto",
      selection: selection || "Seleção no bilhete",
      odd,
      stake,
      side,
      log: STATE.lastLog,
    };
  }

  function qovRunnerPatterns(score) {
    const s = String(score || "").trim().toLowerCase();
    if (/qov\s*casa|any\s*other\s*home|outro.*casa/i.test(s)) {
      return [/any\s*other\s*home/i, /qualquer\s*outra.*casa/i, /qov\s*casa/i];
    }
    if (/qov\s*fora|any\s*other\s*away|outro.*fora/i.test(s)) {
      return [/any\s*other\s*away/i, /qualquer\s*outra.*fora/i, /qov\s*fora/i];
    }
    if (/any\s*other\s*draw|qov\s*empate/i.test(s)) {
      return [/any\s*other\s*draw/i, /qualquer\s*outro.*empate/i];
    }
    return null;
  }

  /** Clica no preço Lay/Back do placar (ex.: 3-3) no mercado aberto. */
  function clickScoreSide(score = "3-3", side = "lay") {
    if (isOverSelection(score)) return clickOverSide(score, side);
    const qovPats = qovRunnerPatterns(score);
    if (qovPats) {
      const labels = qsAll("div, span, td, th, button, a, li", document.body).filter((el) => {
        if (!visible(el) || isOurUi(el)) return false;
        const t = textOf(el).trim();
        return qovPats.some((re) => re.test(t));
      });
      for (const label of labels) {
        const row =
          label.closest(
            "tr, [class*='runner' i], [class*='selection' i], [class*='outcome' i], li, div",
          ) || label.parentElement;
        if (!row || isOurUi(row)) continue;
        const buttons = qsAll("button, [role='button'], a, div, span", row).filter(
          (b) => visible(b) && !isOurUi(b) && b !== label,
        );
        const sidePatterns = side === "lay" ? TEXT.lay : TEXT.back;
        let hit = buttons.find((b) => matchesAny(textOf(b), sidePatterns) && /\d/.test(textOf(b)));
        if (!hit) {
          const priced = buttons.filter((b) => {
            const t = textOf(b);
            return /\d+[.,]\d+/.test(t) || /^\d+$/.test(t);
          });
          if (priced.length >= 2) hit = side === "lay" ? priced[priced.length - 1] : priced[0];
          else if (priced.length === 1) hit = priced[0];
        }
        if (hit) {
          clickEl(hit);
          return hit;
        }
      }
      return null;
    }
    const norm = String(score).replace(/\s/g, "");
    const scoreRe = new RegExp(`^${norm[0]}\\s*[-–x×]\\s*${norm[2]}$`);

    const labels = qsAll("div, span, td, th, button, a, li", document.body).filter((el) => {
      if (!visible(el) || isOurUi(el)) return false;
      const t = textOf(el).trim();
      return t === norm || scoreRe.test(t) || t === `${norm[0]}-${norm[2]}`;
    });

    for (const label of labels) {
      const row =
        label.closest("tr, [class*='runner' i], [class*='selection' i], [class*='outcome' i], li, div") ||
        label.parentElement;
      if (!row || isOurUi(row)) continue;

      const buttons = qsAll("button, [role='button'], a, div, span", row).filter(
        (b) => visible(b) && !isOurUi(b) && b !== label,
      );

      // Preferir botão/célula com classe ou texto lay/back
      const sidePatterns = side === "lay" ? TEXT.lay : TEXT.back;
      let hit = buttons.find((b) => matchesAny(textOf(b), sidePatterns) && /\d/.test(textOf(b)));
      if (!hit) {
        // Ladder típico: Back | Lay — Lay costuma ser a última odd clicável da linha
        const priced = buttons.filter((b) => {
          const t = textOf(b);
          return /\d+[.,]\d+/.test(t) || /^\d+$/.test(t);
        });
        if (priced.length >= 2) hit = side === "lay" ? priced[priced.length - 1] : priced[0];
        else if (priced.length === 1) hit = priced[0];
      }

      if (hit) {
        clickEl(hit);
        return hit;
      }
    }

    // Fallback global: botão que contenha "3-3" e odd
    const any = findClickableInRoot(document.body, [new RegExp(norm.replace("-", "[-–x×]") , "i")], {
      maxLen: 24,
    });
    if (any) {
      clickEl(any);
      return any;
    }
    return null;
  }

  function clickOverSide(score = "Over 2.5", side = "lay") {
    const m = String(score).match(/([0-9]+(?:[.,][0-9]+)?)/);
    const line = m ? m[1].replace(",", ".") : "2.5";
    const lineRe = new RegExp(
      `(?:over|mais\\s*de|acima\\s*de)\\s*${line.replace(".", "[.,]")}`,
      "i",
    );
    const sidePatterns = side === "lay" ? TEXT.lay : TEXT.back;

    const labels = qsAll("div, span, td, th, button, a, li", document.body).filter((el) => {
      if (!visible(el) || isOurUi(el)) return false;
      return lineRe.test(textOf(el));
    });

    for (const label of labels) {
      const row =
        label.closest("tr, [class*='runner' i], [class*='selection' i], [class*='outcome' i], li, div") ||
        label.parentElement;
      if (!row || isOurUi(row)) continue;
      const buttons = qsAll("button, [role='button'], a, div, span", row).filter(
        (b) => visible(b) && !isOurUi(b) && b !== label,
      );
      let hit = buttons.find((b) => matchesAny(textOf(b), sidePatterns) && /\d/.test(textOf(b)));
      if (!hit) {
        const priced = buttons.filter((b) => {
          const t = textOf(b);
          return /\d+[.,]\d+/.test(t) || /^\d+$/.test(t);
        });
        if (priced.length >= 2) hit = side === "lay" ? priced[priced.length - 1] : priced[0];
        else if (priced.length === 1) hit = priced[0];
      }
      if (hit) {
        clickEl(hit);
        return hit;
      }
    }
    return null;
  }

  async function openLay33AndPrepare() {
    STATE.betSide = "lay";
    STATE.preferredMarket = "lay_3_3";
    STATE.targetScore = "3-3";

    // Modo API: não clica Back/Lay no ladder (isso abria 0-0 a favor e gravava 100 na odd)
    if (STATE.useApi !== false) {
      await applySavedStake(true);
      const slip = await readSlipRemote();
      if (slip?.odd) {
        log(`Lay 3-3 API pronto · odd ${slip.odd} · resp R$ ${STATE.savedStake}`);
        return { ok: true, market: "Lay 3-3 (API)", slip, log: STATE.lastLog };
      }
      return {
        ok: false,
        error: slip?.log || "Abra o jogo no exchange (event-id) para cotar Lay 3-3 via API",
        slip,
      };
    }

    const opened = await openPreferredMarket("placar_exato");
    await sleep(350);

    const hit = clickScoreSide("3-3", "lay");
    await sleep(280);

    await applySavedStake(true);
    const slip = await readSlipRemote();

    if (hit || /3\s*[-–x×]\s*3/i.test(slip.selection || "") || slip.odd) {
      log(`Lay 3-3 pronto · odd ${slip.odd || "—"}`);
      return { ok: true, market: "Lay 3-3", slip, log: STATE.lastLog };
    }

    return {
      ok: false,
      error: opened.ok
        ? "Placar Exato aberto, mas Lay 3-3 não encontrado — clique no rosa (Lay)"
        : opened.error || "Não achou Placar Exato / Lay 3-3",
      slip,
    };
  }

  async function openLayQovAndPrepare() {
    STATE.betSide = "lay";
    STATE.preferredMarket = "lay_qov";

    if (STATE.useApi !== false) {
      await applySavedStake(true);
      const slip = await readSlipRemote();
      if (slip?.odd) {
        log(`Lay QOV API · odd ${slip.odd} · resp R$ ${STATE.savedStake}`);
        return { ok: true, market: "Lay QOV (API)", slip, log: STATE.lastLog };
      }
      return {
        ok: false,
        error:
          slip?.log ||
          "Abra o jogo no exchange — QOV entra pelo sinal (QOV Casa / QOV Fora)",
        slip,
      };
    }

    const opened = await openPreferredMarket("lay_qov");
    await sleep(350);
    await applySavedStake(true);
    const slip = await readSlipRemote();
    if (opened.ok || slip?.odd) {
      log(`Placar Exato aberto · aguarda sinal QOV Casa/Fora`);
      return { ok: true, market: "Lay QOV zebra", slip, log: STATE.lastLog };
    }
    return {
      ok: false,
      error: opened.error || "Não achou Placar Exato para QOV",
      slip,
    };
  }

  async function placeBetViaApi(opts = {}) {
    if (!STATE.enabled) {
      STATE.enabled = true;
      STATE.enabledAt = Date.now();
      document.documentElement.classList.add("bm-active");
      if (ui?.enabled) ui.enabled.checked = true;
      await persistSettings();
    }

    const score = opts.score || STATE.targetScore || "3-3";
    if (opts.eventId) STATE.lastEventId = String(opts.eventId);
    STATE.targetScore = score;
    STATE.preferredMarket = marketKeyFromScore(score);
    // Sempre saldo fresco antes do Lay (cache mentia após Lay anterior).
    await refreshBalance(false, { force: true });
    const signalKind = String(opts.kind || STATE.lastSignalKind || "");
    let amount = normalizeStake(resolveEntryAmount(score, signalKind));
    // "0" é falsy — NÃO cair no fallback 100 (bug que forçava Lay sem disponível).
    if (!amount || !(Number(amount) >= 1)) {
      const bal = Number(STATE.balance);
      const isLc =
        marketKeyFromSignal(score, signalKind) === "lay_lucro_certo" ||
        signalKind === "lucro-certo";
      const err =
        !isLc && STATE.stakeMode === "percent"
          ? Number.isFinite(bal)
            ? `Disponível R$ ${money(bal)} · sem margem para Lay (${resolveStakePct(score)}%)`
            : "Saldo indisponível · não envia Lay"
          : Number.isFinite(bal) && bal < 1
            ? `Disponível R$ ${money(bal)} · sem margem para Lay`
            : "Stake inválida · não envia Lay sem valor";
      STATE.lastApiError = err;
      setStatusNote("SEM SALDO");
      log(`BLOQUEADO · ${err}`);
      notifyNoFundsPause(err);
      return {
        ok: false,
        error: err,
        skipped: true,
        insufficientBalance: true,
        slip: null,
      };
    }
    // Stake fixa (global ou Lucro certo): nunca inventar valor se o disponível não cobre.
    const isLcStake =
      marketKeyFromSignal(score, signalKind) === "lay_lucro_certo" ||
      signalKind === "lucro-certo";
    if (isLcStake || STATE.stakeMode !== "percent") {
      const bal = Number(STATE.balance);
      if (Number.isFinite(bal) && bal + 0.009 < Number(amount)) {
        const err = `Disponível R$ ${money(bal)} < stake R$ ${money(amount)} · Lay bloqueado`;
        STATE.lastApiError = err;
        setStatusNote("SEM SALDO");
        log(`BLOQUEADO · ${err}`);
        notifyNoFundsPause(err);
        return {
          ok: false,
          error: err,
          skipped: true,
          insufficientBalance: true,
          slip: null,
        };
      }
    }
    STATE.savedStake = amount;
    syncStakeFromBalance(score);

    const balCheck = await ensureBalanceForLay(amount);
    if (!balCheck.ok) {
      STATE.lastApiError = balCheck.error;
      setStatusNote("SEM SALDO");
      log(`BLOQUEADO · ${balCheck.error}`);
      if (balCheck.insufficientBalance) notifyNoFundsPause(balCheck.error);
      return {
        ok: false,
        error: balCheck.error,
        skipped: true,
        insufficientBalance: true,
        slip: null,
      };
    }

    const flow =
      opts.flowMode === "lay" || opts.flowMode === "lay_back"
        ? opts.flowMode
        : STATE.flowMode === "lay"
          ? "lay"
          : "lay_back";

    const side = "lay";
    STATE.betSide = side;
    const panelOdd = Number(opts.odds);
    const settingsTarget = Number(STATE.layTargetOdds);
    // Over: nunca usar alvo 50 da config 3-3 como fallback.
    const allowSettingsTarget =
      flow === "lay_back" &&
      !isOverSelection(score) &&
      Number.isFinite(settingsTarget) &&
      settingsTarget > 1.01;
    const desiredTarget =
      Number.isFinite(panelOdd) && panelOdd > 1.01
        ? panelOdd
        : allowSettingsTarget
          ? settingsTarget
          : null;

    const quoteEventId = opts.eventId || STATE.lastEventId || undefined;
    const hasDirectIds = !!(opts.marketId && opts.runnerId && quoteEventId);
    const quote = hasDirectIds
      ? {
          ok: true,
          eventId: String(quoteEventId),
          marketId: String(opts.marketId),
          runnerId: String(opts.runnerId),
          odds: Number.isFinite(panelOdd) && panelOdd > 1.01 ? panelOdd : null,
          score,
          runnerName: score,
          selectionKind: isOverSelection(score) ? "over" : "score",
        }
      : await remoteApiQuote(score, { eventId: quoteEventId });
    const marketOdds = Number(quote?.odds);
    const pct = Number(STATE.profitPct) || 1;
    const resolved = resolveLayPlaceOdds(desiredTarget, marketOdds, pct);
    const placeOdds = resolved.placeOdds;

    if (!(Number(placeOdds) > 1.01)) {
      return {
        ok: false,
        error: quote?.error || "Sem odd lay para entrada",
        slip: null,
        api: quote,
      };
    }

    if (flow === "lay_back" && !isLayViableForMeta(placeOdds, pct, score)) {
      const maxLay = maxLayForMeta(pct);
      const err = `Lay ${placeOdds} incompatível com meta ${pct}% (máx Lay ~${maxLay ?? "?"}) · não entra`;
      STATE.lastApiError = err;
      setStatusNote("LAY REJEITADO");
      log(`BLOQUEADO · ${err}${resolved.capped ? " · book era " + resolved.market : ""}`);
      return { ok: false, error: err, slip: null, api: quote, rejected: true };
    }

    let modeNote = "";
    if (resolved.mode === "limit") {
      modeNote = Number.isFinite(resolved.market)
        ? resolved.capped
          ? ` (limite · book ${resolved.market} alto demais p/ meta)`
          : ` (limite · book ${resolved.market})`
        : " (limite)";
    } else if (resolved.mode === "take-better") {
      modeNote = ` (book melhor que alvo ${resolved.target})`;
    }
    log(
      `API LAY · ${score} · resp R$ ${amount} · odd ${placeOdds}${modeNote}${
        opts.fromTips3x3 ? " · tips3x3" : ""
      }${hasDirectIds ? " · ids painel" : ""}`,
    );
    STATE.lastApiError = "";
    setStatusNote(opts.fromTips3x3 ? "TIPS3X3 LAY…" : "API LAY…");

    const placeEventId = opts.eventId || STATE.lastEventId;
    if (
      isRecentDuplicateProposal(side, score, placeOdds, amount, placeEventId, 35_000) ||
      isIdenticalBetCooling(side, score, placeOdds, amount, placeEventId)
    ) {
      const twin = await recoverOpenTwinOffer(side, score, placeOdds, placeEventId);
      if (twin?.id) {
        log(`LAY duplicata ignorada · já aberta id ${String(twin.id).slice(-8)}`);
        setStatusNote("LAY JÁ ABERTO");
        return {
          ok: true,
          deduped: true,
          slip: {
            match: opts.eventName || "Ordem API",
            selection: `Lay ${score} (já aberta)`,
            odd: String(twin.odds || placeOdds),
            stake: amount,
            side: "Lay",
            log: STATE.lastLog,
            api: true,
          },
        };
      }
      const err = "Mesma aposta há pouco · aguardando cooldown da bolsa";
      STATE.lastApiError = err;
      setStatusNote("DUPLICATA");
      log(`BLOQUEADO · ${err}`);
      return { ok: false, error: err, skipped: true, slip: null };
    }

    const res = await remoteApiPlace(amount, side, score, {
      odds: placeOdds,
      eventId: opts.eventId || STATE.lastEventId,
      marketId: opts.marketId || quote?.marketId,
      runnerId: opts.runnerId || quote?.runnerId,
      operationId: opts.operationId || opts.candidateId || undefined,
      eventName: opts.eventName || "",
      minute: opts.minute,
    });

    if (!res?.ok && (res?.identicalTooSoon || /identical\s*bet|too\s*quickly/i.test(res?.error || ""))) {
      markIdenticalBetCooldown(side, score, placeOdds, amount, placeEventId, 30_000);
      const twin = await recoverOpenTwinOffer(side, score, placeOdds, placeEventId);
      if (twin?.id) {
        log(
          `LAY: bolsa recusou duplicata · ordem já aberta id ${String(twin.id).slice(-8)}`,
        );
        // Reutiliza caminho de sucesso com twin
        res.ok = true;
        res.offerId = String(twin.id);
        res.quote = res.quote || quote || {};
        res.quote.eventId = res.quote.eventId || placeEventId;
        res.odds = Number(twin.odds || placeOdds);
        res.stake = Number(twin.stake || twin.remaining || res.stake || 0);
        res.liability = Number(twin.liability || amount);
        res.dedupedIdentical = true;
      } else {
        const errMsg = res.error || "Mesma aposta idêntica rápido demais";
        STATE.lastApiError = errMsg;
        setStatusNote("DUPLICATA · AGUARDE");
        log(`ERRO API · ${errMsg}`);
        pushSessionHistory({
          type: "error",
          side,
          score,
          odds: placeOdds,
          stake: amount,
          amount,
          event: opts.eventName || `Event ${placeEventId || "—"}`,
          eventId: placeEventId,
          status: "idêntica",
          note: "identical bet so quickly",
        });
        return {
          ok: false,
          error: errMsg,
          identicalTooSoon: true,
          slip: {
            match: opts.eventName || "API",
            selection: `Lay ${score}`,
            odd: String(placeOdds),
            stake: amount,
            side: "Lay",
            log: errMsg,
          },
          api: res,
        };
      }
    }

    if (res?.ok) {
      STATE.lastApiError = "";
      STATE.lastEventId = res.quote?.eventId || opts.eventId || STATE.lastEventId;
      armEntryTrigger();

      const fill = await syncLayFillFromMarket(res, placeOdds);
      const filledLay = fill.layOdds;
      STATE.lastApiOdd = String(filledLay);
      trackOfferFromPlace(
        { ...res, stake: fill.layStake, odds: filledLay, liability: fill.liability },
        {
          side: "lay",
          score,
          amount: String(fill.liability || amount),
          odds: filledLay,
          event: opts.eventName || res.quote?.eventName || "",
          operationId: opts.operationId || opts.candidateId || "",
          note: opts.fromTips3x3 ? "auto tips3x3" : `entrada ${resolved.mode}`,
        },
      );
      // Impede próximo sinal de usar saldo “fantasma” do cache.
      noteLayLiabilitySpent(fill.liability || amount);

      if (flow === "lay_back") {
        const pos = lockLayEntry({
          layOdds: filledLay,
          layStake: fill.layStake || Number(res.stake),
          liability: fill.liability || Number(res.liability),
          requestedLiability: Number(amount),
          amount,
          score,
          kind: opts.kind || "",
          eventId: res.quote?.eventId || STATE.lastEventId,
          eventName: opts.eventName || res.quote?.eventName || "",
          marketId: opts.marketId || res.quote?.marketId || "",
          runnerId: opts.runnerId || res.quote?.runnerId || "",
          operationId: opts.operationId || "",
          candidateId: opts.candidateId || "",
          liveScore: opts.liveScore || "",
          entryTotal: opts.entryTotal,
          stopAtTotal: opts.stopAtTotal,
          fromTips3x3: !!opts.fromTips3x3,
          placeMode: resolved.mode,
          profitPct: 1,
          offerId: fill.offerId || res.offerId || "",
          layMatched: false,
        });
        const m = tradeMath();
        const backStake =
          m && pos?.backTarget && pos.layStake > 0
            ? m.greenBackStake(pos.layStake, pos.layOdds, pos.backTarget)
            : null;
        log(
          `LAY FIXO · odd ${filledLay} · stake ${pos?.layStake} · resp R$ ${pos?.liability} → Back ${
            pos?.backTarget ?? "—"
          } · stakeBack ~${backStake ?? "?"} · lucro ${STATE.profitPct}% · aguardando casar`,
        );
        setStatusNote(
          pos?.backTarget
            ? `LAY ENVIADO ${filledLay} · aguardando casar → Back ≥ ${pos.backTarget}`
            : `LAY ENVIADO ${filledLay} · aguardando casar · meta impossível`,
        );
        flashHud();
        // Re-sincroniza fill; Back SÓ depois do Lay casar (watchAndReoffer)
        window.setTimeout(() => {
          void refreshOpenPositionFromMarket();
        }, 1200);
        if (!pos?.backTarget) {
          log(`Auto BACK desligado · Lay ${filledLay} sem alvo Back p/ meta ${STATE.profitPct}%`);
        } else {
          log(`Aguardando Lay casar antes do Back (alvo ≥ ${pos.backTarget})`);
        }
      } else {
        // Hold: não chama clearOpenPosition — poderia apagar green no storage (outra aba).
        if (STATE.openPosition && isGreenPosition(STATE.openPosition)) {
          log(
            `API OK · hold ${score} @ ${filledLay} · stake ${res.stake} (green 3x3 intacto)`,
          );
        } else {
          log(`API OK · odd ${filledLay} · stake ${res.stake} (resp ${amount})`);
        }
        setStatusNote(`LAY HOLD ${filledLay} · ${score}`);
      }

      return {
        ok: true,
        slip: {
          match: opts.eventName || res.quote?.eventName || "Ordem API",
          selection:
            flow === "lay_back"
              ? `Lay ${score} @ ${filledLay} → Back ${STATE.openPosition?.backTarget ?? "—"}`
              : `Lay ${score} (API)`,
          odd: String(filledLay || ""),
          stake: amount,
          side: "Lay",
          log: STATE.lastLog,
          api: true,
        },
        log: STATE.lastLog,
        api: res,
      };
    }

    const errMsg = res?.error || "Falha na API /offers";
    const noFunds = /insufficient|sem\s*saldo|not\s*enough|available[-_]?to[-_]?bet|fund/i.test(
      errMsg,
    );
    STATE.lastApiError = errMsg;
    setStatusNote(noFunds ? "SEM SALDO" : "ERRO");
    log(`${noFunds ? "SEM SALDO" : "ERRO API"} · ${errMsg}`);
    if (noFunds) {
      // Força releitura do disponível após rejeição da bolsa.
      void refreshBalance(true);
      notifyNoFundsPause(errMsg);
    }
    return {
      ok: false,
      error: errMsg,
      insufficientBalance: noFunds,
      slip: {
        match: opts.eventName || res?.quote?.eventName || "API",
        selection: `Lay ${score}`,
        odd: res?.quote?.odds != null ? String(res.quote.odds) : STATE.lastApiOdd,
        stake: amount,
        side: "Lay",
        log: errMsg,
      },
      api: res,
    };
  }


  async function placeBackExit(force = false, opts = {}) {
    // Garante stake/resp reais do mercado antes de montar o Back
    await refreshOpenPositionFromMarket();
    const pos = STATE.openPosition;
    const m = tradeMath();
    if (!pos || !m) {
      return { ok: false, error: "Sem posição lay aberta para saída back" };
    }

    // Regra dura: nunca Back sem Lay correspondido
    const layOk = await ensureLayMatched(pos);
    if (!layOk) {
      setStatusNote("AGUARDANDO LAY CASAR");
      return {
        ok: false,
        error: "Lay ainda não correspondido · Back bloqueado",
        waiting: true,
        awaitingLay: true,
      };
    }

    const score = pos.score || STATE.targetScore || "3-3";

    // Dupla checagem: se Lay ainda está OPEN no book, aborta saída.
    try {
      const pack = await remoteApiOffers();
      if (pack?.ok) {
        const stillOpen = (pack.offers || []).find((o) => {
          if (String(o.side || "").toLowerCase() !== "lay") return false;
          if (classifyLocal(o) !== "open") return false;
          if (
            pos.eventId &&
            o.eventId &&
            String(o.eventId) !== String(pos.eventId)
          ) {
            return false;
          }
          if (pos.offerId) {
            const oid = String(o.id || o.offerId || o.betId || "");
            if (oid && oid === String(pos.offerId)) return true;
          }
          const entry = Number(pos.layOdds);
          if (
            entry > 1.01 &&
            o.odds != null &&
            Math.abs(Number(o.odds) - entry) <= 0.5
          ) {
            return true;
          }
          return false;
        });
        if (stillOpen) {
          pos.layMatched = false;
          persistOpenPosition();
          setStatusNote("AGUARDANDO LAY CASAR");
          return {
            ok: false,
            error: "Lay ainda unmatched no book · Back bloqueado",
            waiting: true,
            awaitingLay: true,
          };
        }
      }
    } catch {
      /* segue com ensureLayMatched */
    }

    const atMarket = opts.atMarket === true;
    const allowNegativePnl = opts.allowNegativePnl === true;
    // Só o alvo derivado DESTA entrada — nunca STATE.backTargetOdds residual
    const backTarget = Number(pos.backTarget);
    if (!atMarket && (!Number.isFinite(backTarget) || backTarget <= 1.01)) {
      return {
        ok: false,
        error: `Sem alvo Back válido p/ Lay ${pos.layOdds} @ ${pos.profitPct || STATE.profitPct}%`,
      };
    }

    const layOdds = Number(pos.layOdds);
    let layStake = Number(pos.layStake);
    const liability = Number(pos.liability);
    if (!(layStake > 0) && liability > 0 && layOdds > 1.01) {
      layStake = Math.round((liability / (layOdds - 1)) * 100) / 100;
      pos.layStake = layStake;
    }
    if (!(layStake > 0) || !(layOdds > 1.01)) {
      return {
        ok: false,
        error: `Fill Lay inválido (stake ${layStake} · odd ${layOdds} · resp ${liability})`,
      };
    }

    const marketOdds = Number(opts.marketOdds);
    // atMarket: sai na cotação atual (não no alvo). Auto: só ≥ alvo. force: pode usar alvo.
    let placeOdds = atMarket ? null : backTarget;
    if (Number.isFinite(marketOdds) && marketOdds > 1.01) {
      placeOdds = marketOdds;
    } else if (atMarket) {
      return { ok: false, error: "sem cotação Back atual para encerrar" };
    } else if (!force) {
      return { ok: false, error: "aguardando cotação no alvo", waiting: true };
    }

    if (!atMarket && !force && placeOdds + 0.011 < backTarget) {
      return { ok: false, error: "cotação ainda abaixo do alvo", waiting: true };
    }

    // Saída NUNCA na odd de entrada (Lay) — só odd de saída (≥ alvo, salvo atMarket).
    if (!atMarket && Number.isFinite(backTarget) && placeOdds + 0.011 < backTarget) {
      return {
        ok: false,
        error: `Back ${placeOdds} < alvo saída ${backTarget}`,
        waiting: true,
      };
    }
    if (
      !atMarket &&
      Number.isFinite(layOdds) &&
      Math.abs(Number(placeOdds) - layOdds) < 0.011
    ) {
      return {
        ok: false,
        error: `Recusou Back @ ${placeOdds} (= odd de entrada Lay) · use alvo ≥ ${backTarget || "?"}`,
      };
    }

    // A saída preventiva por gol adverso pode realizar prejuízo para limitar a
    // exposição. O caminho normal continua recusando Back abaixo do Lay.
    if (!allowNegativePnl && !(placeOdds > layOdds + 0.011)) {
      return {
        ok: false,
        error: `Back ${placeOdds} ≤ Lay ${layOdds} · saída daria prejuízo`,
      };
    }

    const overrideStake = Number(opts.backStakeOverride);
    const backStake =
      Number.isFinite(overrideStake) && overrideStake > 0
        ? Math.round(overrideStake * 100) / 100
        : m.greenBackStake(layStake, layOdds, placeOdds);
    if (backStake == null || backStake < 0.01) {
      return { ok: false, error: `Stake back inválida (${backStake})` };
    }

    const expectedProfitOverride = Number(opts.expectedProfitOverride);
    const expectedProfit = Number.isFinite(expectedProfitOverride)
      ? Math.round(expectedProfitOverride * 100) / 100
      : m.greenProfit(layStake, layOdds, placeOdds);
    if (!allowNegativePnl && expectedProfit != null && expectedProfit < -0.009) {
      return {
        ok: false,
        error: `Green negativo ~R$ ${expectedProfit} · Back ${placeOdds} / Lay ${layOdds}`,
      };
    }

    if (!force && !atMarket) {
      if (hasTrackedBack(score) || pos.backProposed) {
        return { ok: false, error: "BACK já enviado · sem duplicar" };
      }
      if (
        isRecentDuplicateProposal(
          "back",
          score,
          placeOdds,
          backStake,
          pos.eventId || STATE.lastEventId,
        )
      ) {
        pos.backProposed = true;
        return { ok: false, error: "BACK duplicado em sequência · bloqueado" };
      }
    }

    const viaLay = opts.viaLayBook === true;
    log(
      atMarket
        ? `ENCERRAR MANUAL · ${score} · Back mercado ${placeOdds} (alvo era ${backTarget || "—"}) · stake R$ ${backStake}`
        : force
          ? `API BACK · ${score} · stake R$ ${backStake} · odd ${placeOdds} · base Lay stake ${layStake} resp ${liability}`
          : viaLay
            ? `API BACK via Lay · propõe x${placeOdds} (alvo ${backTarget}) · fica à venda no Lay · stake R$ ${backStake} (resp R$ ${liability})…`
            : `API BACK saída · cotação ${placeOdds} ≥ alvo ${backTarget} · stake R$ ${backStake} (Lay resp R$ ${liability})…`,
    );
    STATE.lastApiError = "";
    setStatusNote(
      atMarket
        ? "ENCERRANDO…"
        : force
          ? "API BACK…"
          : viaLay
            ? "PROPOE BACK · VIA LAY…"
            : "SAINDO BACK…",
    );
    pos.backProposed = true;

    // Lado fixo "back" — nunca herdar STATE.betSide=lay da entrada.
    const prevBetSide = STATE.betSide;
    STATE.betSide = "back";
    let res;
    try {
      res = await remoteApiPlace(String(backStake), "back", score, {
        odds: placeOdds,
        eventId: pos.eventId || STATE.lastEventId,
        marketId: pos.marketId || undefined,
        runnerId: pos.runnerId || undefined,
        operationId: pos.operationId || undefined,
        eventName: pos.eventName || "",
        minute: STATE.lastSignalMinute,
        expectedProfit,
      });
    } finally {
      STATE.betSide = prevBetSide || "lay";
    }
    if (res?.ok && String(res.side || "back").toLowerCase() !== "back") {
      const errMsg = `API devolveu side=${res.side} em vez de back · odd ${res.odds || placeOdds}`;
      STATE.lastApiError = errMsg;
      pos.backProposed = false;
      log(`ERRO BACK · ${errMsg}`);
      return { ok: false, error: errMsg, api: res };
    }
    if (res?.ok) {
      armEntryTrigger();
      trackOfferFromPlace(res, {
        side: "back",
        score,
        amount: String(backStake),
        odds: placeOdds,
        event: pos.eventName || "",
        operationId: pos.operationId || "",
        note:
          opts.reason === "adverse-goal"
            ? "saída forçada · gol adverso"
            : atMarket
              ? "encerrar manual (mercado)"
              : force
                ? "manual"
                : "saída no alvo",
      });
      const backEntry = (STATE.trackedOffers || []).find((t) => t.key === `back-${score}`);
      if (backEntry && !(Number(backEntry.stake) > 0)) {
        backEntry.stake = Number(res.stake || backStake);
        backEntry.amount = String(backStake);
        persistTrackedOffers();
      }
      const profit = expectedProfit;
      STATE.lastApiError = "";
      log(
        `BACK OK · odd ${res.odds || placeOdds} · stake ${res.stake} · lucro ~R$ ${profit ?? "?"} (${pos.profitPct}%) · Lay resp R$ ${liability} · aguardando casar`,
      );
      // Atualiza o último histórico de place Back com o lucro estimado
      const lastBackHist = (STATE.sessionHistory || []).find(
        (h) =>
          String(h.side) === "back" &&
          (h.score || "") === score &&
          /proposto|recolocado/i.test(String(h.status || "")),
      );
      if (lastBackHist && profit != null) {
        lastBackHist.profit = Math.round(Number(profit) * 100) / 100;
        lastBackHist.note = `saída · lucro est. R$ ${money(profit)}`;
        persistSessionHistory();
        paintHistory();
      }
      setStatusNote(`BACK ENVIADO · ${res.odds || placeOdds} · aguardando casar`);
      reportOperation("back-sent", {
        eventId: pos.eventId,
        score,
        layOdds: Number(pos.layOdds),
        odds: Number(res.odds || placeOdds),
        stake: Number(res.stake || backStake),
        entryStake: Number(pos.layStake),
        liability: Number(pos.liability),
        profit,
        expectedProfit: profit,
        execStatus: "placed",
      });
      // Mantém openPosition até o Back casar (watchAndReoffer confirma GREEN)
      STATE.tradePhase = "await_back";
      pos.backProposed = true;
      if (opts.reason === "adverse-goal") {
        pos.adverseStopPending = true;
        pos.adverseStopReason = "adverse-goal";
        pos.adverseStopState = "awaiting-fill";
      }
      persistOpenPosition();
      upsertActiveTrade({
        phase: "awaiting_back",
        layMatched: true,
        backProposed: true,
        score: pos.score,
        layOdds: pos.layOdds,
        offerId: pos.offerId || "",
        eventId: pos.eventId || "",
        backTarget: pos.backTarget,
      });
      flashHud();
      return {
        ok: true,
        slip: {
          match: pos.eventName || "Back saída",
          selection: `Lay ${layOdds} → Back ${res.odds || placeOdds}`,
          odd: String(res.odds || placeOdds),
          stake: String(backStake),
          side: "Back",
          log: STATE.lastLog,
          api: true,
        },
        log: STATE.lastLog,
        api: res,
      };
    }

    const errMsg = res?.error || "Falha no BACK";
    STATE.lastApiError = errMsg;
    pos.backProposed = false;
    log(`ERRO BACK · ${errMsg}`);
    return { ok: false, error: errMsg, api: res };
  }

  /**
   * Atualiza Lay/Back "proposto" no histórico para "cancelada".
   * Evita inventar um BACK fantasma com a odd-alvo e stake "—".
   */
  function markSessionHistoryCancelled({ score, eventId, layMatchedLeft, pos }) {
    const rows = STATE.sessionHistory || [];
    let updated = 0;
    for (const r of rows) {
      if (!r) continue;
      if (eventId && r.eventId && String(r.eventId) !== String(eventId)) continue;
      if ((r.score || "") !== score) continue;
      const side = String(r.side || "").toLowerCase();
      const waiting = /proposto|recolocado|open|enviado/i.test(String(r.status || ""));
      if (!waiting) continue;
      if (layMatchedLeft && side === "lay") continue;
      r.status = "cancelada";
      r.note = layMatchedLeft
        ? "saída abandonada · Lay casado no book"
        : "operação aguardando cancelada";
      updated += 1;
    }
    if (updated) {
      persistSessionHistory();
      paintHistory();
      return;
    }
    pushSessionHistory({
      type: "cancelled",
      side: layMatchedLeft ? "back" : "lay",
      score,
      status: "cancelada",
      eventId: eventId || "",
      event: (pos && pos.eventName) || STATE.lastEventName || "",
      odds: layMatchedLeft ? pos?.backTarget : pos?.layOdds,
      stake: layMatchedLeft ? null : pos?.layStake,
      amount: layMatchedLeft ? "" : String(pos?.liability || ""),
      offerId: pos?.offerId || "",
      note: layMatchedLeft
        ? "saída abandonada · Lay casado no book"
        : "operação aguardando cancelada",
    });
  }

  /**
   * Cancela a operação aguardando: remove ofertas unmatched no book,
   * para auto-Back e libera a extensão. Lay já casado permanece no exchange.
   * Se a API recusar, mantém a posição — não deixa Lay vivo com HUD "cancelada".
   */
  async function cancelWaitingOperation() {
    const pos = STATE.openPosition;
    if (!pos && !STATE.entryInflight) {
      return { ok: false, error: "Nenhuma operação aguardando" };
    }

    const score = (pos && pos.score) || STATE.targetScore || "3-3";
    const eventId = String((pos && pos.eventId) || STATE.lastEventId || "");
    const related = (STATE.trackedOffers || []).filter((t) => {
      if ((t.score || "") !== score) return false;
      if (eventId && t.eventId && String(t.eventId) !== eventId) return false;
      if (t.lastStatus === "matched") return false;
      return t.side === "lay" || t.side === "back";
    });
    const operationId = String(
      (pos && pos.operationId) ||
        related.find((t) => t.operationId)?.operationId ||
        "",
    );
    const cancelCtx = {
      operationId,
      eventId,
      eventName: (pos && pos.eventName) || STATE.lastEventName || "",
      marketId: (pos && pos.marketId) || "",
      score,
    };
    setStatusNote("CANCELANDO…");

    // Impede recolocar / auto-back enquanto cancela
    disarmEntryTrigger();
    STATE.entryInflight = false;

    // Lay casado não cancela; só unmatched (e Back aberto no alvo).
    let cancelIds = [
      ...new Set(
        [
          pos && pos.layMatched !== true ? pos.offerId : "",
          ...related.map((t) => t.offerId),
        ].filter(Boolean),
      ),
    ];

    async function requestCancel(ids) {
      if (!ids.length) return { ok: true, skipped: true };
      log(`Cancelar operação · ofertas ${ids.join(",")}`);
      return (
        (await remoteApiCancel(ids, cancelCtx)) || {
          ok: false,
          error: "falha",
        }
      );
    }

    let cancelRes = await requestCancel(cancelIds);
    if (!cancelRes?.ok && cancelIds.length) {
      const errMsg = String(cancelRes?.error || "Falha ao cancelar");
      STATE.lastApiError = errMsg;
      setStatusNote("ERRO CANCELAR");
      log(`Cancelar operação · API: ${errMsg}`);
      return { ok: false, error: errMsg, api: cancelRes };
    }

    if (!cancelIds.length) {
      // Sem id tracked: tenta achar Back/Lay abertos no book
      try {
        const pack = await remoteApiOffers();
        if (pack?.ok) {
          const opens = (pack.offers || []).filter((o) => {
            if (classifyLocal(o) !== "open") return false;
            const side = String(o.side || o["bet-side"] || "").toLowerCase();
            if (side !== "lay" && side !== "back") return false;
            if (eventId && o.eventId && String(o.eventId) !== eventId) return false;
            return true;
          });
          const ids = opens.map((o) => o.id || o.offerId).filter(Boolean);
          if (ids.length) {
            cancelIds = ids;
            cancelRes = await requestCancel(ids);
            if (!cancelRes?.ok) {
              const errMsg = String(cancelRes?.error || "Falha ao cancelar");
              STATE.lastApiError = errMsg;
              setStatusNote("ERRO CANCELAR");
              log(`Cancelar operação · book: ${errMsg}`);
              return { ok: false, error: errMsg, api: cancelRes };
            }
          }
        }
      } catch {
        /* ignore */
      }
    }

    STATE.lastApiError = "";
    STATE.trackedOffers = (STATE.trackedOffers || []).filter((t) => {
      if ((t.score || "") !== score) return true;
      if (eventId && t.eventId && String(t.eventId) !== eventId) return true;
      if (t.lastStatus === "matched" && t.side === "lay") {
        // Mantém histórico do Lay casado, mas marca abandono da saída
        t.abandon = true;
        return true;
      }
      t.abandon = true;
      return false;
    });
    persistTrackedOffers();

    const layMatchedLeft = !!(pos && pos.layMatched);
    try {
      markSessionHistoryCancelled({ score, eventId, layMatchedLeft, pos });
    } catch {
      /* ignore */
    }

    reportOperation("cancelled", {
      eventId: eventId || pos?.eventId,
      score,
      layOdds: Number(pos?.layOdds),
      stake: Number(pos?.layStake),
      liability: Number(pos?.liability),
      execStatus: layMatchedLeft ? "placed" : "failed",
      message: layMatchedLeft
        ? "saída cancelada · Lay casado segue no book"
        : "operação cancelada antes de casar",
    });
    clearOpenPosition(
      layMatchedLeft
        ? "cancelada · Lay casado permanece no exchange (sem saída auto)"
        : "cancelada pelo usuário",
    );
    setStatusNote(layMatchedLeft ? "CANCELADA · LAY NO BOOK" : "CANCELADA");
    paintHud();
    updateBackButton();

    return {
      ok: true,
      cancelledOffers: cancelIds.length,
      layMatchedLeft,
      api: cancelRes,
    };
  }

  /**
   * Encerra o trade no Back da cotação atual (não no alvo %).
   * Cancela Back aberto no alvo, se houver, e recoloca no mercado.
   */
  async function closeTradeAtMarket() {
    const pos = STATE.openPosition;
    if (!pos) return { ok: false, error: "Sem operação aberta" };

    const score = pos.score || STATE.targetScore || "3-3";
    setStatusNote("ENCERRANDO…");

    // Cancela Back unmatched no alvo para não ficar com 2 saídas.
    const openBacks = (STATE.trackedOffers || []).filter(
      (t) =>
        t.side === "back" &&
        (t.score || "") === score &&
        t.lastStatus !== "matched" &&
        !t.abandon,
    );
    const cancelIds = openBacks.map((t) => t.offerId).filter(Boolean);
    if (cancelIds.length) {
      log(`Encerrar manual · cancelando Back alvo ${cancelIds.join(",")}`);
      await remoteApiCancel(cancelIds);
      for (const t of openBacks) t.abandon = true;
      STATE.trackedOffers = (STATE.trackedOffers || []).filter((t) => !t.abandon);
      persistTrackedOffers();
      pos.backProposed = false;
      persistOpenPosition();
    }

    const q = await remoteApiQuote(score, {
      eventId: pos.eventId || STATE.lastEventId || undefined,
    });
    const marketBack = Number(q?.backOdds);
    if (!(Number.isFinite(marketBack) && marketBack > 1.01)) {
      const err = q?.error || "Sem cotação Back atual";
      setStatusNote("SEM COTAÇÃO");
      log(`Encerrar manual · ${err}`);
      return { ok: false, error: err };
    }

    if (ui?.odd) ui.odd.textContent = `x${formatHudOdd(marketBack)}`;

    const res = await placeBackExit(true, {
      atMarket: true,
      marketOdds: marketBack,
    });
    return res;
  }

  function offerMatchedStake(offer) {
    const explicit = Number(offer?.sizeMatched);
    if (Number.isFinite(explicit) && explicit > 0) return explicit;
    const stake = Number(offer?.stake);
    const remaining = Number(offer?.remaining);
    if (Number.isFinite(stake) && stake > 0 && Number.isFinite(remaining)) {
      return Math.max(0, stake - Math.max(0, remaining));
    }
    return classifyLocal(offer) === "matched" && stake > 0 ? stake : 0;
  }

  function offerBelongsToPosition(offer, pos) {
    if (!offer || !pos) return false;
    if (pos.eventId && offer.eventId && String(offer.eventId) !== String(pos.eventId)) {
      return false;
    }
    if (pos.marketId && offer.marketId && String(offer.marketId) !== String(pos.marketId)) {
      return false;
    }
    if (pos.runnerId && offer.runnerId && String(offer.runnerId) !== String(pos.runnerId)) {
      return false;
    }
    return true;
  }

  function mergePositionOffers(...groups) {
    const byId = new Map();
    let anonymous = 0;
    for (const offer of groups.flat()) {
      if (!offer) continue;
      const id = String(offer.id || offer.offerId || "") || `anon-${anonymous++}`;
      const current = byId.get(id);
      if (!current || offerMatchedStake(offer) >= offerMatchedStake(current)) {
        byId.set(id, offer);
      }
    }
    return [...byId.values()];
  }

  function aggregateMatchedSide(offers, side, pos) {
    let stake = 0;
    let weighted = 0;
    let liability = 0;
    for (const offer of offers) {
      if (String(offer?.side || "").toLowerCase() !== side) continue;
      if (!offerBelongsToPosition(offer, pos)) continue;
      const fillStake = offerMatchedStake(offer);
      const odds = Number(offer?.matchedOdds || offer?.odds);
      if (!(fillStake > 0) || !(odds > 1.01)) continue;
      stake += fillStake;
      weighted += fillStake * odds;
      if (side === "lay") liability += fillStake * (odds - 1);
    }
    return {
      stake: Math.round(stake * 100) / 100,
      weighted,
      liability: Math.round(liability * 100) / 100,
      averageOdds: stake > 0 ? weighted / stake : null,
    };
  }

  /**
   * Confirma o mesmo placar duas vezes antes de armar o stop. Para Over X.5,
   * o stop preventivo ocorre em floor(X.5), um gol antes da liquidação.
   */
  function registerOverAdverseScore(raw, source = "tips3x3") {
    const pos = STATE.openPosition;
    const line = Number(pos?.overLine ?? overLineFromScore(pos?.score));
    if (!pos || !Number.isFinite(line)) return false;
    const score = parseScoreParts(raw);
    if (!score) return false;
    if (STATE.liveScore && !isScoreProgressionOk(STATE.liveScore, score)) return false;
    setLiveScore(score, { paint: true });

    const total = score.home + score.away;
    const stopAt = Number.isFinite(Number(pos.stopAtTotal))
      ? Number(pos.stopAtTotal)
      : tradeMath()?.overStopAtTotal?.(line) ?? Math.floor(line);
    pos.stopAtTotal = stopAt;
    pos.goalLimit = Math.ceil(line);
    if (total < stopAt) {
      pos.adverseScoreConfirm = null;
      persistOpenPosition();
      return false;
    }
    if (pos.adverseStopPending || pos.adverseStopState === "awaiting-fill") return true;

    const now = Date.now();
    const previous = pos.adverseScoreConfirm;
    if (!previous || previous.label !== score.label) {
      pos.adverseScoreConfirm = { label: score.label, total, count: 1, at: now, source };
      setStatusNote(`GOL LIMITE ${total}/${stopAt} · confirmando 1/2`);
      persistOpenPosition();
      return false;
    }
    if (now - Number(previous.at || 0) < 1000) return false;
    previous.count = Number(previous.count || 1) + 1;
    previous.at = now;
    if (previous.count < 2) {
      persistOpenPosition();
      return false;
    }

    pos.adverseStopPending = true;
    pos.adverseStopReason = "adverse-goal";
    pos.adverseStopState = "waiting-market";
    pos.adverseStopTotal = total;
    pos.adverseStopScore = score.label;
    persistOpenPosition();
    setStatusNote(`SAÍDA FORÇADA · gol ${total}/${pos.goalLimit} · aguardando mercado`);
    log(`STOP OVER · ${pos.score} · placar ${score.label} · total ${total} atingiu ${stopAt}`);
    playSoundAlert("exit");
    return true;
  }

  /** Cancela sobras e neutraliza somente a exposição Lay realmente casada. */
  async function tryForcedOverExit() {
    const pos = STATE.openPosition;
    if (!pos?.adverseStopPending || pos.adverseStopState === "awaiting-fill") return null;
    if (!isOverSelection(pos.score)) return null;
    if (pos.adverseStopBusy) return null;
    pos.adverseStopBusy = true;
    pos.adverseStopState = "reconciling";
    persistOpenPosition();

    try {
      const beforePack = await remoteApiOffers();
      const before = beforePack?.ok ? beforePack.offers || [] : [];
      const relatedOpen = before.filter(
        (offer) =>
          offerBelongsToPosition(offer, pos) &&
          ["lay", "back"].includes(String(offer.side || "").toLowerCase()) &&
          classifyLocal(offer) === "open",
      );
      const cancelIds = relatedOpen.map((offer) => offer.id || offer.offerId).filter(Boolean);
      if (cancelIds.length) {
        pos.adverseStopState = "cancelling";
        persistOpenPosition();
        await remoteApiCancel([...new Set(cancelIds)]);
      }

      await new Promise((resolve) => setTimeout(resolve, 250));
      const afterPack = await remoteApiOffers();
      const after = afterPack?.ok ? afterPack.offers || [] : [];
      const offers = mergePositionOffers(before, after);
      const lay = aggregateMatchedSide(offers, "lay", pos);
      const back = aggregateMatchedSide(offers, "back", pos);

      if (lay.stake > 0 && lay.averageOdds > 1.01) {
        pos.layStake = lay.stake;
        pos.layOdds = lay.averageOdds;
        pos.liability = lay.liability;
        pos.layMatched = true;
      }
      pos.matchedBackStake = back.stake;
      pos.matchedBackWeighted = back.weighted;
      pos.backProposed = false;
      STATE.trackedOffers = (STATE.trackedOffers || []).filter((tracked) => {
        if (tracked.side !== "back") return true;
        if ((tracked.score || "") !== (pos.score || "")) return true;
        if (pos.eventId && tracked.eventId && String(tracked.eventId) !== String(pos.eventId)) {
          return true;
        }
        return false;
      });
      persistTrackedOffers();
      persistOpenPosition();

      if (!(Number(pos.layStake) > 0) || pos.layMatched !== true) {
        clearOpenPosition("stop preventivo · Lay não casou");
        setStatusNote("STOP · SEM EXPOSIÇÃO");
        return { ok: true, noExposure: true };
      }

      const quote = await remoteApiQuote(pos.score, {
        eventId: pos.eventId || STATE.lastEventId || undefined,
      });
      const backOdds = Number(quote?.backOdds);
      if (!(backOdds > 1.01)) {
        pos.adverseStopState = "waiting-market";
        persistOpenPosition();
        setStatusNote("SAÍDA FORÇADA · mercado suspenso");
        return { ok: false, waiting: true, error: quote?.error || "mercado suspenso" };
      }

      const layWeighted = Number(pos.layStake) * Number(pos.layOdds);
      const residualRounded =
        tradeMath()?.residualBackStake?.(
          layWeighted,
          Number(pos.matchedBackWeighted || 0),
          backOdds,
        ) ??
        Math.round(
          (Math.max(0, layWeighted - Number(pos.matchedBackWeighted || 0)) /
            backOdds) *
            100,
        ) /
          100;
      if (residualRounded < 0.01) {
        const realized = Number(pos.layStake) - Number(pos.matchedBackStake || 0);
        reportOperation("forced-exit", {
          eventId: pos.eventId,
          score: pos.score,
          layOdds: Number(pos.layOdds),
          stake: Number(pos.layStake),
          liability: Number(pos.liability),
          profit: realized,
          message: "saída forçada por gol adverso · exposição já neutralizada",
        });
        clearOpenPosition("saída forçada · exposição neutralizada");
        return { ok: true, alreadyHedged: true };
      }

      const expectedProfit =
        Number(pos.layStake) - (Number(pos.matchedBackStake || 0) + residualRounded);
      pos.adverseStopState = "placing";
      persistOpenPosition();
      const result = await placeBackExit(true, {
        atMarket: true,
        marketOdds: backOdds,
        allowNegativePnl: true,
        backStakeOverride: residualRounded,
        expectedProfitOverride: expectedProfit,
        reason: "adverse-goal",
      });
      if (!result?.ok && STATE.openPosition) {
        STATE.openPosition.adverseStopState = "waiting-market";
        STATE.openPosition.backProposed = false;
        persistOpenPosition();
      }
      return result;
    } finally {
      if (STATE.openPosition) {
        STATE.openPosition.adverseStopBusy = false;
        persistOpenPosition();
      }
    }
  }

  /**
   * Saída Back com Lay casado:
   * 1) take-back — book Back já ≥ alvo (casa na hora)
   * 2) via-lay — cotação Lay ≥ alvo → propõe Back nessa odd (fica à venda no Lay)
   * 3) limit-target — propõe Back @ alvo mesmo sem o Back do book ter chegado
   *    (ordem fica disponível no lado Lay e costuma casar antes de “comprar” no Back)
   */
  function resolveBackExitPlaceOdds(pos, target, quote) {
    const entryLay = Number(pos?.layOdds);
    const marketBack = Number(quote?.backOdds);
    const marketLay = Number(quote?.odds);
    const hasBack = Number.isFinite(marketBack) && marketBack > 1.01;
    const hasLay = Number.isFinite(marketLay) && marketLay > 1.01;

    if (
      hasBack &&
      marketBack + 0.011 >= target &&
      marketBack > entryLay + 0.011
    ) {
      return { placeOdds: marketBack, mode: "take-back", marketBack, marketLay };
    }

    if (
      hasLay &&
      marketLay + 0.011 >= target &&
      marketLay > entryLay + 0.011
    ) {
      return { placeOdds: marketLay, mode: "via-lay", marketBack, marketLay };
    }

    if (target > entryLay + 0.011 && (hasBack || hasLay)) {
      return { placeOdds: target, mode: "limit-target", marketBack, marketLay };
    }

    return { placeOdds: null, mode: "wait", marketBack, marketLay };
  }

  let _backBusy = false;
  async function tryAutoBack() {
    // Lock imediato (antes de qualquer await) — evita corrida do setInterval 2s
    if (_backBusy) return;
    _backBusy = true;
    try {
      if (STATE.flowMode === "lay") return;
      if (STATE.autoBack === false) return;

      if (!STATE.openPosition) {
        recoverPendingExitFromHistory();
      }
      if (!STATE.openPosition) return;

      // Posição aberta já é o gatilho — não depende de entryTriggered pós-reload
      if (!STATE.entryTriggered) armEntryTrigger();

      await refreshOpenPositionFromMarket();
      if (!STATE.openPosition) return;

      // O stop por gol adverso sempre precede a busca do alvo normal.
      if (STATE.openPosition.adverseStopPending) {
        await tryForcedOverExit();
        return;
      }

      // Sem Lay casado → não tenta Back (mesmo com cotação no alvo)
      const layOk = await ensureLayMatched(STATE.openPosition);
      if (!layOk) {
        setStatusNote(
          STATE.openPosition.backTarget
            ? `AGUARDANDO LAY CASAR · depois Back ≥ ${STATE.openPosition.backTarget}`
            : "AGUARDANDO LAY CASAR",
        );
        return;
      }

      const pos = STATE.openPosition;
      const score = pos.score || STATE.targetScore || "3-3";
      if (hasTrackedBack(score)) return;

      // Apenas alvo desta posição — NUNCA residual 50→98 de outra config
      let target = Number(pos.backTarget);
      if (!(target > 1.01)) {
        const retry = Number(calcBackTarget(pos.layOdds, pos.profitPct || STATE.profitPct));
        if (retry > Number(pos.layOdds) + 0.011) {
          pos.backTarget = retry;
          STATE.backTargetOdds = String(retry);
          persistOpenPosition();
          target = retry;
        } else {
          const maxLay = maxLayForMeta(pos.profitPct || STATE.profitPct);
          log(
            `Auto BACK parado · Lay ${pos.layOdds} sem meta ${pos.profitPct || STATE.profitPct}% válida (máx Lay ~${maxLay ?? "?"})`,
          );
          setStatusNote(`LAY ALTO · meta impossível @ ${pos.layOdds}`);
          return;
        }
      }

      if (!(target > Number(pos.layOdds) + 0.011)) {
        log(`Auto BACK parado · alvo Back ${target} ≤ Lay ${pos.layOdds}`);
        return;
      }

      // Já propôs e ainda rastreia — deixa o watch cuidar
      if (pos.backProposed && hasTrackedBack(score)) return;
      if (pos.backProposed) {
        // Sem oferta tracked: libera para tentar de novo se Back sumiu
        const trackedBack = (STATE.trackedOffers || []).find(
          (t) => t.key === `back-${score}`,
        );
        if (trackedBack && trackedBack.lastStatus === "open") return;
        pos.backProposed = false;
        persistOpenPosition();
      }

      STATE.tradePhase = "await_back";

      const q = await remoteApiQuote(score, {
        eventId: pos.eventId || STATE.lastEventId || undefined,
      });
      applyLiveQuote(q, { allowEventBind: true });
      paintLiveOdds();

      const plan = resolveBackExitPlaceOdds(pos, target, q);
      const layLabel = Number.isFinite(plan.marketLay)
        ? formatHudOdd(plan.marketLay)
        : "—";
      const backLabel = Number.isFinite(plan.marketBack)
        ? formatHudOdd(plan.marketBack)
        : "—";

      // Sem cotação (ex.: intervalo): continua aguardando — NÃO encerra a operação.
      if (plan.mode === "wait" || !(plan.placeOdds > 1.01)) {
        setStatusNote(
          `AGUARDANDO BACK · mercado suspenso · alvo ${target}`,
        );
        return;
      }

      setStatusNote(
        `AGUARDANDO BACK · Lay ${layLabel} · Back ${backLabel} / alvo ${formatHudOdd(target)}`,
      );

      // Anti-duplicata: BACK aberto no MESMO evento/runner
      const pack = await remoteApiOffers();
      if (pack?.ok) {
        const twin = (pack.offers || []).find((o) => {
          if (String(o.side || "").toLowerCase() !== "back") return false;
          if (classifyLocal(o) !== "open") return false;
          if (pos.eventId && o.eventId && String(o.eventId) !== String(pos.eventId)) {
            return false;
          }
          if (pos.runnerId && o.runnerId && String(o.runnerId) !== String(pos.runnerId)) {
            return false;
          }
          return true;
        });
        if (twin) {
          pos.backProposed = true;
          const existing = (STATE.trackedOffers || []).find((t) => t.key === `back-${score}`);
          if (existing) {
            existing.offerId = String(twin.id || existing.offerId || "");
            existing.odds = Number(twin.odds || existing.odds || plan.placeOdds);
            existing.stake = Number(twin.stake || twin.remaining || existing.stake || 0);
            existing.lastStatus = "open";
            existing.missingSince = 0;
            persistTrackedOffers();
          } else {
            STATE.trackedOffers = (STATE.trackedOffers || []).filter((t) => t.key !== `back-${score}`);
            STATE.trackedOffers.push({
              key: `back-${score}`,
              offerId: String(twin.id || ""),
              side: "back",
              odds: Number(twin.odds || plan.placeOdds || 0),
              stake: Number(twin.stake || twin.remaining || 0),
              amount: String(twin.stake || twin.remaining || ""),
              score,
              eventId: String(twin.eventId || pos.eventId || ""),
              eventName: pos.eventName || "",
              marketId: String(twin.marketId || ""),
              runnerId: String(twin.runnerId || ""),
              reoffers: 0,
              placedAt: Date.now(),
              lastStatus: "open",
            });
            persistTrackedOffers();
          }
          persistOpenPosition();
          log(`Auto BACK aguarda casar · já aberto id ${String(twin.id || "").slice(-8)}`);
          setStatusNote(`BACK ABERTO · ${twin.odds || plan.placeOdds} · aguardando casar`);
          return;
        }
      }

      const modeHint =
        plan.mode === "via-lay"
          ? `via Lay ${formatHudOdd(plan.marketLay)}`
          : plan.mode === "limit-target"
            ? `limite alvo ${formatHudOdd(target)} (venda no Lay)`
            : `take Back ${formatHudOdd(plan.placeOdds)}`;
      log(
        `Auto BACK · ${modeHint} · place x${formatHudOdd(plan.placeOdds)} · book Lay ${layLabel} / Back ${backLabel}`,
      );
      const res = await placeBackExit(false, {
        marketOdds: plan.placeOdds,
        viaLayBook: plan.mode === "via-lay" || plan.mode === "limit-target",
      });
      if (res?.ok) {
        await paintSlip(res.slip);
        updateBackButton();
      } else if (res?.waiting) {
        /* ainda aguardando */
      } else if (res?.error && !/já enviado|duplicado/i.test(res.error)) {
        if (isMarketDeadError(res.error) && STATE.openPosition?.layMatched) {
          log(`Auto BACK · mercado morto no FT · ${res.error}`);
          await finalizeTradeOnFullTime({
            eventId: STATE.openPosition.eventId,
            score: STATE.liveScore?.label || "",
            status: "FT",
          });
          return;
        }
        if (STATE.openPosition) STATE.openPosition.backProposed = false;
        log(`Auto BACK pendente: ${res.error}`);
      }
    } finally {
      _backBusy = false;
    }
  }

  function placeBetNowDom() {
    stripUiBarriers();
    acceptOddsChange();

    const slipRoot = findBetslipRoot();
    const slipNow = readSlip();

    const confirm =
      findClickableInRoot(slipRoot, TEXT.confirm, { maxLen: 40 }) || findByText(TEXT.confirm);
    if (confirm && /confirma|continuar|confirme/i.test(textOf(confirm))) {
      realClick(confirm);
    }

    let place =
      findClickableInRoot(slipRoot, TEXT.placeBet, { maxLen: 48 }) ||
      findByText(TEXT.placeBet) ||
      qsAll("button").find((b) => visible(b) && !isOurUi(b) && matchesAny(textOf(b), TEXT.placeBet));

    if (!place) {
      return {
        ok: false,
        error: "Botão Colocar/Submeter não encontrado no bilhete",
        slip: readSlip(),
      };
    }

    if (place.hasAttribute("disabled")) place.removeAttribute("disabled");

    const ok = realClick(place);
    const stamp = `${Date.now()}`.slice(-7);
    log(`Ordem DOM · odd ${slipNow.odd || STATE.lastApiOdd || "?"} · '${textOf(place)}' @ ${stamp}`);

    setTimeout(() => {
      acceptOddsChange();
      const again =
        findClickableInRoot(findBetslipRoot(), TEXT.placeBet, { maxLen: 48 }) ||
        findByText(TEXT.placeBet);
      if (again) realClick(again);
    }, 80);

    return { ok, slip: readSlip(), log: STATE.lastLog };
  }

  async function placeBetNow() {
    // Ordem Lay 3-3: só API — não clica no bilhete Back/0-0 do site
    if (STATE.useApi !== false) {
      const apiRes = await placeBetViaApi();
      if (apiRes.ok) return apiRes;
      log(`API falhou · ${apiRes.error}`);
      return {
        ok: false,
        error: apiRes.error || "Falha na API /offers (sem fallback DOM para não abrir Back)",
        slip: apiRes.slip,
        api: apiRes.api,
      };
    }
    return placeBetNowDom();
  }

  function formatSync(ms) {
    if (ms == null || !Number.isFinite(ms)) return "—";
    return `${(ms / 1000).toFixed(2)}s`;
  }

  /** Mede RTT real com o host da Bolsa (não o tempo local do clique). */
  async function measureSync() {
    const url = `${location.origin}/favicon.ico?_bm=${Date.now()}`;
    const t0 = performance.now();
    try {
      const res = await fetch(url, {
        method: "GET",
        cache: "no-store",
        credentials: "include",
        mode: "same-origin",
      });
      const rtt = performance.now() - t0;
      STATE.syncMs = rtt;

      const dateHdr = res.headers.get("date");
      if (dateHdr) {
        const serverMs = Date.parse(dateHdr);
        if (Number.isFinite(serverMs)) {
          // Offset aprox.: servidor − local (corrige metade do RTT)
          STATE.syncOffsetMs = serverMs + rtt / 2 - Date.now();
        }
      }
      return rtt;
    } catch {
      // Fallback: ping leve via Image (alguns hosts bloqueiam favicon fetch)
      try {
        const t1 = performance.now();
        await new Promise((resolve, reject) => {
          const img = new Image();
          const done = () => resolve();
          img.onload = done;
          img.onerror = done;
          img.src = `${location.origin}/?_bm=${Date.now()}`;
          setTimeout(() => reject(new Error("timeout")), 4000);
        });
        STATE.syncMs = performance.now() - t1;
        return STATE.syncMs;
      } catch {
        STATE.syncMs = null;
        return null;
      }
    }
  }

  function paintSyncStatus(prefix = "SYNC") {
    STATE.statusNote = `${prefix} · ${formatSync(STATE.syncMs)}`;
    paintHud();
  }

  function warmUp() {
    if (!STATE.warmup || !STATE.enabled) return;
    acceptOddsChange();
    stripUiBarriers();
    // Modo API: não reaplicar/logar a cada 1s (apagava a mensagem de ERRO)
    if (STATE.useApi === false) void applySavedStake(false);
    findBetslipRoot()?.dispatchEvent(new Event("mousemove", { bubbles: true }));
  }

  async function persistSettings() {
    await chrome.storage.sync.set({
      enabled: STATE.enabled,
      oddsPolicy: STATE.oddsPolicy,
      warmup: STATE.warmup,
      stripBarriers: STATE.stripBarriers,
      panelVisible: STATE.panelVisible,
      panelPos: STATE.panelPos || null,
      savedStake: STATE.savedStake,
      stakeMode: "percent",
      bankrollPct: resolveStakePct(),
      soundAlerts: STATE.soundAlerts !== false,
      stakePct: resolveStakePct(),
      stakeFixedEr: normalizeFixedErStake(STATE.stakeFixedEr),
      stakeFixedLc: normalizeFixedLcStake(STATE.stakeFixedLc),
      reservedLucroCerto: normalizeReservedLc(STATE.reservedLucroCerto),
      stakePctOver: resolveStakePct(),
      stakePctOver45: resolveStakePct(),
      stakePctQov: resolveStakePct(),
      stakePctLolp: resolveStakePct(),
      autoApplyStake: STATE.autoApplyStake,
      preferredMarket: STATE.preferredMarket,
      enabledMarkets: normalizeEnabledMarkets(STATE.enabledMarkets),
      localOverrides: STATE.localOverrides || {},
      betSide: STATE.betSide || "lay",
      useApi: STATE.useApi !== false,
      flowMode: "lay_back",
      profitPct: 1,
      layTargetOdds: String(STATE.layTargetOdds || "50"),
      autoBack: STATE.autoBack !== false,
      reofferIfCancelled: STATE.reofferIfCancelled !== false,
      maxReoffers: Number(STATE.maxReoffers) || 15,
    });
  }

  async function loadSettings() {
    const data = await chrome.storage.sync.get({
      enabled: false,
      oddsPolicy: "any",
      warmup: true,
      stripBarriers: true,
      panelVisible: true,
      panelPos: null,
      savedStake: "100",
      stakeMode: "percent",
      bankrollPct: 5,
      soundAlerts: true,
      stakePct: 50,
      stakeFixedEr: "500",
      stakeFixedLc: "1001",
      reservedLucroCerto: "1001",
      stakePctOver: 10,
      stakePctOver45: 10,
      stakePctQov: 20,
      stakePctLolp: 5,
      localOverrides: {},
      /** Migração: Lay 3-3 @ 50% banca por defeito. */
      stakePct33DefaultV1: false,
      /** Migração: Lucro certo com stake fixa R$ 1001. */
      stakeFixedLcDefaultV1: false,
      /** Migração: carteira reservada LC. */
      reservedLcDefaultV1: false,
      /** Migração: só Lay 3-3 ativo por defeito (Overs off). */
      markets33OnlyDefaultV1: false,
      autoApplyStake: true,
      preferredMarket: "lay_3_3",
      enabledMarkets: { lay_3_3: true, lay_eventos_raros: true },
      /** Mercados vindos das pills do painel (o HUD só exibe). */
      marketsFromPanel: false,
      /** Migração: foco 3-3 + QOV (remove Overs da UI). */
      marketsQovFocusV1: false,
      /** Migração: adiciona Eventos raros CS. */
      marketsEventosRarosV1: false,
      /** Migração: QOV volta ao automático (o painel envia o sinal). */
      marketsQovAutoV1: false,
      /** Migração: reativa Lay Over 3.5 / 4.5. */
      marketsOver3545V1: false,
      /** Migração: Lucro certo separado de Eventos raros. */
      marketsLucroCertoV1: false,
      /** Migração: liga o Lay Over Limite com Pressão (LOLP). */
      marketsLolpV1: false,
      betSide: "lay",
      useApi: true,
      flowMode: "lay_back",
      profitPct: 1,
      layTargetOdds: "50",
      autoBack: true,
      reofferIfCancelled: true,
      maxReoffers: 15,
    });
    Object.assign(STATE, data);
    STATE.enabledMarkets = normalizeEnabledMarkets(data.enabledMarkets);
    if (!MARKETS[STATE.preferredMarket]) STATE.preferredMarket = "lay_3_3";
    if (!isMarketKeyEnabled(STATE.preferredMarket)) {
      STATE.preferredMarket = firstEnabledMarketKey();
      const def = MARKETS[STATE.preferredMarket];
      if (def?.score && def.score !== "QOV") STATE.targetScore = def.score;
    }
    STATE.flowMode = "lay_back";
    STATE.profitPct = 1;
    STATE.layTargetOdds = String(data.layTargetOdds || "50");
    STATE.autoBack = data.autoBack !== false;
    STATE.reofferIfCancelled = data.reofferIfCancelled !== false;
    STATE.maxReoffers = Number(data.maxReoffers) || 15;
    STATE.stakeMode = data.stakeMode === "fixed" ? "fixed" : "percent";
    const bankrollPctRaw = Number(data.bankrollPct);
    STATE.bankrollPct =
      Number.isFinite(bankrollPctRaw) && bankrollPctRaw >= 1 && bankrollPctRaw <= 100
        ? Math.round(bankrollPctRaw)
        : 5;
    STATE.soundAlerts = data.soundAlerts !== false;
    STATE.stakePct = Number(data.stakePct) > 0 ? Number(data.stakePct) : 50;
    STATE.stakeFixedEr = normalizeFixedErStake(data.stakeFixedEr);
    STATE.stakeFixedLc = normalizeFixedLcStake(data.stakeFixedLc);
    STATE.reservedLucroCerto = normalizeReservedLc(
      data.reservedLucroCerto ?? data.stakeFixedLc,
    );
    STATE.stakePctOver =
      Number(data.stakePctOver) > 0 ? Number(data.stakePctOver) : 10;
    STATE.stakePctOver45 =
      Number(data.stakePctOver45) > 0 ? Number(data.stakePctOver45) : 10;
    STATE.stakePctQov =
      Number(data.stakePctQov) > 0 ? Number(data.stakePctQov) : 20;
    STATE.stakePctLolp =
      Number(data.stakePctLolp) > 0 ? Number(data.stakePctLolp) : 5;
    STATE.localOverrides =
      data.localOverrides && typeof data.localOverrides === "object"
        ? data.localOverrides
        : {};
    lockExtOwnedSettings();

    // Uma vez: Lay 3-3 @ 50% banca + modo %.
    if (!data.stakePct33DefaultV1) {
      STATE.stakeMode = "percent";
      STATE.stakePct = 50;
      if (!(Number(STATE.stakePctOver) > 0)) STATE.stakePctOver = 10;
      void chrome.storage.sync.set({
        stakePct33DefaultV1: true,
        stakeMode: "percent",
        stakePct: 50,
        stakePctOver: Number(STATE.stakePctOver) > 0 ? Number(STATE.stakePctOver) : 10,
      });
    }

    // Uma vez: só mercado 3-3 ativo (Overs desligados por defeito).
    if (!data.markets33OnlyDefaultV1) {
      STATE.enabledMarkets = defaultEnabledMarkets();
      STATE.preferredMarket = "lay_3_3";
      STATE.targetScore = "3-3";
      void chrome.storage.sync.set({
        markets33OnlyDefaultV1: true,
        enabledMarkets: STATE.enabledMarkets,
        preferredMarket: "lay_3_3",
      });
    }

    // Uma vez: foco 3-3 + Lay QOV (Overs fora do produto).
    if (!data.marketsQovFocusV1) {
      STATE.enabledMarkets = {
        ...normalizeEnabledMarkets(STATE.enabledMarkets),
        lay_3_3: true,
      };
      if (
        STATE.preferredMarket === "lay_over_25" ||
        STATE.preferredMarket === "lay_over_35"
      ) {
        STATE.preferredMarket = "lay_3_3";
        STATE.targetScore = "3-3";
      }
      void chrome.storage.sync.set({
        marketsQovFocusV1: true,
        enabledMarkets: STATE.enabledMarkets,
        preferredMarket: STATE.preferredMarket,
      });
    }

    // Flags antigas só para não reexecutar. Hold/LC não entra neste produto.
    if (!data.marketsEventosRarosV1) {
      void chrome.storage.sync.set({ marketsEventosRarosV1: true });
    }
    if (!data.marketsLucroCertoV1) {
      void chrome.storage.sync.set({ marketsLucroCertoV1: true });
    }

    // Uma vez: Lucro certo com stake fixa R$ 1001 (não usa % banca).
    if (!data.stakeFixedLcDefaultV1) {
      STATE.stakeFixedLc = "1001";
      void chrome.storage.sync.set({
        stakeFixedLcDefaultV1: true,
        stakeFixedLc: "1001",
      });
    }

    // Uma vez: carteira reservada LC (= stake fixa por defeito).
    if (!data.reservedLcDefaultV1) {
      STATE.reservedLucroCerto = normalizeFixedLcStake(STATE.stakeFixedLc);
      void chrome.storage.sync.set({
        reservedLcDefaultV1: true,
        reservedLucroCerto: STATE.reservedLucroCerto,
      });
    }

    // Uma vez: QOV volta ao automático (o painel passou a enviar o sinal).
    if (!data.marketsQovAutoV1) {
      STATE.enabledMarkets = {
        ...normalizeEnabledMarkets(STATE.enabledMarkets),
        lay_qov: true,
      };
      void chrome.storage.sync.set({
        marketsQovAutoV1: true,
        enabledMarkets: STATE.enabledMarkets,
      });
    }

    // Uma vez: liga Over 3.5 + 4.5 (lay→back com meta de lucro).
    if (!data.marketsOver3545V1) {
      STATE.enabledMarkets = {
        ...normalizeEnabledMarkets(STATE.enabledMarkets),
        lay_over_35: true,
        lay_over_45: true,
      };
      void chrome.storage.sync.set({
        marketsOver3545V1: true,
        enabledMarkets: STATE.enabledMarkets,
      });
    }

    // Uma vez: liga o Lay Over Limite com Pressão (LOLP) com 5% da banca.
    if (!data.marketsLolpV1) {
      STATE.enabledMarkets = {
        ...normalizeEnabledMarkets(STATE.enabledMarkets),
        lay_over_limit_pressure: true,
      };
      if (!(Number(STATE.stakePctLolp) > 0)) STATE.stakePctLolp = 5;
      void chrome.storage.sync.set({
        marketsLolpV1: true,
        enabledMarkets: STATE.enabledMarkets,
        stakePctLolp: Number(STATE.stakePctLolp),
      });
    }

    // Produto unificado: configuração fixa, sem toggles por filtro. As chaves
    // legadas continuam espelhadas para o motor antigo calcular a mesma
    // responsabilidade em qualquer família.
    STATE.stakeMode = "percent";
    STATE.stakePct = STATE.bankrollPct;
    STATE.stakePctQov = STATE.bankrollPct;
    STATE.stakePctOver = STATE.bankrollPct;
    STATE.stakePctOver45 = STATE.bankrollPct;
    STATE.stakePctLolp = STATE.bankrollPct;
    STATE.flowMode = "lay_back";
    STATE.profitPct = 1;
    STATE.autoBack = true;
    STATE.enabledMarkets = defaultEnabledMarkets();
    void chrome.storage.sync.set({
      bankrollPct: STATE.bankrollPct,
      soundAlerts: STATE.soundAlerts,
      stakeMode: "percent",
      stakePct: STATE.bankrollPct,
      stakePctQov: STATE.bankrollPct,
      stakePctOver: STATE.bankrollPct,
      stakePctOver45: STATE.bankrollPct,
      stakePctLolp: STATE.bankrollPct,
      flowMode: "lay_back",
      profitPct: 1,
      autoBack: true,
      enabledMarkets: STATE.enabledMarkets,
      unifiedLayBackV1: true,
    });

    refreshTradeTargets();
    // Em modo fixo, evita stake residual 0.5
    if (STATE.stakeMode === "fixed") {
      if (!STATE.savedStake || STATE.savedStake === "0.5" || STATE.savedStake === "0.50") {
        STATE.savedStake = "100";
        void chrome.storage.sync.set({ savedStake: "100" });
      }
    }
    if (STATE.enabled) {
      document.documentElement.classList.add("bm-active");
      stripUiBarriers();
      warmUp();
    } else {
      document.documentElement.classList.remove("bm-active", "bm-fast");
    }
    paintUi();
  }

  function panelCss() {
    const hud = self.__BA_HUD_UI__;
    if (hud && hud.panelCss) return hud.panelCss();
    return "";
  }

  function setUiView(view) {
    if (!ui || !ui.wrap) return;
    const settings = view === "settings";
    ui.wrap.classList.toggle("is-settings", settings);
    if (ui.settingsBtn) ui.settingsBtn.classList.toggle("active", settings);
  }

  function setStatusNote(msg) {
    STATE.statusNote = String(msg || "");
    if (ui?.log && /ERRO|FALHA/i.test(STATE.statusNote)) {
      ui.log.textContent = STATE.lastApiError || STATE.statusNote;
    }
    paintHud();
  }

  function flashHud() {
    if (!ui || !ui.wrap) return;
    ui.wrap.classList.remove("is-flash");
    void ui.wrap.offsetWidth;
    ui.wrap.classList.add("is-flash");
    clearTimeout(flashHud._t);
    flashHud._t = setTimeout(() => {
      if (ui && ui.wrap) ui.wrap.classList.remove("is-flash");
    }, 900);
  }

  function sessionPnL() {
    const rows = STATE.sessionHistory || [];
    const dayStart = startOfLocalDay();
    let pnl = 0;
    let exposure = 0;
    const countedSettle = new Set();

    for (const r of rows) {
      const at = Number(r.at || 0);
      if (at > 0 && at < dayStart) continue;

      const side = String(r.side || "").toLowerCase();
      const status = String(r.status || "").toLowerCase();
      const note = String(r.note || "");

      // Lucro explícito (preferencial) — só em settle/green para não duplicar
      const isSettle =
        r.type === "settle" ||
        status === "green" ||
        /GREEN|TRADE OK/i.test(note);

      if (isSettle) {
        const key = `${r.eventId || ""}:${r.score || ""}:${r.offerId || r.id || ""}`;
        if (countedSettle.has(key)) continue;
        countedSettle.add(key);

        if (r.profit != null && Number.isFinite(Number(r.profit))) {
          pnl += Number(r.profit);
        } else {
          const m = note.match(/lucro\s*(?:est\.|~)?\s*R\$\s*([\d.,]+)/i);
          if (m) {
            const n = parseMoneyBr(m[1]);
            if (n != null) pnl += n;
          } else if (Number(r.amount) > 0 || Number(r.stake) > 0) {
            // fallback: % da responsabilidade do lay mais recente do mesmo score
            const lay = rows.find(
              (x) =>
                String(x.side).toLowerCase() === "lay" &&
                (x.score || "3-3") === (r.score || "3-3") &&
                Number(x.at || 0) <= at,
            );
            const liab = Number(lay?.amount) || Number(lay?.stake) || 0;
            const pct = Number(STATE.profitPct) || 1;
            if (liab > 0) pnl += (liab * pct) / 100;
          }
        }
      }

      if (side === "lay" && /casado|proposto|recolocado/i.test(status)) {
        const amt = Number(r.amount) || Number(r.stake) || 0;
        if (amt > 0) exposure += amt;
      }
    }

    const roi = exposure > 0 ? (pnl / exposure) * 100 : null;
    return { pnl, roi, exposure };
  }

  function marketConfidence() {
    let score = 35;
    if (STATE.enabled) score += 20;
    if (STATE.lastApiOdd || STATE.openPosition) score += 15;
    if (Number(STATE.balance) > 0) score += 10;
    if (STATE.tradePhase === "await_back") score += 15;
    if (STATE.entryTriggered) score += 10;
    if (STATE.syncMs != null && STATE.syncMs < 800) score += 5;
    return Math.max(8, Math.min(97, Math.round(score)));
  }

  function setHudOdd(el, value) {
    if (!el) return;
    const next = value == null || value === "" ? "—" : String(value);
    if (el.textContent === next) return;
    el.textContent = next;
    el.classList.remove("tick");
    void el.offsetWidth;
    el.classList.add("tick");
  }

  function formatHudOdd(n) {
    if (!(Number.isFinite(n) && n > 1)) return "—";
    return n >= 10 ? n.toFixed(0) : n.toFixed(2);
  }

  function applyLiveQuote(q, opts = {}) {
    if (!q || q.ok === false) return false;
    const lay = Number(q.odds);
    const back = Number(q.backOdds);
    let changed = false;
    if (Number.isFinite(lay) && lay > 1.01) {
      if (STATE.liveLayOdds !== lay) changed = true;
      STATE.liveLayOdds = lay;
      STATE.lastApiOdd = String(lay);
    }
    if (Number.isFinite(back) && back > 1.01) {
      if (STATE.liveBackOdds !== back) changed = true;
      STATE.liveBackOdds = back;
    }
    // Só amarra lastEventId quando o quote é do contexto ativo (posição/sinal).
    // Quote oportunista da aba aberta não pode inventar "último evento".
    if (q.eventId && opts.allowEventBind) {
      const bound = String(
        STATE.openPosition?.eventId || STATE.lastEventId || "",
      );
      if (!bound || bound === String(q.eventId)) {
        STATE.lastEventId = String(q.eventId);
      }
      if (q.eventName && (!STATE.lastEventName || bound === String(q.eventId))) {
        STATE.lastEventName = String(q.eventName);
      }
    }
    STATE.liveOddsAt = Date.now();
    return changed;
  }

  let _liveQuoteBusy = false;
  async function pollLiveMarketOdds() {
    if (_liveQuoteBusy) return;
    if (STATE.useApi === false) return;
    const ctx = activeEventContext();
    // Sem operação/sinal: não cotiza o jogo da aba (inventava Último evento).
    if (!ctx || ctx.source === "history") return;
    if (!STATE.panelVisible && !STATE.enabled && !STATE.openPosition) return;
    _liveQuoteBusy = true;
    try {
      const score = ctx.score || STATE.targetScore || "3-3";
      const q = await remoteApiQuote(score, {
        eventId: ctx.eventId || undefined,
      });
      const changed = applyLiveQuote(q, { allowEventBind: true });
      if (changed || !ui?.hudLiveLay || ui.hudLiveLay.textContent === "—") {
        paintLiveOdds();
      }
    } catch {
      /* ignore */
    } finally {
      _liveQuoteBusy = false;
    }
  }

  function paintLiveOdds() {
    // Visor de odd atual removido — cotação live fica só no STATE (entrada/saída).
    if (!ui) return;
  }

  function paintHud() {
    if (!ui) return;
    const enabled = !!STATE.enabled;
    ui.wrap.classList.toggle("is-armed", enabled);
    ui.wrap.classList.toggle(
      "is-trading",
      STATE.tradePhase === "await_back" || !!STATE.openPosition,
    );
    if (ui.liveBadge) ui.liveBadge.classList.toggle("off", !enabled);
    if (ui.powerBtn) {
      ui.powerBtn.classList.toggle("is-on", enabled);
      ui.powerBtn.classList.toggle("is-off", !enabled);
      ui.powerBtn.textContent = enabled ? "Extensão ON" : "Extensão OFF";
      ui.powerBtn.setAttribute(
        "title",
        enabled ? "Clique para desligar a extensão" : "Clique para ligar a extensão",
      );
    }

    const syncLabel = formatSync(STATE.syncMs);
    if (ui.sync) ui.sync.textContent = syncLabel;
    if (ui.syncFoot) ui.syncFoot.textContent = syncLabel;

    const { pnl, roi } = sessionPnL();
    if (ui.pnl) {
      if (!Number.isFinite(pnl) || Math.abs(pnl) < 0.005) {
        ui.pnl.textContent = "R$ —";
        ui.pnl.className = "muted";
      } else {
        const sign = pnl > 0 ? "+" : "";
        ui.pnl.textContent = sign + "R$ " + money(pnl);
        ui.pnl.className = pnl >= 0 ? "pos" : "neg";
      }
    }
    if (ui.roi) {
      if (roi == null || !Number.isFinite(roi)) {
        ui.roi.textContent = "—";
        ui.roi.className = "muted";
      } else {
        const sign = roi > 0 ? "+" : "";
        ui.roi.textContent = sign + roi.toFixed(2).replace(".", ",") + "%";
        ui.roi.className = roi >= 0 ? "pos" : "neg";
      }
    }

    const pos = STATE.openPosition;
    const pct = Number((pos && pos.profitPct) || STATE.profitPct) || 1;
    // Alvo Lay/Back: 1) posição aberta 2) sinal tips3x3 armado 3) última odd da entrada.
    // (Antes só openPosition — após TIMEOUT falso / reload o visor ficava "—" com Último Evento cheio.)
    let lay =
      pos && Number(pos.layOdds) > 1.01 ? Number(pos.layOdds) : null;
    let back =
      pos && Number(pos.backTarget) > 1.01 ? Number(pos.backTarget) : null;
    if (!(lay > 1.01)) {
      const armed = Number(STATE.layTargetOdds);
      const last = Number(STATE.lastApiOdd);
      if (armed > 1.01 && armed !== 50) lay = armed;
      else if (last > 1.01 && STATE.lastEventId) lay = last;
      else if (armed > 1.01) lay = armed;
    }
    if (!(back > 1.01) && lay > 1.01) {
      const armedBack = Number(STATE.backTargetOdds);
      if (armedBack > 1.01) back = armedBack;
      else {
        const calc = Number(calcBackTarget(lay, pct));
        if (calc > 1.01) back = calc;
      }
    }
    const hasTradeOdds = Number.isFinite(lay) && lay > 1.01;
    setHudOdd(
      ui.hudLay,
      hasTradeOdds ? formatHudOdd(lay) : "—",
    );
    setHudOdd(
      ui.hudBack,
      Number.isFinite(back) && back > 1.01 ? formatHudOdd(back) : "—",
    );
    if (ui.oddsRow) {
      ui.oddsRow.classList.toggle("is-empty", !hasTradeOdds);
    }
    if (ui.hudLay?.parentElement) {
      ui.hudLay.parentElement.classList.toggle("is-armed", hasTradeOdds && !pos);
      ui.hudLay.parentElement.classList.toggle("has-entry", !!pos);
    }
    if (ui.hudBack?.parentElement) {
      ui.hudBack.parentElement.classList.toggle("has-entry", !!pos || hasTradeOdds);
    }

    if (ui.hudMeta) ui.hudMeta.textContent = String(pct).replace(".", ",") + "%";
    let metaProgress = enabled ? 12 : 8;
    if (pos && pos.locked) metaProgress = 40;
    if (STATE.tradePhase === "await_back") metaProgress = 62;
    if (/GREEN|TRADE OK/i.test(STATE.statusNote || "")) metaProgress = 100;
    if (ui.metaFill) ui.metaFill.style.width = metaProgress + "%";
    if (ui.metaBar) {
      ui.metaBar.classList.toggle(
        "is-full",
        /GREEN|TRADE OK/i.test(STATE.statusNote || ""),
      );
    }
    if (ui.marketSub) {
      if (pos && pos.layOdds > 1) {
        const m = tradeMath();
        const backStake =
          m && pos.backTarget > 1 && pos.layStake > 0
            ? m.greenBackStake(pos.layStake, pos.layOdds, pos.backTarget)
            : null;
        ui.marketSub.textContent =
          `Entrada ativa · Lay ${pos.layOdds}` +
          (pos.backTarget ? ` → Back ${pos.backTarget}` : "") +
          ` · ${pct}%` +
          (backStake != null ? ` · stake Back R$ ${money(backStake)}` : "");
      } else {
        paintMarketToggles();
      }
    } else {
      paintMarketToggles();
    }

    paintActiveEntryCard(pos, pct);

    const conf = marketConfidence();
    if (ui.confBar) ui.confBar.style.width = conf + "%";
    if (ui.confPct) ui.confPct.textContent = conf + "%";

    const bal = Number(STATE.balance);
    const posLiab = pos && Number(pos.liability) > 0 ? Number(pos.liability) : null;
    const plannedLiab = Number(STATE.savedStake) || 0;
    const liab = posLiab != null ? posLiab : plannedLiab;
    if (ui.bankBal) ui.bankBal.textContent = Number.isFinite(bal) ? "R$ " + money(bal) : "R$ —";
    if (ui.bankLiab) {
      ui.bankLiab.textContent = liab > 0 ? "R$ " + money(liab) : "R$ —";
      ui.bankLiab.title =
        posLiab != null
          ? "Responsabilidade real no mercado (fill)"
          : "Responsabilidade planejada (ainda sem entrada)";
      const em = ui.bankLiab.parentElement && ui.bankLiab.parentElement.querySelector("em");
      if (em) em.textContent = posLiab != null ? "Resp. mercado" : "Responsabilidade";
    }
    const bankPct =
      posLiab != null && Number.isFinite(bal) && bal > 0
        ? Math.round((posLiab / bal) * 100)
        : STATE.stakeMode === "percent"
          ? resolveStakePct((pos && pos.score) || STATE.targetScore)
          : Number.isFinite(bal) && bal > 0 && plannedLiab > 0
            ? Math.round((plannedLiab / bal) * 100)
            : null;
    if (ui.bankPct) ui.bankPct.textContent = bankPct != null ? bankPct + "%" : "—";
    if (ui.bankBar) ui.bankBar.style.width = Math.max(0, Math.min(100, bankPct || 0)) + "%";

    paintHudStatus();
    updateBackButton();
    paintEventScore();
  }

  function paintHudStatus() {
    if (!ui || !ui.statusCard) return;
    const note = String(STATE.statusNote || STATE.lastApiError || "");
    const pos = STATE.openPosition;
    let tone = "watch";
    let main = "Aguardando";
    let sub = STATE.enabled
      ? "Monitorando mercado"
      : "Ative a automação nas configurações";

    // Cancel falhou: mostra o erro mesmo com Lay ainda no book.
    if (/ERRO CANCELAR/i.test(note)) {
      tone = "err";
      main = "Erro ao cancelar";
      sub = STATE.lastApiError || note;
    } else if (pos && !pos.layMatched && !pos.backProposed) {
      tone = "wait";
      main = "Aguardando Lay casar";
      // Prefer detalhe da cotação (+N tk / book) se o watcher já atualizou.
      if (/book|tk|ticks/i.test(note)) {
        sub = note.replace(/^AGUARDANDO LAY CASAR\s*·?\s*/i, "") || note;
      } else {
        const ageSec = Math.max(
          0,
          Math.round((Date.now() - Number(pos.at || 0)) / 1000),
        );
        sub = pos.backTarget
          ? `Lay x${pos.layOdds || "—"} · depois Back ≥ ${pos.backTarget} · ${ageSec}s`
          : `Lay x${pos.layOdds || "—"} no book · aguarda casar · ${ageSec}s`;
      }
    } else if (pos && pos.backProposed) {
      tone = "wait";
      main = "Back enviado";
      sub =
        note.replace(/^BACK ENVIADO · /i, "").replace(/^BACK ABERTO · /i, "") ||
        (pos.backTarget ? `Aguardando casar ≥ ${pos.backTarget}` : "Aguardando casar");
    } else if (pos && pos.layMatched) {
      tone = "wait";
      main = "Aguardando Back";
      if (/\d/.test(note) && /\//.test(note)) {
        sub = note.replace(/^AGUARDANDO BACK ·\s*/i, "") || note;
      } else {
        sub = pos.backTarget
          ? `Alvo x${pos.backTarget} · Lay já casado`
          : "Aguardando cotação de saída";
      }
    } else if (/SEM SALDO/i.test(note)) {
      tone = "err";
      main = "Sem saldo";
      sub = STATE.lastApiError || note;
    } else if (/CANCELADA|LAY DESISTIU|OPERAÇÃO CANCELADA/i.test(note)) {
      tone = "watch";
      main = "Cancelada";
      sub = note.replace(/^OPERAÇÃO CANCELADA\s*·?\s*/i, "") || "Operação encerrada";
    } else if (/ERRO|FALHA/i.test(note) || STATE.lastApiError) {
      tone = "err";
      main = "Erro";
      sub = STATE.lastApiError || note;
    } else if (/AGUARDANDO LAY CASAR|LAY ENVIADO/i.test(note)) {
      tone = "wait";
      main = "Aguardando Lay casar";
      sub = "Back bloqueado até o Lay corresponder";
    } else if (
      /BACK ENVIADO|BACK ABERTO|aguardando casar/i.test(note)
    ) {
      tone = "wait";
      main = "Back enviado";
      sub = note.replace(/^BACK ENVIADO · /i, "").replace(/^BACK ABERTO · /i, "") || "Aguardando casar";
    } else if (STATE.tradePhase === "await_back" || /AGUARDANDO BACK/i.test(note)) {
      tone = "wait";
      main = "Aguardando Back";
      if (/\d/.test(note) && /\//.test(note)) {
        sub = note.replace(/^AGUARDANDO BACK ·\s*/i, "") || note;
      } else {
        sub = "Aguardando cotação de saída";
      }
    } else if (/LAY OK|ENTRADA ENVIADA|ENTRADA FIXA|API LAY|TIPS3X3/i.test(note)) {
      tone = "sent";
      main = "Entrada enviada";
      sub = note || "Ordem no mercado";
    } else if (/RED SEM BACK|RED ·/i.test(note)) {
      tone = "err";
      main = "Red · sem Back";
      sub = note;
    } else if (/GREEN SÓ LAY/i.test(note)) {
      tone = "green";
      main = "Green · só Lay";
      sub = note;
    } else if (/GREEN|TRADE OK/i.test(note)) {
      tone = "green";
      main = "Green";
      sub = "Meta " + STATE.profitPct + "% atingida";
    } else if (/SINAL|ALVO PREENCHIDO/i.test(note)) {
      tone = "sent";
      main = "Alvo preenchido";
      const layT = Number(STATE.layTargetOdds);
      const backT = Number(STATE.backTargetOdds);
      sub =
        Number.isFinite(layT) && layT > 1
          ? `Lay ${layT}` +
            (Number.isFinite(backT) && backT > 1 ? ` → Back ${backT}` : "") +
            " · clique para enviar"
          : "Sinal tips3x3 · clique para enviar";
    } else if (STATE.enabled) {
      tone = "watch";
      main = "Monitorando";
      sub = "Mercado favorável · pronto para entrada";
    }

    ui.statusCard.className = "bm-card bm-status-card is-" + tone;
    if (ui.status) ui.status.textContent = main;
    if (ui.statusSub) ui.statusSub.textContent = sub;
  }

  function ensureUi() {
    if (ui && ui.host && ui.host.isConnected) return ui;

    document.querySelectorAll("#ba-root-host, #bm-root-host").forEach((el) => el.remove());
    ui = null;

    const logoUrl = chrome.runtime.getURL("icons/icon128.png");
    const host = document.createElement("div");
    host.id = "ba-root-host";
    host.style.cssText =
      "all:initial;position:fixed!important;z-index:2147483646!important;top:72px;right:12px;width:580px;max-width:calc(100vw - 16px);pointer-events:auto!important;";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = panelCss();
    const wrap = document.createElement("div");
    wrap.className = "bm-wrap";
    const hud = self.__BA_HUD_UI__;
    wrap.innerHTML =
      hud && hud.buildHtml
        ? hud.buildHtml(logoUrl)
        : '<p style="padding:12px;color:#fff">HUD indisponível — recarregue a extensão</p>';
    shadow.append(style, wrap);
    (document.body || document.documentElement).appendChild(host);

    ui = {
      host: host,
      wrap: wrap,
      liveBadge: wrap.querySelector("[data-live-badge]"),
      settingsBtn: wrap.querySelector("[data-settings]"),
      settingsBack: wrap.querySelector("[data-settings-back]"),
      settingsPanel: wrap.querySelector("[data-settings-panel]"),
      livePanel: wrap.querySelector("[data-live]"),
      enabled: wrap.querySelector("[data-enabled]"),
      odds: wrap.querySelector("[data-odds]"),
      warmup: wrap.querySelector("[data-warmup]"),
      strip: wrap.querySelector("[data-strip]"),
      bet: wrap.querySelector("[data-bet]"),
      status: wrap.querySelector("[data-status]"),
      statusSub: wrap.querySelector("[data-status-sub]"),
      statusCard: wrap.querySelector("[data-status-card]"),
      match: wrap.querySelector("[data-match]"),
      scoreEl: wrap.querySelector("[data-score]"),
      outcomeEl: wrap.querySelector("[data-outcome]"),
      selection: wrap.querySelector("[data-selection]"),
      odd: wrap.querySelector("[data-odd]"),
      hudLay: wrap.querySelector("[data-hud-lay]"),
      hudBack: wrap.querySelector("[data-hud-back]"),
      oddsRow: wrap.querySelector("[data-odds-row]") || wrap.querySelector(".bm-odds"),
      hudLiveLay: wrap.querySelector("[data-hud-live-lay]"),
      hudLiveBack: wrap.querySelector("[data-hud-live-back]"),
      liveLayCard: wrap.querySelector("[data-live-lay-card]"),
      liveBackCard: wrap.querySelector("[data-live-back-card]"),
      hudMeta: wrap.querySelector("[data-hud-meta]"),
      metaBar: wrap.querySelector("[data-meta-bar]"),
      metaFill: wrap.querySelector("[data-meta-fill]"),
      confBar: wrap.querySelector("[data-conf-bar]"),
      confPct: wrap.querySelector("[data-conf-pct]"),
      pnl: wrap.querySelector("[data-pnl]"),
      roi: wrap.querySelector("[data-roi]"),
      bankBal: wrap.querySelector("[data-bank-bal]"),
      bankLiab: wrap.querySelector("[data-bank-liab]"),
      bankPct: wrap.querySelector("[data-bank-pct]"),
      bankBar: wrap.querySelector("[data-bank-bar]"),
      marketSub: wrap.querySelector("[data-market-sub]"),
      marketSummary: wrap.querySelector("[data-market-summary]"),
      entryActive: wrap.querySelector("[data-entry-active]"),
      entryTitle: wrap.querySelector("[data-entry-title]"),
      entryPhase: wrap.querySelector("[data-entry-phase]"),
      entryMarket: wrap.querySelector("[data-entry-market]"),
      entrySel: wrap.querySelector("[data-entry-sel]"),
      entryOdd: wrap.querySelector("[data-entry-odd]"),
      entryStake: wrap.querySelector("[data-entry-stake]"),
      entryValue: wrap.querySelector("[data-entry-value]"),
      entryBack: wrap.querySelector("[data-entry-back]"),
      entryId: wrap.querySelector("[data-entry-id]"),
      log: wrap.querySelector("[data-log]"),
      onoff: wrap.querySelector("[data-onoff]"),
      sync: wrap.querySelector("[data-sync]"),
      syncFoot: wrap.querySelector("[data-sync-foot]"),
      powerBtn: wrap.querySelector("[data-power]"),
      balance: wrap.querySelector("[data-balance]"),
      stake: wrap.querySelector("[data-stake]"),
      stakePct: wrap.querySelector("[data-stake-pct]"),
      bankrollPct:
        wrap.querySelector("[data-bankroll-pct]") || wrap.querySelector("[data-stake-pct]"),
      bankrollPctValue: wrap.querySelector("[data-bankroll-pct-value]"),
      soundAlerts: wrap.querySelector("[data-sound]"),
      stakeFixedEr: wrap.querySelector("[data-stake-fixed-er]"),
      stakeFixedLc: wrap.querySelector("[data-stake-fixed-lc]"),
      reservedLc: wrap.querySelector("[data-reserved-lc]"),
      stakePctOver: wrap.querySelector("[data-stake-pct-over]"),
      stakePctOver45: wrap.querySelector("[data-stake-pct-over45]"),
      stakePctQov: wrap.querySelector("[data-stake-pct-qov]"),
      stakePctLolp: wrap.querySelector("[data-stake-pct-lolp]"),
      stakeHint: wrap.querySelector("[data-stake-hint]"),
      pctRow: wrap.querySelector("[data-pct-row]"),
      stakeModeBtns: wrap.querySelectorAll("[data-stake-mode]"),
      side: wrap.querySelector("[data-side]"),
      saveStake: wrap.querySelector("[data-save-stake]"),
      applyStake: wrap.querySelector("[data-apply-stake]"),
      autoStake: wrap.querySelector("[data-auto-stake]"),
      marketLabel: wrap.querySelector("[data-market-label]"),
      openMarket: wrap.querySelector("[data-open-market]"),
      flowMode: wrap.querySelector("[data-flow]"),
      profitPct: wrap.querySelector("[data-profit-pct]"),
      layTarget: wrap.querySelector("[data-lay-target]"),
      backTarget: wrap.querySelector("[data-back-target]"),
      tradeHint: wrap.querySelector("[data-trade-hint]"),
      autoBack: wrap.querySelector("[data-auto-back]"),
      reoffer: wrap.querySelector("[data-reoffer]"),
      reofferHint: wrap.querySelector("[data-reoffer-hint]"),
      betBack: wrap.querySelector("[data-bet-back]"),
      closeMarket: wrap.querySelector("[data-close-market]"),
      cancelOp: wrap.querySelector("[data-cancel-op]"),
      cancelOpMeta: wrap.querySelector("[data-cancel-op-meta]"),
      historyBtn: wrap.querySelector("[data-history]"),
      histPop: wrap.querySelector("[data-hist-pop]"),
      histList: wrap.querySelector("[data-hist-list]"),
      histCount: wrap.querySelector("[data-hist-count]"),
      histClear: wrap.querySelector("[data-hist-clear]"),
      histClose: wrap.querySelector("[data-hist-close]"),
      min: wrap.querySelector("[data-min]"),
      hide: wrap.querySelector("[data-hide]"),
      expand: wrap.querySelector("[data-expand]"),
      drag: wrap.querySelector("[data-drag]"),
    };

    bindUi();
    restorePos();
    refreshTradeTargets();
    paintHistory();
    paintBalance();
    paintReofferGate();
    paintHud();
    installBalanceFetchHook();
    void restoreOpenPosition().then(async () => {
      await consumeSiteRefreshFlag();
      await resumeActiveTrade();
      if (!STATE.openPosition) recoverPendingExitFromHistory();
      if (!STATE.openPosition) await recoverUnmatchedLayFromOffers();
      refreshTradeTargets();
      paintHud();
      updateBackButton();
      // Só tenta Back se Lay já estiver marcado como casado
      // (inclui retomada após reload do site pós-Lay).
      if (
        STATE.openPosition?.layMatched &&
        STATE.autoBack !== false
      ) {
        void tryAutoBack();
      }
    });
    void refreshBalance(true);
    void pollLiveMarketOdds();
    return ui;
  }


  function restorePos() {
    const pos = STATE.panelPos;
    if (!ui || !pos) return;
    ui.host.style.top = `${pos.top}px`;
    ui.host.style.left = `${pos.left}px`;
    ui.host.style.right = "auto";
  }

  function setExtensionEnabled(on, { fromUi = false } = {}) {
    const next = !!on;
    const wasEnabled = !!STATE.enabled;
    STATE.enabled = next;
    if (next && !wasEnabled) {
      STATE.enabledAt = Date.now();
      log("Automação LIGADA · sinais anteriores a este momento serão ignorados");
    } else if (!next && wasEnabled) {
      log("Automação DESLIGADA");
    }
    if (ui?.enabled) ui.enabled.checked = next;
    if (next) {
      document.documentElement.classList.add("bm-active");
      stripUiBarriers();
    } else {
      document.documentElement.classList.remove("bm-active", "bm-fast");
    }
    STATE.statusNote = next ? "ATIVO" : "PAUSADO";
    if (!fromUi) {
      void persistSettings();
    }
    paintHud();
    updateBackButton();
    if (next) flashHud();
    return next;
  }

  function bindUi() {
    const syncFromUi = async () => {
      setExtensionEnabled(ui.enabled.checked, { fromUi: true });
      STATE.oddsPolicy = ui.odds.value;
      STATE.warmup = ui.warmup.checked;
      STATE.stripBarriers = ui.strip.checked;
      STATE.autoApplyStake = ui.autoStake.checked;
      if (ui.side) STATE.betSide = ui.side.value || "lay";
      STATE.enabledMarkets = defaultEnabledMarkets();
      if (!isMarketKeyEnabled(STATE.preferredMarket)) {
        STATE.preferredMarket = firstEnabledMarketKey();
      }
      const def = MARKETS[STATE.preferredMarket];
      // "QOV" é rótulo do mercado, não seleção: a runner vem do sinal
      // (QOV Casa / QOV Fora) e sobrescrever aqui quebraria a busca.
      if (def?.score && def.score !== "QOV") STATE.targetScore = def.score;
      STATE.flowMode = "lay_back";
      STATE.profitPct = 1;
      STATE.autoBack = true;
      if (ui.soundAlerts) STATE.soundAlerts = ui.soundAlerts.checked;
      if (ui.bankrollPct) {
        const pct = Number(ui.bankrollPct.value);
        if (Number.isFinite(pct) && pct >= 1 && pct <= 100) {
          STATE.bankrollPct = Math.round(pct);
          STATE.stakePct = STATE.bankrollPct;
          STATE.stakePctQov = STATE.bankrollPct;
          STATE.stakePctOver = STATE.bankrollPct;
          STATE.stakePctOver45 = STATE.bankrollPct;
          STATE.stakePctLolp = STATE.bankrollPct;
        }
      }
      if (ui.layTarget) {
        const L = normalizeStake(ui.layTarget.value);
        if (L) STATE.layTargetOdds = L;
      }
      if (ui.autoBack) STATE.autoBack = ui.autoBack.checked;
      if (ui.reoffer) STATE.reofferIfCancelled = ui.reoffer.checked;
      if (ui.stakePct) {
        const pct = Number(ui.stakePct.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          if (pct !== STATE.stakePct) markLocalOverride("stakePct");
          STATE.stakePct = pct;
        }
      }
      if (ui.stakeFixedEr) {
        const nextEr = normalizeFixedErStake(ui.stakeFixedEr.value);
        if (nextEr !== normalizeFixedErStake(STATE.stakeFixedEr)) {
          markLocalOverride("stakeFixedEr");
        }
        STATE.stakeFixedEr = nextEr;
        ui.stakeFixedEr.value = nextEr;
      }
      if (ui.stakeFixedLc) {
        const nextLc = normalizeFixedLcStake(ui.stakeFixedLc.value);
        if (nextLc !== normalizeFixedLcStake(STATE.stakeFixedLc)) {
          markLocalOverride("stakeFixedLc");
        }
        STATE.stakeFixedLc = nextLc;
        ui.stakeFixedLc.value = nextLc;
      }
      if (ui.reservedLc) {
        const nextR = normalizeReservedLc(ui.reservedLc.value);
        if (nextR !== normalizeReservedLc(STATE.reservedLucroCerto)) {
          markLocalOverride("reservedLucroCerto");
        }
        STATE.reservedLucroCerto = nextR;
        ui.reservedLc.value = nextR;
      }
      if (ui.stakePctOver) {
        const pctO = Number(ui.stakePctOver.value);
        if (Number.isFinite(pctO) && pctO > 0 && pctO <= 100) STATE.stakePctOver = pctO;
      }
      if (ui.stakePctOver45) {
        const pctO45 = Number(ui.stakePctOver45.value);
        if (Number.isFinite(pctO45) && pctO45 > 0 && pctO45 <= 100) {
          STATE.stakePctOver45 = pctO45;
        }
      }
      if (ui.stakePctQov) {
        const pctQov = Number(ui.stakePctQov.value);
        if (Number.isFinite(pctQov) && pctQov > 0 && pctQov <= 100) {
          STATE.stakePctQov = pctQov;
        }
      }
      if (ui.stakePctLolp) {
        const pctL = Number(ui.stakePctLolp.value);
        if (Number.isFinite(pctL) && pctL > 0 && pctL <= 100) STATE.stakePctLolp = pctL;
      }
      refreshTradeTargets();
      if (STATE.stakeMode === "fixed") {
        const typed = normalizeStake(ui.stake.value);
        if (typed) STATE.savedStake = typed;
      } else {
        syncStakeFromBalance(STATE.targetScore);
      }
      await persistSettings();
      await loadSettings();
      paintBalance();
      STATE.statusNote = STATE.enabled ? "ATIVO" : "PAUSADO";
      paintHud();
      if (STATE.enabled) {
        setUiView("live");
        flashHud();
      }
    };

    function setStakeMode(mode) {
      STATE.stakeMode = mode === "fixed" ? "fixed" : "percent";
      if (ui.stakeModeBtns) {
        ui.stakeModeBtns.forEach((btn) => {
          btn.classList.toggle("active", btn.getAttribute("data-stake-mode") === STATE.stakeMode);
        });
      }
      if (ui.pctRow) ui.pctRow.hidden = STATE.stakeMode !== "percent";
      if (ui.stake) ui.stake.readOnly = STATE.stakeMode === "percent";
      syncStakeFromBalance();
      void persistSettings();
      paintBalance();
    }

    ui.enabled.addEventListener("change", () => void syncFromUi());
    if (ui.soundAlerts) {
      ui.soundAlerts.checked = STATE.soundAlerts !== false;
      ui.soundAlerts.addEventListener("change", () => {
        STATE.soundAlerts = ui.soundAlerts.checked;
        unlockSound();
        if (STATE.soundAlerts) playSoundAlert("opportunity");
        void persistSettings();
      });
    }
    if (ui.bankrollPct) {
      const paintBankrollPct = () => {
        const pct = Math.min(100, Math.max(1, Math.round(Number(ui.bankrollPct.value) || 5)));
        STATE.bankrollPct = pct;
        if (ui.bankrollPctValue) ui.bankrollPctValue.textContent = `${pct}%`;
        ui.bankrollPct.style.setProperty("--range-progress", `${pct}%`);
        syncStakeFromBalance(STATE.targetScore);
        paintBalance();
      };
      ui.bankrollPct.value = String(resolveStakePct());
      paintBankrollPct();
      ui.bankrollPct.addEventListener("input", paintBankrollPct);
      ui.bankrollPct.addEventListener("change", () => void syncFromUi());
    }
    if (ui.powerBtn) {
      ui.powerBtn.addEventListener("click", () => {
        void (async () => {
          setExtensionEnabled(!STATE.enabled);
          await persistSettings();
          if (STATE.enabled) setUiView("live");
        })();
      });
    }
    if (ui.liveBadge) {
      ui.liveBadge.addEventListener("click", (e) => {
        e.stopPropagation();
        void (async () => {
          setExtensionEnabled(!STATE.enabled);
          await persistSettings();
          if (STATE.enabled) setUiView("live");
        })();
      });
    }
    ui.odds.addEventListener("change", () => void syncFromUi());
    ui.warmup.addEventListener("change", () => void syncFromUi());
    ui.strip.addEventListener("change", () => void syncFromUi());
    ui.autoStake.addEventListener("change", () => void syncFromUi());
    ui.stake.addEventListener("change", () => void syncFromUi());
    if (ui.stakePct) {
      ui.stakePct.addEventListener("change", () => void syncFromUi());
      ui.stakePct.addEventListener("input", () => {
        const pct = Number(ui.stakePct.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          STATE.stakePct = pct;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakeFixedEr) {
      ui.stakeFixedEr.addEventListener("change", () => void syncFromUi());
      ui.stakeFixedEr.addEventListener("input", () => {
        const next = normalizeFixedErStake(ui.stakeFixedEr.value);
        STATE.stakeFixedEr = next;
        if (
          STATE.lastSignalKind === "eventos-raros" ||
          marketKeyFromSignal(STATE.targetScore, STATE.lastSignalKind) ===
            "lay_eventos_raros"
        ) {
          STATE.savedStake = next;
          if (ui.stake) ui.stake.value = next;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakeFixedLc) {
      ui.stakeFixedLc.addEventListener("change", () => void syncFromUi());
      ui.stakeFixedLc.addEventListener("input", () => {
        const next = normalizeFixedLcStake(ui.stakeFixedLc.value);
        STATE.stakeFixedLc = next;
        if (
          STATE.lastSignalKind === "lucro-certo" ||
          marketKeyFromSignal(STATE.targetScore, STATE.lastSignalKind) ===
            "lay_lucro_certo"
        ) {
          STATE.savedStake = next;
          if (ui.stake) ui.stake.value = next;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.reservedLc) {
      ui.reservedLc.addEventListener("change", () => void syncFromUi());
      ui.reservedLc.addEventListener("input", () => {
        STATE.reservedLucroCerto = normalizeReservedLc(ui.reservedLc.value);
        syncStakeFromBalance(STATE.targetScore);
        paintHud();
      });
    }
    if (ui.stakePctOver) {
      ui.stakePctOver.addEventListener("change", () => void syncFromUi());
      ui.stakePctOver.addEventListener("input", () => {
        const pct = Number(ui.stakePctOver.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          STATE.stakePctOver = pct;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakePctOver45) {
      ui.stakePctOver45.addEventListener("change", () => void syncFromUi());
      ui.stakePctOver45.addEventListener("input", () => {
        const pct = Number(ui.stakePctOver45.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          STATE.stakePctOver45 = pct;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakePctQov) {
      ui.stakePctQov.addEventListener("change", () => void syncFromUi());
      ui.stakePctQov.addEventListener("input", () => {
        const pct = Number(ui.stakePctQov.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          STATE.stakePctQov = pct;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakePctLolp) {
      ui.stakePctLolp.addEventListener("change", () => void syncFromUi());
      ui.stakePctLolp.addEventListener("input", () => {
        const pct = Number(ui.stakePctLolp.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          STATE.stakePctLolp = pct;
          syncStakeFromBalance(STATE.targetScore);
          paintHud();
        }
      });
    }
    if (ui.stakeModeBtns) {
      ui.stakeModeBtns.forEach((btn) => {
        btn.addEventListener("click", () => setStakeMode(btn.getAttribute("data-stake-mode")));
      });
    }
    if (ui.balance) {
      ui.balance.addEventListener("click", (e) => {
        e.stopPropagation();
        void refreshBalance(true);
      });
    }
    ui.wrap.querySelectorAll("[data-mkt]").forEach((el) => {
      el.addEventListener("change", () => {
        readEnabledMarketsFromUi();
        const on = enabledMarketLabels();
        if (!on.length) {
          log("Atenção · todos os mercados desligados — sinais tips3x3 serão ignorados");
        } else {
          log(`Mercados ativos · ${on.join(" · ")}`);
        }
        void syncFromUi();
        paintMarketToggles();
      });
    });
    if (ui.side) ui.side.addEventListener("change", () => void syncFromUi());
    if (ui.flowMode) ui.flowMode.value = "lay_back";
    if (ui.profitPct) ui.profitPct.value = "1";
    if (ui.layTarget) {
      ui.layTarget.addEventListener("change", () => void syncFromUi());
      ui.layTarget.addEventListener("input", () => {
        const L = normalizeStake(ui.layTarget.value);
        if (L) STATE.layTargetOdds = L;
        refreshTradeTargets();
      });
    }
    if (ui.autoBack) ui.autoBack.addEventListener("change", () => void syncFromUi());
    if (ui.reoffer) ui.reoffer.addEventListener("change", () => void syncFromUi());

    if (ui.historyBtn) {
      const toggleHist = (e) => {
        e.preventDefault();
        e.stopPropagation();
        setHistoryOpen(!STATE.historyOpen);
      };
      ui.historyBtn.addEventListener("pointerdown", (e) => {
        e.stopPropagation();
      });
      ui.historyBtn.addEventListener("click", toggleHist);
    }
    if (ui.histClose) {
      ui.histClose.addEventListener("pointerdown", (e) => e.stopPropagation());
      ui.histClose.addEventListener("click", (e) => {
        e.stopPropagation();
        setHistoryOpen(false);
      });
    }
    if (ui.histClear) {
      ui.histClear.addEventListener("click", (e) => {
        e.stopPropagation();
        STATE.sessionHistory = [];
        persistSessionHistory();
        paintHistory();
        log("Histórico da sessão limpo");
      });
    }

    if (ui.settingsBtn) {
      ui.settingsBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
      ui.settingsBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const open = !ui.wrap.classList.contains("is-settings");
        setUiView(open ? "settings" : "live");
      });
    }
    if (ui.settingsBack) {
      ui.settingsBack.addEventListener("click", () => setUiView("live"));
    }

    ui.openMarket.addEventListener("click", () => {
      void (async () => {
        readEnabledMarketsFromUi();
        const key =
          (STATE.openPosition && marketKeyFromScore(STATE.openPosition.score)) ||
          firstEnabledMarketKey();
        STATE.preferredMarket = key;
        if (ui.side) STATE.betSide = ui.side.value || "lay";
        const def = MARKETS[key];
        if (def?.score && def.score !== "QOV") STATE.targetScore = def.score;
        setStatusNote(
          key === "lay_qov" ? "ABRINDO LAY QOV…" : "ABRINDO LAY 3-3…",
        );
        const res =
          key === "lay_3_3"
            ? await openLay33AndPrepare()
            : key === "lay_qov"
              ? await openLayQovAndPrepare()
              : await openPreferredMarket(key);
        await persistSettings();
        paintUi();
        if (res.ok) {
          setStatusNote(`MERCADO · ${res.market || "OK"}`);
          if (res.slip) paintSlip(res.slip);
        } else {
          setStatusNote("MERCADO NÃO ACHADO");
          if (ui.log) ui.log.textContent = res.error || "Falha";
        }
      })();
    });

    async function runCancelWaitingOp(from) {
      if (!STATE.openPosition && !STATE.entryInflight) {
        setStatusNote("SEM TRADE");
        return;
      }
      const btns = [ui.cancelOp, ui.cancelOpMeta].filter(Boolean);
      for (const b of btns) b.disabled = true;
      setStatusNote("CANCELANDO…");
      const res = await cancelWaitingOperation();
      if (res.ok) {
        flashHud();
        paintSyncStatus(
          res.layMatchedLeft ? "CANCELADA · LAY ABERTO" : "OPERAÇÃO CANCELADA",
        );
        log(
          `Operação aguardando cancelada (${from})` +
            (res.layMatchedLeft ? " · Lay casado ficou no book" : ""),
        );
      } else {
        setStatusNote("ERRO CANCELAR");
        if (ui.log) ui.log.textContent = res.error || "Falha";
        log(res.error || "Falha ao cancelar operação");
      }
      for (const b of btns) b.disabled = false;
      updateCloseMarketButton();
      paintHud();
    }

    if (ui.cancelOp) {
      ui.cancelOp.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void runCancelWaitingOp("status");
      });
    }
    if (ui.cancelOpMeta) {
      ui.cancelOpMeta.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void runCancelWaitingOp("evento");
      });
    }

    if (ui.closeMarket) {
      ui.closeMarket.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        void (async () => {
          if (!STATE.openPosition) {
            setStatusNote("SEM TRADE");
            return;
          }
          if (ui.closeMarket.disabled) return;
          ui.closeMarket.disabled = true;
          setStatusNote("ENCERRANDO…");
          const res = await closeTradeAtMarket();
          await paintSlip(res.slip);
          updateBackButton();
          if (res.ok) {
            flashHud();
            paintSyncStatus("ENCERRADO MERCADO");
            setStatusNote(
              `BACK MERCADO · ${res.slip?.odd || "ok"} · aguardando casar`,
            );
          } else if (!res.waiting) {
            setStatusNote("ERRO ENCERRAR");
            if (ui.log) ui.log.textContent = res.error || "Falha";
            log(res.error || "Falha ao encerrar manual");
          }
          updateCloseMarketButton();
        })();
      });
    }

    ui.saveStake.addEventListener("click", () => {
      if (STATE.stakeMode === "percent") {
        const pct = Number(ui.stakePct?.value);
        if (Number.isFinite(pct) && pct > 0 && pct <= 100) {
          if (pct !== STATE.stakePct) markLocalOverride("stakePct");
          STATE.stakePct = pct;
        }
        if (ui.stakeFixedEr) {
          const nextEr = normalizeFixedErStake(ui.stakeFixedEr.value);
          if (nextEr !== normalizeFixedErStake(STATE.stakeFixedEr)) {
            markLocalOverride("stakeFixedEr");
          }
          STATE.stakeFixedEr = nextEr;
          ui.stakeFixedEr.value = nextEr;
        }
        if (ui.stakeFixedLc) {
          const nextLc = normalizeFixedLcStake(ui.stakeFixedLc.value);
          if (nextLc !== normalizeFixedLcStake(STATE.stakeFixedLc)) {
            markLocalOverride("stakeFixedLc");
          }
          STATE.stakeFixedLc = nextLc;
          ui.stakeFixedLc.value = nextLc;
        }
        const pctO = Number(ui.stakePctOver?.value);
        if (Number.isFinite(pctO) && pctO > 0 && pctO <= 100) STATE.stakePctOver = pctO;
        const pctO45 = Number(ui.stakePctOver45?.value);
        if (Number.isFinite(pctO45) && pctO45 > 0 && pctO45 <= 100) {
          STATE.stakePctOver45 = pctO45;
        }
        const pctQov = Number(ui.stakePctQov?.value);
        if (Number.isFinite(pctQov) && pctQov > 0 && pctQov <= 100) {
          STATE.stakePctQov = pctQov;
        }
        const pctL = Number(ui.stakePctLolp?.value);
        if (Number.isFinite(pctL) && pctL > 0 && pctL <= 100) STATE.stakePctLolp = pctL;
        syncStakeFromBalance(STATE.targetScore);
        void persistSettings();
        log(
          `Stake · 3-3 ${STATE.stakePct}% · QOV ${STATE.stakePctQov}% · Eventos raros R$ ${STATE.stakeFixedEr} · Lucro certo R$ ${STATE.stakeFixedLc} → agora R$ ${resolveEntryAmount(STATE.targetScore)}`,
        );
        return;
      }
      if (ui.stakeFixedLc) {
        const nextLc = normalizeFixedLcStake(ui.stakeFixedLc.value);
        if (nextLc !== normalizeFixedLcStake(STATE.stakeFixedLc)) {
          markLocalOverride("stakeFixedLc");
        }
        STATE.stakeFixedLc = nextLc;
        ui.stakeFixedLc.value = nextLc;
        void persistSettings();
      }
      void saveStakeFromPage();
    });
    ui.applyStake.addEventListener("click", () => {
      void (async () => {
        if (STATE.stakeMode === "percent") {
          await refreshBalance(false);
          syncStakeFromBalance(STATE.targetScore);
        } else {
          const typed = normalizeStake(ui.stake.value);
          if (typed) STATE.savedStake = typed;
        }
        await persistSettings();
        const ok = await applySavedStake(true);
        await paintSlip();
        const side = STATE.betSide || "lay";
        const label = side === "lay" ? "RESPONSABILIDADE" : "STAKE";
        if (STATE.useApi !== false) {
          setStatusNote(ok ? `${label} R$ ${STATE.savedStake} · API` : "FALHA");
        } else {
          setStatusNote(ok ? `${label} R$ ${STATE.savedStake}` : `${label} NÃO ACHADA`);
        }
      })();
    });

    ui.bet.addEventListener("click", () => {
      void (async () => {
        if (ui.bet.dataset.mode === "wait-lay") {
          setStatusNote("AGUARDANDO LAY CASAR");
          return;
        }
        if (ui.bet.dataset.mode === "back") {
          if (!STATE.openPosition) {
            setStatusNote("SEM LAY");
            return;
          }
          setStatusNote("API BACK…");
          const res = await placeBackExit(true);
          await paintSlip(res.slip);
          updateBackButton();
          if (res.ok) {
            flashHud();
            paintSyncStatus("TRADE OK");
          } else {
            setStatusNote("ERRO");
            if (ui.log) ui.log.textContent = res.error || "Falha back";
            log(res.error || "Falha back");
          }
          return;
        }

        await paintSlip();
        setStatusNote(STATE.useApi !== false ? "API LAY…" : "DISPARANDO…");
        if (!STATE.enabled) {
          STATE.enabled = true;
          document.documentElement.classList.add("bm-active");
          if (ui.enabled) ui.enabled.checked = true;
          await persistSettings();
        }
        if (STATE.useApi === false) await applySavedStake(true);
        const res = await placeBetNow();
        await paintSlip(res.slip);
        const sync = await measureSync();
        if (ui.sync) ui.sync.textContent = formatSync(sync);
        updateBackButton();
        if (res.ok) {
          flashHud();
          paintSyncStatus(
            STATE.tradePhase === "await_back" ? "AGUARDANDO BACK" : res.api ? "LAY OK" : "PRONTO",
          );
          log(
            `Lay ok · odd ${res.slip?.odd || "?"} · sync ${formatSync(sync)}` +
              (res.api?.stake != null ? ` · stake API ${res.api.stake}` : ""),
          );
        } else if (!res.waiting) {
          setStatusNote("ERRO");
          if (ui.log) ui.log.textContent = res.error || "Falha";
          log(res.error || "Falha ao enviar");
        }
      })();
    });

    if (ui.betBack) {
      ui.betBack.addEventListener("click", () => {
        void (async () => {
          if (!STATE.openPosition) {
            log("Sem lay aberto — envie o LAY primeiro");
            setStatusNote("SEM LAY");
            return;
          }
          setStatusNote("API BACK…");
          const res = await placeBackExit(true);
          await paintSlip(res.slip);
          updateBackButton();
          if (res.ok) {
            paintSyncStatus("TRADE OK");
          } else {
            setStatusNote("ERRO");
            ui.log.textContent = res.error || "Falha back";
            log(res.error || "Falha back");
          }
        })();
      });
    }

    ui.min.addEventListener("pointerdown", (e) => e.stopPropagation());
    ui.min.addEventListener("click", () => {
      setHistoryOpen(false);
      ui.wrap.classList.add("collapsed");
      ui.host.classList.add("bm-collapsed");
    });
    ui.expand.addEventListener("click", () => {
      ui.wrap.classList.remove("collapsed");
      ui.host.classList.remove("bm-collapsed");
      STATE.panelVisible = true;
      void persistSettings();
      showPanel(true);
    });
    ui.hide.addEventListener("pointerdown", (e) => e.stopPropagation());
    ui.hide.addEventListener("click", () => {
      setHistoryOpen(false);
      STATE.panelVisible = false;
      void persistSettings();
      showPanel(false);
    });

    // drag (ignora cliques em botões/controles do header)
    let dragging = false;
    let ox = 0;
    let oy = 0;
    ui.drag.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const t = e.target;
      if (t && t.closest && t.closest("button, input, select, a, label, [data-history], [data-balance]")) {
        return;
      }
      dragging = true;
      const r = ui.host.getBoundingClientRect();
      ox = e.clientX - r.left;
      oy = e.clientY - r.top;
      try {
        ui.drag.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
    });
    ui.drag.addEventListener("pointermove", (e) => {
      if (!dragging) return;
      const left = Math.max(0, Math.min(window.innerWidth - 40, e.clientX - ox));
      const top = Math.max(0, Math.min(window.innerHeight - 40, e.clientY - oy));
      ui.host.style.left = `${left}px`;
      ui.host.style.top = `${top}px`;
      ui.host.style.right = "auto";
    });
    ui.drag.addEventListener("pointerup", () => {
      if (!dragging) return;
      dragging = false;
      const r = ui.host.getBoundingClientRect();
      STATE.panelPos = { top: r.top, left: r.left };
      void persistSettings();
    });
  }

  function updateCloseMarketButton() {
    if (!ui?.closeMarket) return;
    const pos = STATE.openPosition;
    const can =
      !!pos &&
      STATE.flowMode !== "lay" &&
      pos.layMatched === true;
    ui.closeMarket.disabled = !can;
    ui.closeMarket.removeAttribute("title");
  }

  function updateBackButton() {
    if (!ui?.bet) return;
    const pos = STATE.openPosition;
    const waitingLay = !!pos && !pos.layMatched && !pos.backProposed;
    const awaitingBack =
      STATE.flowMode !== "lay" &&
      !!pos &&
      pos.layMatched === true &&
      !pos.backProposed;
    const canForceBack = awaitingBack;
    const target = pos?.backTarget || STATE.backTargetOdds || "?";

    if (ui.betBack) {
      ui.betBack.disabled = !canForceBack;
      ui.betBack.textContent = awaitingBack
        ? `ENVIAR BACK agora (alvo ${target})`
        : "ENVIAR BACK (saída)";
    }

    updateCloseMarketButton();

    if (waitingLay) {
      ui.bet.classList.remove("is-back");
      ui.bet.textContent = "Aguardando Lay casar";
      ui.bet.dataset.mode = "wait-lay";
      ui.bet.disabled = true;
      ui.bet.title = "Operação ativa · Lay no book aguardando casar";
    } else if (awaitingBack) {
      ui.bet.disabled = false;
      ui.bet.title = "";
      ui.bet.classList.add("is-back");
      ui.bet.textContent = `Enviar back · alvo ${target}`;
      ui.bet.dataset.mode = "back";
    } else {
      ui.bet.disabled = false;
      ui.bet.title = "";
      ui.bet.classList.remove("is-back");
      const layT = Number(STATE.layTargetOdds);
      const armedSignal = /SINAL|ALVO PREENCHIDO|TIPS3X3/i.test(
        STATE.statusNote || "",
      );
      if (
        !STATE.enabled &&
        armedSignal &&
        Number.isFinite(layT) &&
        layT > 1.01
      ) {
        ui.bet.textContent = `Enviar lay · alvo ${formatHudOdd(layT)}`;
      } else {
        ui.bet.textContent = STATE.enabled ? "Entrada armada" : "Armar entrada";
      }
      ui.bet.dataset.mode = "lay";
    }
  }

  async function paintSlip(slip) {
    if (!ui) return;
    const s = slip || (await readSlipRemote());
    if (s.empty) {
      const ctx = activeEventContext();
      if (ctx && (ctx.eventName || ctx.eventId || ctx.odd)) {
        ui.match.textContent =
          ctx.eventName ||
          (ctx.eventId ? `Event ${ctx.eventId}` : "Último evento");
        ui.selection.textContent = ctx.selection || "—";
        if (ui.odd) {
          ui.odd.textContent = ctx.odd ? `x${formatHudOdd(ctx.odd)}` : "—";
        }
      } else {
        ui.match.textContent = "Nenhuma seleção no bilhete";
        ui.selection.textContent = "—";
        if (ui.odd) ui.odd.textContent = "—";
      }
      if (!STATE.openPosition && !ctx) {
        STATE.liveScore = null;
        if (ui.scoreEl) ui.scoreEl.textContent = "—";
      }
    } else {
      ui.match.textContent =
        s.match ||
        STATE.lastEventName ||
        (STATE.lastEventId ? `Event ${STATE.lastEventId}` : "Nenhuma seleção no bilhete");
      ui.selection.textContent = s.selection || "—";
      const oddTxt = s.odd ? `x${s.odd}` : "—";
      if (ui.odd && ui.odd.textContent !== oddTxt) {
        ui.odd.textContent = oddTxt;
      }
    }
    const statusBusy = /ERRO|API|DISPARANDO|AGUARDANDO|BACK/i.test(
      STATE.statusNote || "",
    );
    if (STATE.lastApiError && statusBusy) {
      if (ui.log) ui.log.textContent = STATE.lastApiError;
    } else if (ui.log) {
      ui.log.textContent = s.log || STATE.lastLog;
    }
    if (document.activeElement !== ui.stake) {
      ui.stake.value = STATE.savedStake || s.stake || "";
    }
    paintHud();
  }

  function paintUi() {
    if (!ui) return;
    ui.enabled.checked = STATE.enabled;
    ui.odds.value = STATE.oddsPolicy;
    ui.warmup.checked = STATE.warmup;
    ui.strip.checked = STATE.stripBarriers;
    ui.autoStake.checked = STATE.autoApplyStake !== false;
    if (ui.stakeModeBtns) {
      ui.stakeModeBtns.forEach((btn) => {
        btn.classList.toggle(
          "active",
          btn.getAttribute("data-stake-mode") === (STATE.stakeMode || "percent"),
        );
      });
    }
    if (ui.pctRow) ui.pctRow.hidden = STATE.stakeMode === "fixed";
    if (ui.stakePct) ui.stakePct.value = String(STATE.stakePct ?? 50);
    if (ui.stakeFixedEr) {
      ui.stakeFixedEr.value = normalizeFixedErStake(STATE.stakeFixedEr);
    }
    if (ui.stakeFixedLc) {
      ui.stakeFixedLc.value = normalizeFixedLcStake(STATE.stakeFixedLc);
    }
    if (ui.reservedLc) {
      ui.reservedLc.value = normalizeReservedLc(STATE.reservedLucroCerto);
    }
    if (ui.stakePctOver) ui.stakePctOver.value = String(STATE.stakePctOver ?? 10);
    if (ui.stakePctOver45) ui.stakePctOver45.value = String(STATE.stakePctOver45 ?? 10);
    if (ui.stakePctQov) ui.stakePctQov.value = String(STATE.stakePctQov ?? 20);
    if (ui.stakePctLolp) ui.stakePctLolp.value = String(STATE.stakePctLolp ?? 5);
    if (ui.stake) ui.stake.readOnly = STATE.stakeMode !== "fixed";
    if (document.activeElement !== ui.stake) {
      ui.stake.value = STATE.savedStake || "";
    }
    if (STATE.stakeMode === "percent") syncStakeFromBalance(STATE.targetScore);
    paintMarketToggles();
    if (ui.side) {
      ui.side.value = STATE.betSide === "back" ? "back" : "lay";
    }
    refreshTradeTargets();
    updateBackButton();
    paintBalance();
    paintReofferGate();
    if (ui.marketLabel) {
      const on = enabledMarketLabels();
      const flow = STATE.flowMode === "lay" ? "LAY" : "LAY→BACK";
      ui.marketLabel.textContent = `${flow} · ${on.length ? on.join(" + ") : "nenhum"}`;
    }
    ui.onoff.textContent = STATE.enabled ? "ON" : "OFF";
    ui.onoff.className = STATE.enabled ? "on" : "off";
    if (ui.sync) ui.sync.textContent = formatSync(STATE.syncMs);
    paintSlip();
    paintHud();
  }

  function showPanel(show) {
    ensureUi();
    if (!ui.host.isConnected) {
      (document.body || document.documentElement).appendChild(ui.host);
    }
    ui.host.style.display = show ? "block" : "none";
    if (show) {
      ui.wrap.classList.remove("collapsed");
      ui.host.classList.remove("bm-collapsed");
      paintUi();
    }
  }

  function keepHostAlive() {
    if (!ui?.host) return;
    if (!ui.host.isConnected && STATE.panelVisible !== false) {
      (document.body || document.documentElement).appendChild(ui.host);
      ui.host.style.display = "block";
    }
  }

  function togglePanel() {
    ensureUi();
    const visible = ui.host.style.display !== "none" && STATE.panelVisible;
    STATE.panelVisible = !visible;
    void persistSettings();
    showPanel(STATE.panelVisible);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "BA_TOGGLE_PANEL") {
      togglePanel();
      sendResponse({ ok: true, visible: STATE.panelVisible });
      return false;
    }
    if (msg?.type === "BA_SHOW_PANEL") {
      STATE.panelVisible = true;
      void persistSettings();
      showPanel(true);
      keepHostAlive();
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "BA_PING") {
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "BA_SETTINGS") {
      Object.assign(STATE, msg.payload || {});
      void loadSettings().then(() => sendResponse({ ok: true }));
      return true;
    }
    if (msg?.type === "BA_CONTROL_STATE") {
      const mode = String(msg.payload?.mode || "blocked");
      STATE.serverControlMode = mode;
      STATE.serverControlReason = String(msg.payload?.reason || "");
      setStatusNote(
        mode === "active"
          ? "VARREDURA"
          : mode === "drain"
            ? "DRENAGEM"
            : "BLOQUEADA",
      );
      sendResponse({ ok: true, mode });
      return false;
    }
    if (msg?.type === "BA_GET_SLIP") {
      sendResponse({ ok: true, slip: readSlip() });
      return false;
    }
    if (msg?.type === "BA_BET_NOW") {
      void placeBetNow().then((res) => sendResponse(res));
      return true;
    }
    if (msg?.type === "BA_OPEN_MARKET") {
      const key = msg.market || STATE.preferredMarket;
      void openPreferredMarket(key).then((res) => sendResponse(res));
      return true;
    }
    if (msg?.type === "BA_GET_BALANCE") {
      void (async () => {
        try {
          await refreshBalance(false, { force: !!msg.force });
          const bal = Number(STATE.balance);
          sendResponse({
            ok: Number.isFinite(bal) && bal >= 0,
            balance: Number.isFinite(bal) ? bal : null,
            via: STATE.balanceVia || "",
          });
        } catch (e) {
          sendResponse({ ok: false, balance: null, error: String(e?.message || e) });
        }
      })();
      return true;
    }
    if (msg?.type === "BA_TRADE_BUSY") {
      const pos = STATE.openPosition;
      // Green / entrada em andamento bloqueia. Sem disponível também bloqueia
      // (saldo preso em hold/Lay unmatched — evita spam de novas entradas).
      const greenBusy =
        (pos && isGreenPosition(pos)) ||
        (!!STATE.entryInflight &&
          marketKeyFromScore(STATE.targetScore) === "lay_3_3") ||
        (STATE.tradePhase === "await_back" && !!pos && isGreenPosition(pos));
      const openLayWatch = (STATE.trackedOffers || []).some(
        (t) =>
          t &&
          t.side === "lay" &&
          !t.abandon &&
          Date.now() - Number(t.placedAt || 0) < 4 * 3600_000,
      );
      const bal = Number(STATE.balance);
      const fundsLocked =
        Number.isFinite(bal) &&
        bal < 1 &&
        (greenBusy || openLayWatch || !!STATE.entryInflight || !!pos);
      const busy = greenBusy || !!STATE.entryInflight || fundsLocked;
      sendResponse({
        ok: true,
        busy,
        kind: greenBusy ? "green" : fundsLocked ? "nofunds" : STATE.entryInflight ? "inflight" : "",
        eventId: pos?.eventId || (busy ? STATE.lastEventId : "") || "",
        score: pos?.score || (busy ? STATE.targetScore : "") || "",
        layMatched: !!pos?.layMatched,
        backProposed: !!pos?.backProposed,
        tradePhase: STATE.tradePhase || "idle",
        entryInflight: !!STATE.entryInflight,
        balance: Number.isFinite(bal) ? bal : null,
      });
      return false;
    }
    if (msg?.type === "BA_TIPS3X3_ENTRY") {
      const p = msg.payload || {};
      void (async () => {
        try {
          ensureUi();
          showPanel(true);
          setUiView("live");
          STATE.panelVisible = true;
          const score = p.score || "3-3";
          const signalKind = String(p.kind || "");
          const eventId = String(p.eventId || "");
          const entryOperationId = String(
            p.operationId || p.candidateId || "",
          ).trim();
          const signalMinute = Number(p.minute);
          const isLive2036Signal = signalKind === "lay-3x3-live-20-60";
          if (isLive2036Signal) {
            if (!Number.isFinite(signalMinute)) {
              const msgMinute = "Sinal de entrada sem minuto detectado";
              log(`tips3x3 IGNORADO · ${msgMinute}`);
              setStatusNote("SINAL IGNORADO");
              clearEntryTradeLock(entryOperationId);
              sendResponse({ ok: false, error: msgMinute, skipped: true, score });
              return;
            }
            if (signalMinute < 20 || signalMinute > 60) {
              const msgMinute = `Entrada live-vigente apenas entre 20-60 min (recebido ${signalMinute}′)`;
              log(`tips3x3 IGNORADO · ${msgMinute}`);
              setStatusNote("FORA DA JANELA");
              sendResponse({ ok: false, error: msgMinute, skipped: true, score });
              return;
            }
          }
          const holdExit = false;
          const entryFlow = "lay_back";
          // Não trocar flowMode global se já há green nesta aba (hold paralelo local).
          if (!(holdExit && STATE.openPosition && isGreenPosition(STATE.openPosition))) {
            if (ui?.flowMode) ui.flowMode.value = entryFlow;
            STATE.flowMode = entryFlow;
          }

          const signalAt = Number(p.at || 0);
          const maxAgeMs = 45_000;
          if (signalAt > 0 && Date.now() - signalAt > maxAgeMs) {
            const msgOld = `Sinal antigo (${Math.round((Date.now() - signalAt) / 1000)}s) · ignorado`;
            log(`tips3x3 IGNORADO · ${msgOld}`);
            setStatusNote("SINAL ANTIGO");
            sendResponse({ ok: false, error: msgOld, skipped: true, stale: true });
            return;
          }
          if (STATE.enabledAt && signalAt > 0 && signalAt < STATE.enabledAt - 500) {
            const msgPre = "Sinal anterior ao ligar a extensão · ignorado";
            log(`tips3x3 IGNORADO · ${msgPre}`);
            setStatusNote("SINAL ANTIGO");
            sendResponse({ ok: false, error: msgPre, skipped: true, stale: true });
            return;
          }

          // Um Over só entra se ainda existir um gol inteiro de margem para a
          // saída preventiva. Sem placar confiável, a proteção não é garantível.
          const signalOverLine = overLineFromScore(score);
          if (Number.isFinite(signalOverLine)) {
            const scoreParts = parseScoreParts(p.liveScore || "");
            const suppliedTotal = Number(p.entryTotal);
            const entryTotal = Number.isFinite(suppliedTotal)
              ? suppliedTotal
              : scoreParts
                ? scoreParts.home + scoreParts.away
                : NaN;
            const stopAtTotal =
              tradeMath()?.overStopAtTotal?.(signalOverLine) ?? null;
            if (
              !Number.isFinite(entryTotal) ||
              !Number.isFinite(stopAtTotal) ||
              entryTotal >= stopAtTotal
            ) {
              const error = "OVER SEM MARGEM DE SAÍDA";
              log(`tips3x3 IGNORADO · ${error}`);
              setStatusNote(error);
              clearEntryTradeLock(entryOperationId);
              sendResponse({
                ok: false,
                error,
                skipped: true,
                unsafeOver: true,
                score,
              });
              return;
            }
            p.entryTotal = entryTotal;
            p.stopAtTotal = stopAtTotal;
          }

          if (!isSignalMarketEnabled(score, signalKind)) {
            const label =
              signalKind === "lucro-certo" ? "Lucro certo" : score;
            const msgOff = `Mercado ${label} desabilitado · sinal ignorado`;
            log(`tips3x3 IGNORADO · ${msgOff}`);
            setStatusNote("SINAL IGNORADO");
            sendResponse({ ok: false, error: msgOff, skipped: true, score });
            return;
          }

          rememberTips3x3Signal(p);
          playSoundAlert("opportunity");

          // Se a posição sumiu no intervalo, tenta reabrir saída antes de aceitar novo Lay.
          if (!STATE.openPosition) {
            recoverPendingExitFromHistory();
          }

          // Green storage / ledger (outra aba ou após reload) bloqueia 2º Lay 3x3.
          if (!holdExit && !STATE.openPosition) {
            try {
              await resumeActiveTrade();
              const cur = await chrome.storage.local.get({
                openPosition: null,
                activeTrade: null,
              });
              if (cur.openPosition && isGreenPosition(cur.openPosition)) {
                const busy = `Já há Lay 3x3 aberto (${cur.openPosition.eventId || "—"})`;
                log(`tips3x3 ADIADO · ${busy}`);
                setStatusNote("EM TRADE · sinal adiado");
                sendResponse({ ok: false, error: busy, busy: true, score });
                return;
              }
              const ledger = cur.activeTrade || STATE.activeTrade;
              if (
                ledger &&
                ledger.phase !== "closed" &&
                (ledger.flowMode !== "lay") &&
                ["attempted", "unmatched", "matched", "awaiting_back"].includes(
                  ledger.phase,
                )
              ) {
                const busy = `Operação em andamento (${ledger.score || "3-3"} · ${ledger.phase}) · anti-abandono`;
                log(`tips3x3 ADIADO · ${busy}`);
                setStatusNote("EM TRADE · sinal adiado");
                sendResponse({ ok: false, error: busy, busy: true, score });
                return;
              }
            } catch {
              /* ignore */
            }
          }

          // 1× green por vez; hold pode coexistir com green; multi CS ER no mesmo evento.
          if (STATE.openPosition || STATE.entryInflight) {
            const openScore = String(STATE.openPosition?.score || "");
            const openGreen = isGreenPosition(STATE.openPosition);
            const multiEr =
              holdExit &&
              !STATE.entryInflight &&
              openScore &&
              openScore !== String(score) &&
              (marketKeyFromScore(openScore) === "lay_eventos_raros" ||
                marketKeyFromScore(openScore) === "lay_lucro_certo" ||
                /^\d+\s*[-–—]\s*\d+$/.test(openScore));
            const holdWithGreen =
              holdExit && openGreen && !STATE.entryInflight;
            if (!holdExit && (STATE.openPosition || STATE.entryInflight)) {
              const phase = STATE.openPosition
                ? STATE.openPosition.layMatched
                  ? STATE.openPosition.backProposed
                    ? "aguardando Back casar"
                    : "aguardando Back"
                  : "aguardando Lay casar"
                : "entrada em andamento";
              const busy = `Já há operação aberta (${STATE.openPosition?.score || score || "—"}) · ${phase}`;
              log(`tips3x3 ADIADO · ${busy}`);
              setStatusNote("EM TRADE · sinal adiado");
              sendResponse({ ok: false, error: busy, busy: true, score });
              return;
            }
            if (holdExit && STATE.entryInflight && !openGreen) {
              const busy = "Entrada em andamento · hold adiado";
              log(`tips3x3 ADIADO · ${busy}`);
              setStatusNote("EM TRADE · sinal adiado");
              sendResponse({ ok: false, error: busy, busy: true, score });
              return;
            }
            if (holdExit && !holdWithGreen && !multiEr && STATE.openPosition) {
              const busy = `Já há operação aberta (${openScore || "—"})`;
              log(`tips3x3 ADIADO · ${busy}`);
              setStatusNote("EM TRADE · sinal adiado");
              sendResponse({ ok: false, error: busy, busy: true, score });
              return;
            }
            if (multiEr) {
              log(`tips3x3 MULTI · Eventos raros ${score} com ${openScore} aberto`);
            } else if (holdWithGreen) {
              log(`tips3x3 MULTI · hold ${score} com green 3x3 aberto`);
            }
          }

          // Lock cedo: fecha race antes de placeBetViaApi / paint.
          // Hold com green: setEntryTradeLock não sobrescreve o lock do green.
          if (eventId) {
            setEntryTradeLock(eventId, score, "inflight", p.operationId || p.candidateId || "");
          }

          const filled = applyTips3x3Targets({
            layOdds: Number(p.layOdds),
            score,
            eventId: p.eventId,
            eventName: p.eventName,
          });
          flashHud();

          if (ui?.match && (p.eventName || p.eventId)) {
            ui.match.textContent = p.eventName || String(p.eventId);
          }
          if (ui?.selection) {
            ui.selection.textContent = holdExit
              ? `Lay ${score} · hold`
              : `Lay ${score} (sinal)`;
          }
          if (ui?.odd && filled?.layOdds) {
            ui.odd.textContent = `x${formatHudOdd(filled.layOdds)}`;
          }

          if (!filled) {
            const err = "Odd lay inválida no sinal";
            log(`tips3x3 IGNORADO · ${err}`);
            setStatusNote("SINAL INVÁLIDO");
            clearEntryTradeLock(entryOperationId);
            sendResponse({ ok: false, error: err });
            return;
          }

          log(
            `tips3x3 ALVO · ${p.eventName || p.eventId} · ${score} · Lay ${filled.layOdds} → Back ${filled.back ?? "—"} · ${filled.pct}%`,
          );

          // Modo manual (automação OFF): só preenche o visor/alvo; usuário envia.
          if (!STATE.enabled) {
            clearEntryTradeLock(entryOperationId);
            setStatusNote("SINAL · ALVO PREENCHIDO");
            sendResponse({
              ok: true,
              armed: true,
              manual: true,
              score,
              layOdds: filled.layOdds,
              backTarget: filled.back,
            });
            return;
          }

          const res = await placeBetViaApi({
            odds: Number(p.layOdds),
            eventId: String(p.eventId || ""),
            eventName: p.eventName || "",
            score,
            kind: signalKind,
            marketId: p.marketId || "",
            runnerId: p.runnerId || "",
            operationId: p.operationId || "",
            candidateId: p.candidateId || "",
            liveScore: p.liveScore || "",
            entryTotal: p.entryTotal,
            stopAtTotal: p.stopAtTotal,
            fromTips3x3: true,
            flowMode: entryFlow,
          });
          if (res?.ok) {
            playSoundAlert("order");
            const pos = STATE.openPosition;
            if (pos && isGreenPosition(pos)) {
              // Restaura lock do green (hold no mesmo evento pode ter escrito inflight)
              setEntryTradeLock(
                pos.eventId || eventId,
                pos.score || "3-3",
                "active",
                pos.operationId || p.operationId || "",
              );
            } else if (!holdExit && pos) {
              setEntryTradeLock(
                pos.eventId || eventId,
                pos.score || score,
                "active",
                pos.operationId || p.operationId || "",
              );
            } else {
              clearEntryTradeLock(entryOperationId);
            }
            reportOperation("lay-sent", {
              eventId,
              score,
              layOdds: Number(res.odds) || pos?.layOdds || Number(p.layOdds),
              odds: Number(res.odds) || pos?.layOdds || Number(p.layOdds),
              stake: pos?.layStake,
              liability: pos?.liability,
              expectedProfit: pos?.layStake,
            });
            await paintSlip(res.slip);
          } else {
            clearEntryTradeLock(entryOperationId);
            setStatusNote(res?.insufficientBalance ? "SEM SALDO" : "ERRO TIPS3X3");
            reportOperation("failed", {
              eventId,
              score,
              layOdds: Number(p.layOdds),
              message: res?.error || "falha ao enviar o Lay",
            });
          }
          sendResponse(res);
        } catch (e) {
          clearEntryTradeLock(entryOperationId);
          reportOperation("failed", {
            eventId: String(p.eventId || ""),
            score: p.score || "3-3",
            layOdds: Number(p.layOdds),
            message: String(e?.message || e),
          });
          sendResponse({ ok: false, error: String(e?.message || e) });
        }
      })();
      return true;
    }
    if (msg?.type === "BA_TIPS3X3_SIGNAL_DROPPED") {
      const p = msg.payload || {};
      const who = p.eventName || p.eventId || "evento";
      const odd = Number(p.layOdds) > 1.01 ? ` x${p.layOdds}` : "";
      const reason = String(p.reason || "");
      const noFunds = /SEM SALDO|sem margem|dispon[ií]vel/i.test(reason);
      log(`tips3x3 NÃO EXECUTADO · ${who} · ${p.score || "?"}${odd} · ${reason || "?"}`);
      setStatusNote(noFunds ? "SEM SALDO · PAUSADO" : "SINAL NÃO EXECUTADO");
      if (!noFunds) flashHud();
      sendResponse({ ok: true });
      return false;
    }
    if (msg?.type === "BA_TIPS3X3_MATCH_FINISHED") {
      void finishOpenPositionForEvent(msg.payload || {})
        .then((cleared) => {
          paintHud();
          sendResponse({ ok: true, cleared: !!cleared });
        })
        .catch((e) => {
          sendResponse({ ok: false, error: String(e?.message || e) });
        });
      return true;
    }
    if (msg?.type === "BA_TIPS3X3_SCORE_UPDATE") {
      void (async () => {
        const p = msg.payload || {};
        const pos = STATE.openPosition;
        const eventId = String(p.eventId || "");
        // Só aplica placar na operação aberta do mesmo evento.
        if (!pos || !eventId || String(pos.eventId || "") !== eventId) {
          sendResponse({ ok: true, ignored: true });
          return;
        }
        if (p.eventName) {
          STATE.lastEventName = String(p.eventName);
          pos.eventName = pos.eventName || String(p.eventName);
          if (ui?.match) ui.match.textContent = String(p.eventName);
        }
        let stopArmed = false;
        if (String(pos.score || "") === "3-3") {
          applyTrustedScore(p.score, "tips3x3");
        } else if (isOverSelection(pos.score)) {
          stopArmed = registerOverAdverseScore(p.score, "tips3x3");
          if (stopArmed) await tryForcedOverExit();
        } else {
          setLiveScore(p.score);
        }
        paintHud();
        sendResponse({ ok: true, stopArmed });
      })().catch((error) => {
        sendResponse({ ok: false, error: String(error?.message || error) });
      });
      return true;
    }
    return false;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    for (const [k, v] of Object.entries(changes)) {
      if (k === "enabledMarkets") {
        STATE.enabledMarkets = normalizeEnabledMarkets(v.newValue);
      } else {
        STATE[k] = v.newValue;
      }
    }
    if (STATE.enabled) {
      document.documentElement.classList.add("bm-active");
      stripUiBarriers();
    } else {
      document.documentElement.classList.remove("bm-active", "bm-fast");
    }
    paintUi();
  });

  document.addEventListener("ba-manual-show", () => {
    STATE.panelVisible = true;
    showPanel(true);
    keepHostAlive();
  });

  const mo = new MutationObserver(() => {
    keepHostAlive();
    if (!STATE.enabled) return;
    stripUiBarriers();
    if (STATE.oddsPolicy === "any") acceptOddsChange();
    if (STATE.autoApplyStake && STATE.useApi === false) void applySavedStake(false);
  });
  mo.observe(document.documentElement, { childList: true, subtree: true });

  // Salva automaticamente quando o usuário digita no cupom (só modo fixo)
  document.addEventListener(
    "change",
    (e) => {
      if (STATE.stakeMode === "percent") return;
      const t = e.target;
      if (!(t instanceof HTMLInputElement)) return;
      if (!findStakeInputs().includes(t)) return;
      const n = normalizeStake(t.value);
      if (!n) return;
      STATE.savedStake = n;
      void persistSettings();
      if (ui?.stake && document.activeElement !== ui.stake) ui.stake.value = n;
      log(`Stake auto-salva: R$ ${n}`);
    },
    true,
  );

  let keepAlivePort = null;
  let keepAlivePingAt = 0;

  function connectKeepAlivePort() {
    try {
      keepAlivePort = chrome.runtime.connect({ name: "ba-keepalive" });
      keepAlivePort.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        keepAlivePort = null;
        setTimeout(connectKeepAlivePort, 1000);
      });
    } catch {
      keepAlivePort = null;
    }
  }

  /**
   * Segura o service worker acordado: é ele que puxa a fila de sinais a cada
   * 2s. Com a aba em segundo plano o Chrome estrangula o timer desta página,
   * então o timer de lá é quem precisa continuar rodando.
   */
  function pingKeepAlivePort() {
    if (!keepAlivePort) {
      connectKeepAlivePort();
      return;
    }
    const now = Date.now();
    if (now - keepAlivePingAt < 15_000) return;
    keepAlivePingAt = now;
    try {
      keepAlivePort.postMessage({ type: "BA_KEEPALIVE" });
    } catch {
      keepAlivePort = null;
    }
  }

  void (async () => {
    try {
      await loadSettings();
      connectKeepAlivePort();
      await restoreTrackedOffers();
      await restoreSessionHistory();
      await restoreActiveTrade();
      // Sempre mostra na primeira carga desta sessão de página
      STATE.panelVisible = true;
      ensureUi();
      showPanel(true);
      paintHistory();
      keepHostAlive();
      void measureSync().then((ms) => {
        paintSyncStatus(STATE.enabled ? "ATIVO" : "SYNC");
        if (ui?.sync) ui.sync.textContent = formatSync(ms);
      });

    let _tickBusy = false;
    setInterval(() => {
      if (_tickBusy) return;
      _tickBusy = true;
      void (async () => {
        try {
          keepHostAlive();
          if (STATE.enabled && STATE.warmup) warmUp();
          // Com operação aberta, prioriza saída Back — evita pile-up de /offers
          if (STATE.openPosition) {
            if (STATE.openPosition.adverseStopPending) {
              await tryForcedOverExit();
            } else if (STATE.enabled && STATE.autoBack !== false) {
              await tryAutoBack();
            }
            await watchAndReoffer();
            await cancelStaleUnmatchedLay();
            await validateOpenPosition();
            await watchScoreAndSettle33();
            if (ui && STATE.panelVisible) paintHud();
          } else {
            await resumeActiveTrade();
            if (!STATE.openPosition) await recoverUnmatchedLayFromOffers();
            if (!STATE.openPosition) recoverPendingExitFromHistory();
            if (ui && STATE.panelVisible) await paintSlip();
            if (STATE.enabled && STATE.autoBack !== false) await tryAutoBack();
            await watchAndReoffer();
            await pollLiveMarketOdds();
            await cancelStaleUnmatchedLay();
            await watchScoreAndSettle33();
          }
          try {
            chrome.runtime.sendMessage({ type: "BA_POLL_EXT_SIGNAL" }, () => {
              void chrome.runtime.lastError;
            });
          } catch {
            /* ignore */
          }
          pingKeepAlivePort();
        } finally {
          _tickBusy = false;
        }
      })();
    }, 2000);

      setInterval(() => {
        // Poll mais espaçado: cache 10s + path memoizado no background.
        void refreshBalance(false);
      }, 15_000);

      setInterval(() => {
        void measureSync().then((ms) => {
          if (!ui) return;
          ui.sync.textContent = formatSync(ms);
          const busy = /DISPARANDO|ERRO|ABRINDO|API LAY|API BACK|AGUARDANDO/i.test(
            STATE.statusNote || "",
          );
          if (!busy) paintSyncStatus(STATE.enabled ? "ATIVO" : "SYNC");
        });
      }, 2000);

      log("Bolsa Manual pronto");
    } catch (err) {
      console.error("[Bolsa Manual]", err);
      try {
        ensureUi();
        showPanel(true);
        if (ui?.log) ui.log.textContent = String(err?.message || err);
      } catch {
        /* ignore */
      }
    }
  })();
})();
