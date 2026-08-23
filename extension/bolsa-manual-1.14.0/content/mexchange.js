/**
 * Cliente Mexchange — leitura de book + POST /offers.
 * Usado pelo background (host_permissions + cookies).
 */
(() => {
  const GUEST_TOKEN = "577717_e8a11c8e70edcbd95c5e9db17d0f6f4";

  function siteKind(pageUrl) {
    const host = String(pageUrl || "").toLowerCase();
    if (host.includes("betespecial")) return "betespecial";
    if (host.includes("betbra")) return "betbra";
    return "bolsa";
  }

  function apiBase(pageUrl, forceKind) {
    const kind = forceKind || siteKind(pageUrl);
    if (kind === "betespecial") {
      return "https://mexchange-api.betespecial.bet.br/api";
    }
    return kind === "betbra"
      ? "https://mexchange-api.betbra.bet.br/api"
      : "https://mexchange-api.bolsadeaposta.bet.br/api";
  }

  function webOrigin(pageUrl, forceKind) {
    const kind = forceKind || siteKind(pageUrl);
    if (kind === "betespecial") {
      return "https://mexchange.betespecial.bet.br";
    }
    return kind === "betbra"
      ? "https://mexchange.betbra.bet.br"
      : "https://mexchange.bolsadeaposta.bet.br";
  }

  function kindFromAuthUrl(from) {
    const s = String(from || "").toLowerCase();
    if (s.includes("betespecial")) return "betespecial";
    if (s.includes("betbra")) return "betbra";
    if (s.includes("bolsa")) return "bolsa";
    return "";
  }

  function extractEventId(pageUrl) {
    const raw = String(pageUrl || "");
    let u;
    try {
      u = new URL(raw);
    } catch {
      return "";
    }
    const path =
      u.pathname.match(/\/event\/(\d{12,})/i) ||
      raw.match(/\/event\/(\d{12,})/i) ||
      raw.match(/[?&#](?:eventId|event-id|event)=(\d{12,})/i);
    if (path) return path[1];
    const loose = raw.match(/\b(\d{15,20})\b/);
    return loose ? loose[1] : "";
  }

  const MIN_STAKE_BRL = 1;

  /** Lay: API stake = responsabilidade / (odd - 1). Back: stake = valor. */
  function amountToApiStake(amount, odds, side) {
    const a = Number(amount);
    const o = Number(odds);
    if (!Number.isFinite(a) || a <= 0) return null;
    if (!Number.isFinite(o) || o <= 1.01) return null;
    if ((side || "lay") === "lay") {
      return Math.round((a / (o - 1)) * 100) / 100;
    }
    return Math.round(a * 100) / 100;
  }

  /** Responsabilidade mínima para atingir stake >= min (lay). */
  function minLiabilityForOdds(odds, minStake = MIN_STAKE_BRL) {
    const o = Number(odds);
    if (!Number.isFinite(o) || o <= 1.01) return null;
    return Math.ceil(minStake * (o - 1) * 100) / 100;
  }

  function liabilityFromStake(stake, odds, side) {
    const s = Number(stake);
    const o = Number(odds);
    if (!Number.isFinite(s) || !Number.isFinite(o) || o <= 1) return null;
    if ((side || "lay") === "lay") return Math.round(s * (o - 1) * 100) / 100;
    return Math.round(s * (o - 1) * 100) / 100;
  }

  function findMarket(event, nameOriginal) {
    return (event?.markets || []).find(
      (m) => (m["name-original"] || m.name || "").toLowerCase() === nameOriginal.toLowerCase(),
    );
  }

  /** tips3x3 labels → nomes oficiais Correct Score na API. */
  function resolveCorrectScoreRunnerName(name) {
    const s = String(name || "").trim();
    const low = s.toLowerCase();
    if (/^qov\s*casa$/i.test(s) || /any\s*other\s*home/i.test(low)) {
      return "ANY OTHER HOME WIN";
    }
    if (/^qov\s*fora$/i.test(s) || /any\s*other\s*away/i.test(low)) {
      return "ANY OTHER AWAY WIN";
    }
    if (/^qov\s*empate$/i.test(s) || /any\s*other\s*draw/i.test(low)) {
      return "ANY OTHER DRAW";
    }
    return s;
  }

  function findRunner(market, name) {
    const want = resolveCorrectScoreRunnerName(name).toLowerCase();
    return (market?.runners || []).find(
      (r) => String(r.name || "").trim().toLowerCase() === want,
    );
  }

  function bestPrice(prices, side) {
    const list = (prices || []).filter((p) => p.side === side);
    if (!list.length) return null;
    if (side === "lay") {
      return list.reduce((best, p) =>
        (p.odds ?? Infinity) < (best.odds ?? Infinity) ? p : best,
      );
    }
    return list.reduce((best, p) => ((p.odds ?? 0) > (best.odds ?? 0) ? p : best));
  }

  function extractLayScore(event, score = "3-3") {
    const market = findMarket(event, "Correct Score");
    const resolved = resolveCorrectScoreRunnerName(score);
    const runner = findRunner(market, resolved);
    const lay = bestPrice(runner?.prices, "lay");
    const back = bestPrice(runner?.prices, "back");
    const odds = lay?.odds ?? runner?.["last-matched-odds"] ?? null;
    return {
      eventId: event?.id || "",
      eventName: event?.name || "",
      marketId: market?.id || runner?.["market-id"] || "",
      runnerId: runner?.id || "",
      runnerName: runner?.name || resolved,
      odds: odds != null ? Number(odds) : null,
      liquidity: lay?.["available-amount"] ?? 0,
      backOdds: back?.odds ?? null,
      source: lay ? "lay" : runner?.["last-matched-odds"] ? "last-matched" : "none",
      selectionKind: "score",
      score: resolved,
    };
  }

  /** "Over 2.5" | "over 3,5" | { line: 2.5 } → linha numérica. */
  function parseOverSelection(scoreOrLine) {
    if (scoreOrLine != null && typeof scoreOrLine === "object") {
      const n = Number(scoreOrLine.line ?? scoreOrLine.overLine);
      return Number.isFinite(n) ? n : null;
    }
    const s = String(scoreOrLine || "").trim();
    const m =
      s.match(/^over\s*([0-9]+(?:[.,][0-9]+)?)$/i) ||
      s.match(/^mais\s*de\s*([0-9]+(?:[.,][0-9]+)?)$/i);
    if (!m) return null;
    const n = Number(String(m[1]).replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  function overRunnerLabel(line) {
    const n = Number(line);
    if (!Number.isFinite(n)) return "Over";
    return Number.isInteger(n) ? `Over ${n}` : `Over ${n}`;
  }

  function parseOverLineFromName(name) {
    const s = String(name || "");
    const m =
      s.match(/over\s*([0-9]+(?:[.,][0-9]+)?)/i) ||
      s.match(/mais\s*de\s*([0-9]+(?:[.,][0-9]+)?)/i) ||
      s.match(/acima\s*de\s*([0-9]+(?:[.,][0-9]+)?)/i);
    if (!m) return null;
    const n = Number(String(m[1]).replace(",", "."));
    return Number.isFinite(n) ? n : null;
  }

  function isTotalFtMarket(market) {
    const name = String(market?.["name-original"] || market?.name || "").trim();
    const raw = name.toLowerCase();
    const type = String(market?.["market-type"] || market?.type || "").toLowerCase();
    // Preferência: mercado FT "Total" (vários ids, um por linha — igual ao tips3x3).
    if (raw === "total") return true;
    const isTotal =
      raw.includes("total") ||
      type.includes("total") ||
      /over\s*\/\s*under|mais\s*\/\s*menos/i.test(raw);
    if (!isTotal) return false;
    const isHalf =
      /half|1st|first|1[ºo]\s*tempo|intervalo|ht\b/i.test(raw) ||
      /half/i.test(type);
    // Evita Totais de escanteios/cartões/etc.
    if (/escanteio|corner|cart[aã]o|card|faltas?|booking/i.test(raw)) return false;
    return !isHalf;
  }

  function listTotalFtMarkets(event) {
    const markets = event?.markets || [];
    const exact = markets.filter((m) => {
      const n = String(m?.["name-original"] || m?.name || "").trim().toLowerCase();
      return n === "total";
    });
    if (exact.length) return exact;
    return markets.filter((m) => isTotalFtMarket(m));
  }

  function findOverRunner(market, line) {
    const want = Number(line);
    if (!Number.isFinite(want) || !market) return null;
    const lineRe = String(want).replace(".", "\\.");
    const nameRe = new RegExp(
      `over\\s*${lineRe}|mais\\s*de\\s*${lineRe}|acima\\s*de\\s*${lineRe}`,
      "i",
    );
    const runners = market?.runners || [];
    const byName = runners.find((r) => nameRe.test(String(r.name || "")));
    if (byName) return byName;
    let best = null;
    for (const r of runners) {
      const lineN = parseOverLineFromName(r.name);
      if (lineN == null) continue;
      if (Math.abs(lineN - want) < 0.05) return r;
      if (!best && Math.abs(lineN - want) < 0.15) best = r;
    }
    return best;
  }

  /** Percorre TODOS os mercados Total — a API expõe um "Total" por linha (2.5, 3.5…). */
  function extractLayOver(event, line = 2.5) {
    const want = Number(line);
    const label = overRunnerLabel(want);
    const totals = listTotalFtMarkets(event);
    let market = null;
    let runner = null;
    for (const m of totals) {
      const r = findOverRunner(m, want);
      if (!r) continue;
      market = m;
      runner = r;
      break;
    }
    const lay = bestPrice(runner?.prices, "lay");
    const back = bestPrice(runner?.prices, "back");
    const odds = lay?.odds ?? runner?.["last-matched-odds"] ?? null;
    return {
      eventId: event?.id || "",
      eventName: event?.name || "",
      marketId: market?.id || runner?.["market-id"] || "",
      runnerId: runner?.id || "",
      runnerName: runner?.name || label,
      odds: odds != null ? Number(odds) : null,
      liquidity: lay?.["available-amount"] ?? 0,
      backOdds: back?.odds ?? null,
      source: lay ? "lay" : runner?.["last-matched-odds"] ? "last-matched" : "none",
      selectionKind: "over",
      line: want,
      score: label,
    };
  }

  function headers(token, pageUrl, forceKind) {
    const origin = webOrigin(pageUrl, forceKind);
    return {
      Accept: "application/json",
      "Content-Type": "application/json",
      Origin: origin,
      Referer: `${origin}/`,
    };
  }

  async function getJson(url, token, pageUrl, forceKind) {
    const res = await fetch(url, {
      method: "GET",
      headers: headers(token, pageUrl, forceKind),
      credentials: "include",
      cache: "no-store",
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    if (!res.ok) {
      const err = new Error(`HTTP ${res.status}`);
      err.status = res.status;
      err.body = data;
      throw err;
    }
    return data;
  }

  async function getEventWithScore(eventId, token, pageUrl, forceKind) {
    const base = apiBase(pageUrl, forceKind);
    const first = await getJson(
      `${base}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=3`,
      token,
      pageUrl,
      forceKind,
    );
    const cs = findMarket(first, "Correct Score");
    if (!cs?.id) return first;
    const priced = (cs.runners || []).some((r) => (r.prices || []).length > 0);
    if (priced) return first;
    return getJson(
      `${base}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&market-ids=${encodeURIComponent(cs.id)}`,
      token,
      pageUrl,
      forceKind,
    );
  }

  async function getEventWithTotal(eventId, token, pageUrl, forceKind) {
    const base = apiBase(pageUrl, forceKind);
    const first = await getJson(
      `${base}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=3`,
      token,
      pageUrl,
      forceKind,
    );
    const totals = listTotalFtMarkets(first);
    if (!totals.length) return first;
    // Hidrata TODOS os Totais sem book (um mercado por linha).
    const needIds = totals
      .filter((m) => m?.id && !(m.runners || []).some((r) => (r.prices || []).length > 0))
      .map((m) => m.id);
    if (!needIds.length) return first;
    try {
      const priced = await getJson(
        `${base}/events/${encodeURIComponent(eventId)}?odds-type=DECIMAL&price-depth=3&market-ids=${encodeURIComponent(needIds.join(","))}`,
        token,
        pageUrl,
        forceKind,
      );
      const byId = new Map((priced?.markets || []).map((m) => [m.id, m]));
      return {
        ...first,
        markets: (first.markets || []).map((m) => byId.get(m.id) || m),
      };
    } catch {
      return first;
    }
  }

  async function quoteLayOver({ pageUrl, eventId, line, score, token, forceKind }) {
    const id = eventId || extractEventId(pageUrl);
    if (!id) {
      return { ok: false, error: "event-id não encontrado na URL — abra o jogo no exchange" };
    }
    const want = parseOverSelection(line ?? score) ?? Number(line);
    if (!Number.isFinite(want)) {
      return { ok: false, error: "Linha Over inválida", eventId: id };
    }
    const tok = token || GUEST_TOKEN;
    const kind = forceKind || siteKind(pageUrl);
    const event = await getEventWithTotal(id, tok, pageUrl, kind);
    const quote = extractLayOver(event, want);
    if (!quote.runnerId || !quote.marketId) {
      return {
        ok: false,
        error: `Runner Over ${want} não encontrado no Total`,
        eventId: id,
        line: want,
      };
    }
    if (quote.odds == null) {
      return { ok: false, error: `Sem odd lay no book Over ${want}`, ...quote };
    }
    return { ok: true, ...quote, api: apiBase(pageUrl, kind), kind };
  }

  async function quoteLayScore({ pageUrl, eventId, score, token, forceKind }) {
    const overLine = parseOverSelection(score);
    if (overLine != null) {
      return quoteLayOver({ pageUrl, eventId, line: overLine, score, token, forceKind });
    }
    const id = eventId || extractEventId(pageUrl);
    if (!id) {
      return { ok: false, error: "event-id não encontrado na URL — abra o jogo no exchange" };
    }
    const tok = token || GUEST_TOKEN;
    const kind = forceKind || siteKind(pageUrl);
    const event = await getEventWithScore(id, tok, pageUrl, kind);
    const quote = extractLayScore(event, score || "3-3");
    if (!quote.runnerId || !quote.marketId) {
      return { ok: false, error: `Runner ${score || "3-3"} não encontrado no Correct Score`, eventId: id };
    }
    if (quote.odds == null) {
      return { ok: false, error: "Sem odd lay no book 3-3", ...quote };
    }
    return { ok: true, ...quote, api: apiBase(pageUrl, kind), kind };
  }

  /**
   * Monta body lay/back (sem POST).
   * amount = Responsabilidade (lay) ou Stake (back).
   * score: "3-3" | "Over 2.5" | "Over 3.5"
   */
  async function prepareOffer({
    pageUrl,
    eventId,
    score,
    side,
    amount,
    odds: oddsOverride,
    token,
    forceKind,
    marketId: marketIdHint,
    runnerId: runnerIdHint,
    keepInPlay: keepInPlayOpt,
  }) {
    const kind = forceKind || siteKind(pageUrl);
    const overLine = parseOverSelection(score);
    let quote;
    if (marketIdHint && runnerIdHint && eventId && Number(oddsOverride) > 1.01) {
      // IDs do painel tips3x3 — evita rediscovery que falhava no 1º Total.
      quote = {
        ok: true,
        eventId: String(eventId),
        eventName: "",
        marketId: String(marketIdHint),
        runnerId: String(runnerIdHint),
        runnerName:
          overLine != null
            ? overRunnerLabel(overLine)
            : resolveCorrectScoreRunnerName(score || "3-3"),
        odds: Number(oddsOverride),
        selectionKind: overLine != null ? "over" : "score",
        score:
          overLine != null
            ? overRunnerLabel(overLine)
            : resolveCorrectScoreRunnerName(score || "3-3"),
        line: overLine,
        source: "panel-ids",
      };
    } else {
      quote = await quoteLayScore({
        pageUrl,
        eventId,
        score,
        token: token || GUEST_TOKEN,
        forceKind: kind,
      });
    }
    if (!quote.ok) return quote;

    const sideNorm = (side || "lay").toLowerCase() === "back" ? "back" : "lay";
    const odds = oddsOverride != null && Number(oddsOverride) > 1 ? Number(oddsOverride) : quote.odds;
    let stake = amountToApiStake(amount, odds, sideNorm);
    if (stake == null || stake <= 0) {
      return {
        ok: false,
        error: `Stake API inválida (resp R$ ${amount} · odd ${odds})`,
        quote,
      };
    }

    let bumped = false;
    // Mexchange: MIN_BET BRL = 1 (stake da API, não a responsabilidade)
    if (stake < MIN_STAKE_BRL) {
      stake = MIN_STAKE_BRL;
      bumped = true;
    }
    // Resp efetiva = stake × (odd−1) — espelha o mercado após arredondar stake
    const effectiveLiability =
      liabilityFromStake(stake, odds, sideNorm) ?? Number(amount);

    // Lay→Back é ao vivo: keep-in-play false flusha 3-3/QOV no in-play.
    // Over já precisava disto; 3-3 e QOV live-20-60 também.
    // Lucro Certo NÃO usa este cliente — a extensão própria envia false.
    const keepInPlay = keepInPlayOpt !== false;

    const body = {
      "odds-type": "DECIMAL",
      "exchange-type": "back-lay",
      offers: [
        {
          "runner-id": String(quote.runnerId),
          "event-id": String(quote.eventId),
          "market-id": String(quote.marketId),
          side: sideNorm,
          odds: Number(odds),
          stake: Number(stake),
          "keep-in-play": keepInPlay,
        },
      ],
    };

    return {
      ok: true,
      ready: true,
      quote,
      stake,
      odds,
      side: sideNorm,
      liability: effectiveLiability,
      requestedLiability: Number(amount),
      bumped,
      body,
      kind,
      api: apiBase(pageUrl, kind),
    };
  }

  async function placeOffer(opts) {
    const prepared = await prepareOffer(opts);
    if (!prepared.ok || !prepared.ready) return prepared;

    const { body, quote, stake, odds, bumped, liability, requestedLiability, side, kind } = prepared;
    const pageUrl = opts.pageUrl;
    const base = prepared.api || apiBase(pageUrl, kind || opts.forceKind);

    const res = await fetch(`${base}/offers`, {
      method: "POST",
      headers: headers(opts.token, pageUrl, kind || opts.forceKind),
      credentials: "include",
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text.slice(0, 400) };
    }

    if (!res.ok) {
      const msg = formatApiError(data, res.status);
      const identicalTooSoon =
        /identical\s*bet\s*so\s*quickly|mesma\s*aposta\s*id[eê]ntica|too\s*quickly/i.test(
          msg,
        );
      const authHint =
        !opts.token && (res.status === 401 || res.status === 403)
          ? " · faça login no exchange (mexchange)"
          : "";
      const hint =
        /min|mínim|minimum|stake/i.test(msg)
          ? ` · mín. stake R$${MIN_STAKE_BRL} ⇒ resp ≥ R$${minLiabilityForOdds(odds) || "?"}`
          : identicalTooSoon
            ? " · aguarde alguns segundos (anti-duplicata da bolsa)"
            : "";
      return {
        ok: false,
        error: (msg + authHint + hint).slice(0, 280),
        status: res.status,
        identicalTooSoon,
        quote,
        stake,
        odds,
        body,
        data,
        bumped,
        effectiveLiability: liability,
      };
    }

    return {
      ok: true,
      quote,
      stake,
      odds,
      liability,
      requestedLiability,
      bumped,
      side,
      data,
      api: base,
      body,
    };
  }

  function formatApiError(data, status) {
    if (!data) return `HTTP ${status}`;
    if (typeof data === "string") return data.slice(0, 200);
    const parts = [];
    if (data.message) parts.push(String(data.message));
    if (data.error && data.error !== data.message) parts.push(String(data.error));
    if (Array.isArray(data.errors)) {
      for (const e of data.errors) {
        parts.push(typeof e === "string" ? e : e?.message || JSON.stringify(e));
      }
    }
    if (data.offers && Array.isArray(data.offers)) {
      for (const o of data.offers) {
        if (o?.error || o?.message) parts.push(String(o.error || o.message));
      }
    }
    if (data.raw) parts.push(String(data.raw));
    if (!parts.length) {
      try {
        parts.push(JSON.stringify(data).slice(0, 180));
      } catch {
        parts.push(`HTTP ${status}`);
      }
    }
    return parts.filter(Boolean).join(" · ").slice(0, 240);
  }

  function pickOfferId(data, hint = {}) {
    if (!data) return "";
    const list = Array.isArray(data.offers)
      ? data.offers
      : Array.isArray(data.data?.offers)
        ? data.data.offers
        : Array.isArray(data)
          ? data
          : null;
    const sideWant = String(hint.side || "").toLowerCase();
    const oddsWant = Number(hint.odds);
    const stakeWant = Number(hint.stake);
    const runnerWant = String(hint.runnerId || hint["runner-id"] || "");
    const idOf = (o) =>
      String(
        o?.id ||
          o?.["offer-id"] ||
          o?.offerId ||
          o?.["offer_id"] ||
          o?.["bet-id"] ||
          o?.betId ||
          "",
      );

    if (list?.length) {
      // Mesmo lado + odd + runner + stake — evita pegar oferta antiga / outro lado
      const matched = list.filter((o) => {
        if (!idOf(o)) return false;
        const side = String(o.side || "").toLowerCase();
        if (sideWant && side && side !== sideWant) return false;
        if (runnerWant) {
          const rid = String(o["runner-id"] || o.runnerId || o["selection-id"] || "");
          if (rid && rid !== runnerWant) return false;
        }
        if (Number.isFinite(oddsWant) && oddsWant > 1) {
          const od = Number(o.odds ?? o["decimal-odds"] ?? 0);
          if (od && Math.abs(od - oddsWant) > 0.011) return false;
        }
        if (Number.isFinite(stakeWant) && stakeWant > 0) {
          const st = Number(o.stake ?? o["original-stake"] ?? o["remaining-stake"] ?? 0);
          if (st && Math.abs(st - stakeWant) > 0.02) return false;
        }
        return true;
      });
      if (matched.length) {
        // ID numérico maior ≈ oferta mais nova (evita 1º match antigo na lista)
        matched.sort((a, b) => {
          const na = Number(idOf(a)) || 0;
          const nb = Number(idOf(b)) || 0;
          if (na !== nb) return nb - na;
          const ta = Date.parse(a["created-at"] || a.createdAt || 0) || 0;
          const tb = Date.parse(b["created-at"] || b.createdAt || 0) || 0;
          return tb - ta;
        });
        return idOf(matched[0]);
      }

      // senão: última da lista (costuma ser a recém-criada)
      for (let i = list.length - 1; i >= 0; i--) {
        const id = idOf(list[i]);
        if (id) return id;
      }
    }
    return String(
      data.id ||
        data["offer-id"] ||
        data.offerId ||
        data["bet-id"] ||
        data.betId ||
        data.result?.id ||
        data.data?.id ||
        "",
    );
  }

  function normalizeOffer(raw) {
    if (!raw || typeof raw !== "object") return null;
    const remaining = Number(
      raw.remaining ?? raw["remaining-stake"] ?? raw.remainingStake ?? NaN,
    );
    const stake = Number(raw.stake ?? raw["original-stake"] ?? raw.originalStake ?? 0) || null;
    const orderOdds = Number(raw.odds ?? raw["decimal-odds"] ?? 0) || null;
    const matchedOdds = Number(
      raw["average-odds"] ??
        raw.averageOdds ??
        raw["matched-odds"] ??
        raw.matchedOdds ??
        raw["avg-odds"] ??
        raw["price-matched"] ??
        0,
    );
    const odds =
      matchedOdds > 1.01 ? matchedOdds : orderOdds > 1.01 ? orderOdds : null;
    const sizeMatched = Number(
      raw["size-matched"] ??
        raw.sizeMatched ??
        raw["matched-stake"] ??
        raw.matchedStake ??
        NaN,
    );
    let liability =
      Number(
        raw.liability ??
          raw["potential-liability"] ??
          raw.potentialLiability ??
          raw["size-liability"] ??
          raw["matched-liability"] ??
          raw.matchedLiability ??
          0,
      ) || null;
    const stakeForLiab =
      Number.isFinite(sizeMatched) && sizeMatched > 0
        ? sizeMatched
        : stake;
    // Com odd casada, resp real = stake_casado × (odd_casada − 1)
    if (stakeForLiab > 0 && odds > 1) {
      const calc = Math.round(stakeForLiab * (odds - 1) * 100) / 100;
      // Se API mandou liability de ordem (pior), prefere o cálculo com odd casada
      if (!liability || liability <= 0 || matchedOdds > 1.01) {
        liability = calc;
      }
    }
    return {
      id: String(raw.id || raw["offer-id"] || raw.offerId || raw["bet-id"] || raw.betId || ""),
      status: String(raw.status || "").toLowerCase(),
      side: String(raw.side || "").toLowerCase(),
      odds,
      orderOdds,
      matchedOdds: matchedOdds > 1.01 ? matchedOdds : null,
      stake,
      sizeMatched: Number.isFinite(sizeMatched) ? sizeMatched : null,
      liability,
      remaining: Number.isFinite(remaining) ? remaining : null,
      eventId: String(raw["event-id"] || raw.eventId || ""),
      marketId: String(raw["market-id"] || raw.marketId || ""),
      runnerId: String(raw["runner-id"] || raw.runnerId || raw["selection-id"] || ""),
      raw,
    };
  }

  /** open | matched | cancelled | unknown */
  function classifyOffer(offer) {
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
    if (remainingGone) {
      if (!st || ["open", "edited", "delayed", "pending", "matched"].includes(st)) {
        return "matched";
      }
      return "cancelled";
    }
    if (["open", "edited", "delayed", "pending"].includes(st)) return "open";
    if (!st && rem != null && rem > 0) return "open";
    return "unknown";
  }

  function offerFromPayload(data) {
    if (!data || typeof data !== "object") return null;
    if (Array.isArray(data.offers) && data.offers[0]) return normalizeOffer(data.offers[0]);
    if (Array.isArray(data) && data[0]) return normalizeOffer(data[0]);
    return normalizeOffer(
      data.offer || data.bet || data.data?.offer || data.data?.bet || data.data || data,
    );
  }

  async function getOffer(pageUrl, offerId, forceKind) {
    const id = String(offerId || "").trim();
    if (!id) return { ok: false, error: "sem offerId" };
    const kind = forceKind || siteKind(pageUrl);
    const base = apiBase(pageUrl, kind);
    const paths = [`/offers/${encodeURIComponent(id)}`, `/bets/${encodeURIComponent(id)}`];
    let lastError = "oferta não encontrada";
    for (const path of paths) {
      try {
        const res = await fetch(`${base}${path}`, {
          method: "GET",
          headers: headers(null, pageUrl, kind),
          credentials: "include",
          cache: "no-store",
        });
        const text = await res.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        if (res.status === 404) continue;
        if (!res.ok) {
          lastError = formatApiError(data, res.status);
          continue;
        }
        const offer = offerFromPayload(data);
        if (offer?.id) return { ok: true, offer, api: base, via: path };
      } catch (error) {
        lastError = String(error?.message || error);
      }
    }
    return { ok: false, error: lastError };
  }

  /** Corpos possíveis p/ DELETE /offers (API aceita DELETE na coleção). */
  function cancelOfferBodies(offerIds) {
    const ids = (Array.isArray(offerIds) ? offerIds : [offerIds])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    if (!ids.length) return [];
    return [
      { offers: ids.map((id) => ({ id })) },
      { "offer-ids": ids },
      { offerIds: ids },
      { ids },
      ids.length === 1 ? { id: ids[0] } : null,
      ids,
    ].filter(Boolean);
  }

  async function cancelOffers(opts = {}) {
    const ids = (Array.isArray(opts.offerIds) ? opts.offerIds : [opts.offerId || opts.id])
      .map((id) => String(id || "").trim())
      .filter(Boolean);
    if (!ids.length) return { ok: false, error: "sem offerId para cancelar" };

    const kind = opts.forceKind || siteKind(opts.pageUrl);
    const base = apiBase(opts.pageUrl, kind);
    const bodies = cancelOfferBodies(ids);
    const errors = [];

    for (const body of bodies) {
      try {
        const res = await fetch(`${base}/offers`, {
          method: "DELETE",
          headers: headers(opts.token || null, opts.pageUrl, kind),
          credentials: "include",
          body: JSON.stringify(body),
        });
        const text = await res.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = { raw: String(text).slice(0, 300) };
        }
        if (res.ok) {
          return { ok: true, data, base, body, offerIds: ids, via: "sw" };
        }
        errors.push({
          status: res.status,
          msg: formatApiError(data, res.status),
          body,
        });
      } catch (e) {
        errors.push({ error: String(e?.message || e), body });
      }
    }

    // Fallback: DELETE /offers/{id}
    for (const id of ids) {
      try {
        const res = await fetch(`${base}/offers/${encodeURIComponent(id)}`, {
          method: "DELETE",
          headers: headers(opts.token || null, opts.pageUrl, kind),
          credentials: "include",
        });
        const text = await res.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = { raw: String(text).slice(0, 300) };
        }
        if (res.ok) {
          return { ok: true, data, base, offerIds: ids, via: "sw-path" };
        }
        errors.push({
          status: res.status,
          msg: formatApiError(data, res.status),
          path: id,
        });
      } catch (e) {
        errors.push({ error: String(e?.message || e), path: id });
      }
    }

    const first = errors[0] || {};
    return {
      ok: false,
      error: first.msg || first.error || "Falha ao cancelar oferta",
      status: first.status,
      errors,
      offerIds: ids,
    };
  }

  async function listOffers(pageUrl, forceKind) {
    const kind = forceKind || siteKind(pageUrl);
    const base = apiBase(pageUrl, kind);
    const res = await fetch(`${base}/offers?offset=0&per-page=200`, {
      method: "GET",
      headers: headers(null, pageUrl, kind),
      credentials: "include",
      cache: "no-store",
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text.slice(0, 300) };
    }
    if (!res.ok) {
      return { ok: false, error: formatApiError(data, res.status), status: res.status };
    }
    const rawList = Array.isArray(data?.offers)
      ? data.offers
      : Array.isArray(data)
        ? data
        : Array.isArray(data?.data?.offers)
          ? data.data.offers
          : [];
    const offers = rawList.map(normalizeOffer).filter(Boolean);
    return { ok: true, offers, api: base };
  }

  const BALANCE_PATHS = [
    "/account",
    "/accounts",
    "/members",
    "/members/self",
    "/member",
    "/funds",
    "/balances",
    "/balance",
    "/wallet",
    "/wallets",
    "/available-funds",
    "/account/balance",
    "/accounts/balance",
    "/members/balance",
  ];

  /** Preferir disponível p/ apostar — nunca total da banca quando há exposure. */
  const AVAILABLE_KEYS = [
    "available-to-bet",
    "available_to_bet",
    "availableToBet",
    "available-funds",
    "available_funds",
    "availableFunds",
    "available-balance",
    "available_balance",
    "availableBalance",
    "available-amount",
    "availableAmount",
    "available",
  ];
  const TOTAL_BALANCE_KEYS = ["balance", "funds", "wallet", "credit", "saldo", "amount"];
  const EXPOSURE_KEYS = [
    "exposure",
    "total-exposure",
    "totalExposure",
    "open-exposure",
    "openExposure",
    "current-exposure",
    "currentExposure",
  ];
  const BALANCE_KEYS = [...AVAILABLE_KEYS, ...TOTAL_BALANCE_KEYS];
  const NEST_KEYS = ["account", "accounts", "wallet", "funds", "member", "user", "data", "result"];

  function asMoney(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) return Math.round(v * 100) / 100;
    if (typeof v === "string") {
      const parseMoneyFromText = (s) => {
        const trimmed = String(s || "").trim().replace(/\u00a0/g, " ");
        if (!trimmed) return null;
        // Recusa "user7104,47 R$" — login colado no valor. "user7 104,47 R$" segue válido.
        if (/[A-Za-zÀ-ÿ]\d+[.,]\d+/.test(trimmed)) return null;
        const candidates = [...trimmed.matchAll(/(?<![A-Za-zÀ-ÿ0-9])-?\d[\d.,]*/g)].map((m) => m[0]);
        if (!candidates.length) return null;
        const token = candidates.sort((a, b) => b.length - a.length)[0];
        if (!token) return null;
        const clean = token.replace(/[^0-9.,-]/g, "");
        if (!clean || clean === "-" || clean === "+" || clean === "." || clean === ",") return null;
        const partsComma = clean.split(",");
        const partsDot = clean.split(".");
        let normalized = "";
        const hasComma = clean.includes(",");
        const hasDot = clean.includes(".");
        if (hasComma && hasDot) {
          const commaLast = clean.lastIndexOf(",");
          const dotLast = clean.lastIndexOf(".");
          normalized =
            commaLast > dotLast
              ? clean.replace(/\./g, "").replace(",", ".")
              : clean.replace(/,/g, "");
        } else if (hasComma) {
          const canBeThousands = partsComma[0].length <= 3 && partsComma.slice(1).every((p) => /^\d{3}$/.test(p));
          const last = partsComma[partsComma.length - 1];
          normalized = canBeThousands
            ? partsComma.join("")
            : `${partsComma.slice(0, -1).join("")}.${last}`;
        } else if (hasDot) {
          const canBeThousands = partsDot[0].length <= 3 && partsDot.slice(1).every((p) => /^\d{3}$/.test(p));
          const last = partsDot[partsDot.length - 1];
          normalized = canBeThousands ? partsDot.join("") : `${partsDot.slice(0, -1).join("")}.${last}`;
        } else {
          normalized = clean;
        }
        const n = Number(normalized);
        return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
      };
      return parseMoneyFromText(v);
    }
    if (typeof v === "object") {
      for (const k of BALANCE_KEYS) {
        if (v[k] != null) {
          const n = asMoney(v[k]);
          if (n != null) return n;
        }
      }
    }
    return null;
  }

  function findMoneyByKeys(data, keys, depth = 0) {
    if (data == null || depth > 6) return null;
    if (typeof data !== "object") return null;
    for (const k of keys) {
      if (Object.prototype.hasOwnProperty.call(data, k)) {
        const n = asMoney(data[k]);
        if (n != null) return n;
      }
    }
    for (const nest of NEST_KEYS) {
      if (data[nest] != null) {
        const n = findMoneyByKeys(data[nest], keys, depth + 1);
        if (n != null) return n;
      }
    }
    if (Array.isArray(data)) {
      for (const item of data.slice(0, 20)) {
        const n = findMoneyByKeys(item, keys, depth + 1);
        if (n != null) return n;
      }
    }
    return null;
  }

  /** Retorna saldo OPERACIONAL (available-to-bet). */
  function extractBalanceInfo(data) {
    if (data == null) return null;
    if (typeof data !== "object") {
      const n = asMoney(data);
      return n == null ? null : { balance: n, available: n, total: n, exposure: null, source: "scalar" };
    }
    const available = findMoneyByKeys(data, AVAILABLE_KEYS);
    const total = findMoneyByKeys(data, TOTAL_BALANCE_KEYS);
    const exposure = findMoneyByKeys(data, EXPOSURE_KEYS);
    if (available != null) {
      return {
        balance: available,
        available,
        total: total != null ? total : available,
        exposure,
        source: "available",
      };
    }
    if (total != null && exposure != null) {
      const avail = Math.max(0, Math.round((total - exposure) * 100) / 100);
      return { balance: avail, available: avail, total, exposure, source: "balance-exposure" };
    }
    if (total != null) {
      return { balance: total, available: total, total, exposure, source: "balance" };
    }
    return null;
  }

  function extractBalance(data) {
    const info = extractBalanceInfo(data);
    return info ? info.balance : null;
  }

  /** Paths mais comuns primeiro — evita 14 GETs lentos no SW. */
  const FAST_BALANCE_PATHS = [
    "/account",
    "/members",
    "/funds",
    "/security/session",
    "/balances",
  ];

  async function fetchBalanceAlongPaths(pageUrl, forceKind, paths) {
    const kind = forceKind || siteKind(pageUrl);
    const base = apiBase(pageUrl, kind);
    const errors = [];
    const list = Array.isArray(paths) && paths.length ? paths : FAST_BALANCE_PATHS;
    for (const path of list) {
      try {
        const data = await getJson(`${base}${path}`, null, pageUrl, kind);
        const info = extractBalanceInfo(data);
        if (info && info.balance != null) {
          return {
            ok: true,
            balance: info.balance,
            available: info.available,
            total: info.total,
            exposure: info.exposure,
            source: info.source,
            currency: "BRL",
            via: "api",
            path,
            api: base,
            raw: data,
          };
        }
        errors.push(`${path}:sem campo`);
      } catch (e) {
        errors.push(`${path}:${e.status || e.message || e}`);
      }
    }
    return { ok: false, error: errors.slice(0, 6).join(" · ") || "saldo API não encontrado", api: base };
  }

  async function fetchBalanceFast(pageUrl, forceKind, paths) {
    return fetchBalanceAlongPaths(
      pageUrl,
      forceKind,
      Array.isArray(paths) && paths.length ? paths : FAST_BALANCE_PATHS,
    );
  }

  /** Fast paths primeiro; se falhar, tenta a lista completa. */
  async function fetchBalance(pageUrl, forceKind) {
    const fast = await fetchBalanceFast(pageUrl, forceKind);
    if (fast?.ok) return fast;
    return fetchBalanceAlongPaths(pageUrl, forceKind, BALANCE_PATHS);
  }

  /** Lê saldo do DOM (só funciona no contexto da página). */
  function scrapeBalanceFromDom(doc) {
    const root = (doc || (typeof document !== "undefined" ? document : null))?.body
      || (typeof document !== "undefined" ? document.documentElement : null);
    if (!root) return null;

    const candidates = [];
    const pushNum = (n, source) => {
      if (n == null || !Number.isFinite(n) || n < 0 || n > 5_000_000) return;
      candidates.push({ balance: Math.round(n * 100) / 100, source });
    };

    const parseBrl = (raw) => {
      const parseMoneyFromText = (value) => {
        const s = String(value || "").trim().replace(/\u00a0/g, " ");
        const candidates = [...s.matchAll(/-?\d[\d.,]*/g)].map((m) => m[0]);
        if (!candidates.length) return null;
        const token = candidates.sort((a, b) => b.length - a.length)[0];
        if (!token) return null;
        const clean = token.replace(/[^0-9.,-]/g, "");
        if (!clean || clean === "-" || clean === "+" || clean === "." || clean === ",") return null;
        const partsComma = clean.split(",");
        const partsDot = clean.split(".");
        let normalized = "";
        const hasComma = clean.includes(",");
        const hasDot = clean.includes(".");
        if (hasComma && hasDot) {
          const commaLast = clean.lastIndexOf(",");
          const dotLast = clean.lastIndexOf(".");
          normalized =
            commaLast > dotLast
              ? clean.replace(/\./g, "").replace(",", ".")
              : clean.replace(/,/g, "");
        } else if (hasComma) {
          const canBeThousands = partsComma[0].length <= 3 && partsComma.slice(1).every((p) => /^\d{3}$/.test(p));
          const last = partsComma[partsComma.length - 1];
          normalized = canBeThousands
            ? partsComma.join("")
            : `${partsComma.slice(0, -1).join("")}.${last}`;
        } else if (hasDot) {
          const canBeThousands = partsDot[0].length <= 3 && partsDot.slice(1).every((p) => /^\d{3}$/.test(p));
          const last = partsDot[partsDot.length - 1];
          normalized = canBeThousands ? partsDot.join("") : `${partsDot.slice(0, -1).join("")}.${last}`;
        } else {
          normalized = clean;
        }
        const amount = Number(normalized);
        return Number.isFinite(amount) ? amount : null;
      };

      const text = String(raw || "").replace(/\s+/g, " ").trim();
      const matches = [
        ...text.matchAll(/-?\d[\d.,]*\s*R\$/gi),
        ...text.matchAll(/R\$\s*-?\d[\d.,]*/gi),
      ];
      const values = matches.map((m) => parseMoneyFromText(m[0])).filter((n) => n != null);
      return values[0] ?? null;
    };

    try {
      const nodes = root.querySelectorAll(
        "[class*='balance' i], [class*='saldo' i], [class*='wallet' i], [class*='fund' i], [data-balance], [data-saldo], [aria-label*='saldo' i], [aria-label*='balance' i]",
      );
      for (const el of nodes) {
        pushNum(parseBrl(el.textContent || el.getAttribute("aria-label") || ""), "dom-attr");
      }
    } catch {
      /* selector :i pode falhar em engines antigas */
    }

    const blob = (root.innerText || "").replace(/\s+/g, " ");
    const labeled = [
      ...blob.matchAll(
        /(?:Saldo(?:\s*dispon[ií]vel)?|Dispon[ií]vel|Balance|Available(?:\s*funds)?)[^\dR$]{0,24}((?:R\$\s*-?\d[\d.,]*|-?\d[\d.,]*\s*R\$))/gi,
      ),
    ];
    for (const m of labeled) pushNum(parseBrl(m[1]), "dom-label");

    if (!candidates.length) return null;
    const pick =
      candidates.find(
        (c) => c.balance >= 1 && c.balance <= 500000 && c.source === "dom-attr",
      ) ||
      candidates.find((c) => c.balance >= 1 && c.balance <= 500000) ||
      candidates[0];
    return { ok: true, balance: pick.balance, currency: "BRL", via: pick.source };
  }

  self.__BA_MEXCHANGE__ = {
    GUEST_TOKEN,
    MIN_STAKE_BRL,
    siteKind,
    apiBase,
    kindFromAuthUrl,
    extractEventId,
    amountToApiStake,
    minLiabilityForOdds,
    liabilityFromStake,
    parseOverSelection,
    overRunnerLabel,
    extractLayOver,
    quoteLayOver,
    quoteLayScore,
    prepareOffer,
    placeOffer,
    cancelOfferBodies,
    cancelOffers,
    formatApiError,
    pickOfferId,
    normalizeOffer,
    classifyOffer,
    offerFromPayload,
    getOffer,
    listOffers,
    extractBalance,
    extractBalanceInfo,
    fetchBalance,
    fetchBalanceFast,
    scrapeBalanceFromDom,
    BALANCE_PATHS,
    FAST_BALANCE_PATHS,
  };
})();
