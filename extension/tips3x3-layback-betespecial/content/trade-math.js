/**
 * Lay → Back: lucro % sobre a RESPONSABILIDADE (igual ao tips3x3).
 *
 * profit = layStake × (1 − lay/back)
 * liability = layStake × (lay − 1)
 * profit/liability = targetPct
 * ⇒ back = lay / (1 − targetPct × (lay − 1))
 *
 * O Back teórico é arredondado PARA CIMA no próximo tick válido do exchange
 * (Matchbook/BetBra). Ex.: 7.68 → 7.8 (faixa 6–10, passo 0.2).
 *
 * Green: stakeBack = stakeLay × oddLay / oddBack
 */
(() => {
  function toPctDecimal(pct) {
    const n = Number(pct);
    if (!Number.isFinite(n) || n <= 0) return 0.001;
    // UI sempre em pontos percentuais: 1 = 1%, 0.1 = 0,1%
    return n / 100;
  }

  function fixTick(n) {
    if (!Number.isFinite(n)) return null;
    return Math.round(n * 100) / 100;
  }

  /**
   * Escada de ticks BetBra / Matchbook / Betfair (decimal).
   * 20–30: 1 · 30–50: 2 · 50–100: 5 · 100–1000: 10
   * (antes 30–50 usava passo 1 e gerava alvos inválidos, ex. 47 em vez de 48)
   */
  function tickSizeAt(odds) {
    const o = Number(odds);
    if (!Number.isFinite(o) || o <= 1) return 0.01;
    if (o < 2) return 0.01;
    if (o < 3) return 0.02;
    if (o < 4) return 0.05;
    if (o < 6) return 0.1;
    if (o < 10) return 0.2;
    if (o < 20) return 0.5;
    if (o < 30) return 1;
    if (o < 50) return 2;
    if (o < 100) return 5;
    if (o < 1000) return 10;
    return 20;
  }

  /** Menor odd válida da escada que seja >= target (arredonda para cima). */
  function ceilToTick(odds) {
    const target = Number(odds);
    if (!Number.isFinite(target) || target <= 1) return null;

    // Percorre a escada a partir de 1.01 até alcançar/passar o alvo.
    let x = 1.01;
    let guard = 0;
    while (x < target - 1e-9 && guard < 20000) {
      const step = tickSizeAt(x);
      x = fixTick(x + step);
      guard += 1;
    }
    return fixTick(x);
  }

  /**
   * Sobe ticks a partir de `from` até odd >= `target`.
   * Usado para Back de saída: garante meta % com odd colocável.
   */
  function nextTradableOdd(from, target) {
    const start = Number(from);
    const t = Number(target);
    if (!Number.isFinite(start) || start <= 1 || !Number.isFinite(t) || t <= 1) {
      return null;
    }
    if (start >= t - 1e-9) return ceilToTick(start) ?? fixTick(start);

    let odd = fixTick(start);
    let steps = 0;
    while (odd < t - 1e-9 && steps < 5000) {
      odd = fixTick(odd + tickSizeAt(odd));
      steps += 1;
    }
    return odd;
  }

  /** Distância em ticks entre duas odds (sempre ≥ 0). */
  function ticksBetween(fromOdds, toOdds) {
    const a = Number(fromOdds);
    const b = Number(toOdds);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a <= 1 || b <= 1) return NaN;
    if (Math.abs(a - b) < 1e-9) return 0;
    let x = Math.min(a, b);
    const hi = Math.max(a, b);
    let ticks = 0;
    while (x < hi - 1e-9 && ticks < 5000) {
      x = fixTick(Math.min(x + tickSizeAt(x), hi));
      ticks += 1;
    }
    return ticks;
  }

  /** Odd lay máxima em que a meta % ainda tem Back alvo válido. */
  function maxLayForProfitPct(profitPct = 1) {
    const p = toPctDecimal(profitPct);
    if (!(p > 0)) return null;
    // denom = 1 − p·(L−1) > 0.05 ⇒ L < 1 + 0.95/p
    const max = 1 + 0.95 / p;
    if (!(max > 1.01)) return null;
    return Math.floor(max * 100) / 100;
  }

  /**
   * Odd back alvo a partir do lay e % lucro sobre liability.
   * Calcula o teórico e sobe para o próximo tick válido (ceil).
   * Ex.: lay 7.2 @ 1% → teórico ~7.68 → tick 7.8
   * Ex.: lay 50 @ 1% → teórico ~98.04 → tick 100
   */
  function targetBackFromLay(layOdds, profitPct = 1) {
    const L = Number(layOdds);
    const p = toPctDecimal(profitPct);
    if (!Number.isFinite(L) || L <= 1.01) return null;
    const denom = 1 - p * (L - 1);
    if (denom <= 0.05) return null; // lucro pedido impossível nessa odd
    const raw = L / denom;
    const tick = nextTradableOdd(L, raw);
    return tick != null ? tick : ceilToTick(raw);
  }

  /** % lucro implícito sobre liability entre lay e back (ex.: 50→100). */
  function profitPctFromOdds(layOdds, backOdds) {
    const L = Number(layOdds);
    const B = Number(backOdds);
    if (!Number.isFinite(L) || !Number.isFinite(B) || L <= 1 || B <= 1) return null;
    const liabilityUnit = L - 1;
    if (!(liabilityUnit > 0)) return null;
    const edge = (1 - L / B) / liabilityUnit;
    if (!Number.isFinite(edge)) return null;
    return Math.round(edge * 10000) / 100; // em %
  }

  /** Stake de back para greening (API stake do lay). */
  function greenBackStake(layStake, layOdds, backOdds) {
    const S = Number(layStake);
    const L = Number(layOdds);
    const B = Number(backOdds);
    if (!Number.isFinite(S) || !Number.isFinite(L) || !Number.isFinite(B) || B <= 0) return null;
    return Math.round(((S * L) / B) * 100) / 100;
  }

  function greenProfit(layStake, layOdds, backOdds) {
    const backStake = greenBackStake(layStake, layOdds, backOdds);
    if (backStake == null) return null;
    return Math.round((layStake - backStake) * 100) / 100;
  }

  /** Total em que o Lay Over X.5 deve sair, um gol antes da liquidação. */
  function overStopAtTotal(overLine) {
    const line = Number(overLine);
    if (!Number.isFinite(line) || line < 1.5) return null;
    return Math.floor(line);
  }

  /** Hedge Back ainda necessário após fills parciais dos dois lados. */
  function residualBackStake(layWeighted, backWeighted, backOdds) {
    const lay = Number(layWeighted);
    const back = Number(backWeighted || 0);
    const odds = Number(backOdds);
    if (!Number.isFinite(lay) || lay < 0 || !Number.isFinite(back) || back < 0) {
      return null;
    }
    if (!Number.isFinite(odds) || odds <= 1.01) return null;
    return Math.round((Math.max(0, lay - back) / odds) * 100) / 100;
  }

  const api = {
    toPctDecimal,
    tickSizeAt,
    ceilToTick,
    nextTradableOdd,
    ticksBetween,
    maxLayForProfitPct,
    targetBackFromLay,
    profitPctFromOdds,
    greenBackStake,
    greenProfit,
    overStopAtTotal,
    residualBackStake,
  };

  if (typeof self !== "undefined") self.__BA_TRADE_MATH__ = api;
  if (typeof window !== "undefined") window.__BA_TRADE_MATH__ = api;
})();
