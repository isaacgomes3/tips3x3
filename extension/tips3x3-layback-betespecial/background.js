importScripts("content/mexchange.js", "content/trade-math.js");

// O build BetEspecial troca apenas esta constante. Toda descoberta de sessão,
// navegação e chamada de API deriva dela, evitando cruzar contas entre casas.
const DEFAULT_EXCHANGE_VENUE = "betespecial";
const EXTENSION_CONTROL_PRODUCT = "tips3x3-layback-betespecial-live";
const EXTENSION_CONTROL_VERSION = chrome.runtime.getManifest().version;

function exchangeVenueFromUrl(pageUrl) {
  const raw = String(pageUrl || "").toLowerCase();
  if (raw.includes("betespecial")) return "betespecial";
  if (raw.includes("betbra")) return "betbra";
  if (raw.includes("bolsadeaposta")) return "bolsa";
  return DEFAULT_EXCHANGE_VENUE;
}

function exchangeApiBases(pageUrl, forceKind) {
  const mx = self.__BA_MEXCHANGE__;
  const kind = forceKind || exchangeVenueFromUrl(pageUrl);
  if (kind === "betespecial") {
    return [mx.apiBase(pageUrl, "betespecial")];
  }
  return [
    mx.apiBase(pageUrl, kind),
    mx.apiBase(pageUrl, kind === "betbra" ? "bolsa" : "betbra"),
  ].filter((value, index, list) => list.indexOf(value) === index);
}

function exchangeCookieDomains(pageUrl) {
  const kind = exchangeVenueFromUrl(pageUrl);
  if (kind === "betespecial") {
    return [
      "betespecial.bet.br",
      ".betespecial.bet.br",
      "mexchange.betespecial.bet.br",
      "mexchange-api.betespecial.bet.br",
    ];
  }
  if (kind === "betbra") {
    return [
      "betbra.bet.br",
      ".betbra.bet.br",
      "mexchange.betbra.bet.br",
      "mexchange-api.betbra.bet.br",
    ];
  }
  return [
    "bolsadeaposta.bet.br",
    ".bolsadeaposta.bet.br",
    "mexchange.bolsadeaposta.bet.br",
    "mexchange-api.bolsadeaposta.bet.br",
  ];
}

function exchangeTabPatterns() {
  const venue = DEFAULT_EXCHANGE_VENUE === "betespecial" ? "betespecial" : "betbra";
  return [
    `https://${venue}.bet.br/*`,
    `https://www.${venue}.bet.br/*`,
    `https://mexchange.${venue}.bet.br/*`,
  ];
}

chrome.runtime.onInstalled.addListener((details) => {
  // Só defaults na instalação limpa — update NÃO sobrescreve preferências do user.
  if (details.reason === "install") {
    chrome.storage.sync.set({
      enabled: false,
      oddsPolicy: "any",
      warmup: true,
      stripBarriers: true,
      panelVisible: true,
      betSide: "lay",
      preferredMarket: "lay_3_3",
      enabledMarkets: {
        lay_3_3: true,
        lay_qov: true,
        lay_eventos_raros: false,
        lay_lucro_certo: false,
        lay_over_35: false,
        lay_over_45: false,
        lay_over_limit_pressure: true,
      },
      savedStake: "100",
      stakeMode: "percent",
      bankrollPct: 5,
      soundAlerts: true,
      stakePct: 5,
      stakeFixedEr: "500",
      stakeFixedLc: "1001",
      reservedLucroCerto: "1001",
      stakePctOver: 5,
      stakePctOver45: 5,
      stakePctQov: 5,
      stakePctLolp: 5,
      localOverrides: {},
      stakePct33DefaultV1: true,
      stakeFixedLcDefaultV1: true,
      reservedLcDefaultV1: true,
      markets33OnlyDefaultV1: true,
      marketsEventosRarosV1: true,
      marketsQovAutoV1: true,
      autoApplyStake: true,
      useApi: true,
      flowMode: "lay_back",
      profitPct: 1,
      layTargetOdds: "50",
      autoBack: true,
      reofferIfCancelled: true,
      maxReoffers: 15,
    });
  }
  try {
    chrome.alarms.create("tips3x3-ext-signal-poll", { periodInMinutes: 0.5 });
  } catch {
    /* ignore */
  }
});

function pingBolsaTab(tabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(tabId, { type: "BA_PING" }, (r) => {
        if (chrome.runtime.lastError) {
          resolve(false);
          return;
        }
        resolve(!!r?.ok);
      });
    } catch {
      resolve(false);
    }
  });
}

async function showPanelOnTab(tabId) {
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["content/inject.css"],
    });
  } catch {
    /* ok */
  }

  // Se o content_script já está vivo, NÃO re-injetar bolsa.js
  // (re-inject = 2º painel + 2 listeners → "identical bet so quickly").
  let alive = await pingBolsaTab(tabId);
  if (!alive) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [
          "content/brand-config.js",
          "content/trade-math.js",
          "content/hud-ui.js",
          "content/bolsa.js",
          "content/hud-controller.js",
        ],
      });
    } catch (err) {
      console.warn("[Bolsa Manual] inject failed", err);
      throw err;
    }

    for (let i = 0; i < 12; i++) {
      alive = await pingBolsaTab(tabId);
      if (alive) break;
      await new Promise((r) => setTimeout(r, 250));
    }
  }

  try {
    await chrome.tabs.sendMessage(tabId, { type: "BA_SHOW_PANEL" });
  } catch {
    await new Promise((r) => setTimeout(r, 200));
    await chrome.tabs.sendMessage(tabId, { type: "BA_SHOW_PANEL" });
  }
}

async function injectSlipApi(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    files: ["content/slip-main.js"],
  });
}

async function callSlipAllFrames(tabId, method, args) {
  await injectSlipApi(tabId);
  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: (methodName, fnArgs) => {
      const api = window.__BA_SLIP__;
      if (!api || typeof api[methodName] !== "function") {
        return { ok: false, error: "api ausente", count: 0 };
      }
      return api[methodName](...fnArgs);
    },
    args: [method, args],
  });

  const list = (results || []).map((r) => r.result).filter(Boolean);
  return list;
}

async function findSessionToken(pageUrl) {
  const mx = self.__BA_MEXCHANGE__;
  const domains = exchangeCookieDomains(pageUrl);

  const bag = [];
  for (const domain of domains) {
    try {
      const list = await chrome.cookies.getAll({ domain });
      for (const c of list || []) bag.push(c);
    } catch {
      /* ignore */
    }
  }

  try {
    const all = await chrome.cookies.getAll({});
    for (const c of all || []) {
      const venuePattern =
        exchangeVenueFromUrl(pageUrl) === "betespecial"
          ? /betespecial|mexchange|matchbook/i
          : /bolsa|betbra|mexchange|matchbook/i;
      if (venuePattern.test(`${c.domain} ${c.name}`)) bag.push(c);
    }
  } catch {
    /* ignore */
  }

  // dedupe
  const seen = new Set();
  const cookies = bag.filter((c) => {
    const k = `${c.domain}|${c.name}|${c.value}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const isGuest = (v) => !v || v === mx.GUEST_TOKEN;
  const looksSession = (c) => {
    if (isGuest(c.value)) return false;
    if (c.name === "session-token") return true;
    if (/^session[-_]?token$/i.test(c.name)) return true;
    if (/session/i.test(c.name) && c.value.length > 12) return true;
    // padrão conta_hash (ex.: 577717_abc...)
    if (/^\d{3,}_[a-f0-9]{8,}$/i.test(c.value)) return true;
    return false;
  };

  const hit = cookies.find(looksSession);
  const debug = cookies
    .map((c) => `${c.name}@${c.domain}`)
    .filter((s, i, a) => a.indexOf(s) === i)
    .slice(0, 25);

  if (hit) return { token: hit.value, from: hit.domain || pageUrl, name: hit.name, debug };

  return { token: "", from: "", debug };
}

/** Lê session-token / localStorage nos frames da aba. */
async function findSessionInTab(tabId) {
  const mx = self.__BA_MEXCHANGE__;
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: "MAIN",
      func: () => {
        const out = { href: location.href, token: "", keys: [] };
        try {
          const m = String(document.cookie || "").match(/(?:^|;\s*)session-token=([^;]+)/i);
          if (m) out.token = decodeURIComponent(m[1]);
        } catch {
          /* ignore */
        }
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i) || "";
            if (/session|token|auth|user/i.test(k)) {
              out.keys.push(k);
              if (!out.token && /session/i.test(k)) {
                const v = localStorage.getItem(k);
                if (v && v.length > 12 && v.length < 200) out.token = v.replace(/^"|"$/g, "");
              }
            }
          }
        } catch {
          /* ignore */
        }
        return out;
      },
    });
    const list = (results || []).map((r) => r.result).filter(Boolean);
    const hit = list.find((x) => x.token && x.token !== mx.GUEST_TOKEN);
    return {
      token: hit?.token || "",
      from: hit?.href || "",
      frames: list.map((x) => ({ href: x.href, has: !!x.token, keys: x.keys })),
    };
  } catch (e) {
    return { token: "", from: "", error: String(e?.message || e) };
  }
}

/** Garante cookie no host da API (fetch do SW). */
async function ensureApiCookie(token, forceKind) {
  const kind = forceKind || DEFAULT_EXCHANGE_VENUE;
  const urls =
    kind === "betespecial"
      ? [
          "https://mexchange-api.betespecial.bet.br/",
          "https://mexchange.betespecial.bet.br/",
          "https://betespecial.bet.br/",
        ]
      : kind === "betbra"
      ? [
          "https://mexchange-api.betbra.bet.br/",
          "https://mexchange.betbra.bet.br/",
          "https://betbra.bet.br/",
        ]
      : [
          "https://mexchange-api.bolsadeaposta.bet.br/",
          "https://mexchange.bolsadeaposta.bet.br/",
          "https://bolsadeaposta.bet.br/",
        ];

  for (const url of urls) {
    try {
      await chrome.cookies.set({
        url,
        name: "session-token",
        value: token,
        path: "/",
        secure: true,
      });
    } catch {
      /* ignore */
    }
  }
}

/** Lista ofertas abertas via frames / isolated / SW. */
async function listOffersForTab(tabId, pageUrl, forceKind) {
  const bases = exchangeApiBases(pageUrl, forceKind);

  // 1) MAIN frames
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: "MAIN",
      func: async (apiBases) => {
        for (const base of apiBases) {
          try {
            const res = await fetch(`${base}/offers?offset=0&per-page=200`, {
              method: "GET",
              credentials: "include",
              headers: { Accept: "application/json" },
              cache: "no-store",
            });
            const data = await res.json().catch(() => null);
            if (res.ok) return { ok: true, data, base, href: location.href };
          } catch {
            /* next */
          }
        }
        return { ok: false, error: "frames sem /offers" };
      },
      args: [bases],
    });
    const win = (results || []).map((r) => r.result).find((x) => x?.ok);
    if (win) {
      const rawList = Array.isArray(win.data?.offers)
        ? win.data.offers
        : Array.isArray(win.data)
          ? win.data
          : [];
      return {
        ok: true,
        offers: rawList.map(mx.normalizeOffer).filter(Boolean),
        via: "page-frame",
        api: win.base,
      };
    }
  } catch {
    /* continue */
  }

  // 2) Isolated
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "ISOLATED",
      func: async (apiBases) => {
        for (const base of apiBases) {
          try {
            const res = await fetch(`${base}/offers?offset=0&per-page=200`, {
              method: "GET",
              credentials: "include",
              headers: { Accept: "application/json" },
              cache: "no-store",
            });
            const data = await res.json().catch(() => null);
            if (res.ok) return { ok: true, data, base };
          } catch {
            /* next */
          }
        }
        return { ok: false };
      },
      args: [bases],
    });
    const win = results?.[0]?.result;
    if (win?.ok) {
      const rawList = Array.isArray(win.data?.offers)
        ? win.data.offers
        : Array.isArray(win.data)
          ? win.data
          : [];
      return {
        ok: true,
        offers: rawList.map(mx.normalizeOffer).filter(Boolean),
        via: "isolated",
        api: win.base,
      };
    }
  } catch {
    /* continue */
  }

  // 3) SW
  return mx.listOffers(pageUrl, forceKind);
}

async function getOfferForTab(tabId, pageUrl, offerId, forceKind) {
  const id = String(offerId || "").trim();
  if (!id) return { ok: false, error: "sem offerId" };
  const mx = self.__BA_MEXCHANGE__;
  const bases = exchangeApiBases(pageUrl, forceKind);
  const paths = [
    `/offers/${encodeURIComponent(id)}`,
    `/bets/${encodeURIComponent(id)}`,
  ];

  const readFromFrames = async (world, allFrames) => {
    const results = await chrome.scripting.executeScript({
      target: allFrames ? { tabId, allFrames: true } : { tabId },
      world,
      func: async (apiBases, offerPaths) => {
        for (const base of apiBases) {
          for (const path of offerPaths) {
            try {
              const res = await fetch(`${base}${path}`, {
                method: "GET",
                credentials: "include",
                headers: { Accept: "application/json" },
                cache: "no-store",
              });
              const data = await res.json().catch(() => null);
              if (res.status === 404) continue;
              if (res.ok && data) return { ok: true, data, base, path };
            } catch {
              /* next */
            }
          }
        }
        return { ok: false };
      },
      args: [bases, paths],
    });
    return (results || []).map((r) => r.result).find((x) => x?.ok) || null;
  };

  try {
    const win = await readFromFrames("MAIN", true);
    const offer = win ? mx.offerFromPayload(win.data) : null;
    if (offer?.id) return { ok: true, offer, via: "page-frame", api: win.base };
  } catch {
    /* continue */
  }

  try {
    const win = await readFromFrames("ISOLATED", false);
    const offer = win ? mx.offerFromPayload(win.data) : null;
    if (offer?.id) return { ok: true, offer, via: "isolated", api: win.base };
  } catch {
    /* continue */
  }

  return mx.getOffer(pageUrl, id, forceKind);
}

/** Último path/base que funcionou — evita varrer 14 endpoints toda vez. */
const _balPathCache = Object.create(null);

const FAST_BALANCE_PATHS = [
  "/account",
  "/members",
  "/funds",
  "/security/session",
  "/balances",
];

async function readBalanceHookOnly(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: "MAIN",
      func: () => {
        const n = Number(window.__BA_LAST_BALANCE__);
        if (!Number.isFinite(n) || n < 0) return null;
        const meta = window.__BA_LAST_BALANCE_META__ || {};
        if (n === 0 && meta.source !== "available") return null;
        return {
          ok: true,
          balance: n,
          via: "fetch-hook",
          source: meta.source || "",
          href: location.href,
        };
      },
    });
    return (results || []).map((r) => r.result).find((x) => x?.ok && x.balance != null) || null;
  } catch {
    return null;
  }
}

/**
 * Busca saldo na página: paths em paralelo + timeout curto.
 * Primeiro sucesso com available-to-bet vence.
 */
async function fetchBalancePageApi(tabId, bases, paths, opts = {}) {
  const allFrames = opts.allFrames === true;
  const timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 2200;
  try {
    const results = await chrome.scripting.executeScript({
      target: allFrames ? { tabId, allFrames: true } : { tabId },
      world: "MAIN",
      func: async (apiBases, apiPaths, overallMs) => {
        const availableKeys = [
          "available-to-bet",
          "available_to_bet",
          "availableToBet",
          "available-funds",
          "available_funds",
          "availableFunds",
          "available-balance",
          "availableBalance",
          "available-amount",
          "availableAmount",
          "available",
        ];
        const totalKeys = ["balance", "funds", "wallet", "credit", "saldo", "amount"];
        const exposureKeys = [
          "exposure",
          "total-exposure",
          "totalExposure",
          "open-exposure",
          "openExposure",
          "current-exposure",
          "currentExposure",
        ];
        const nestKeys = [
          "account",
          "accounts",
          "wallet",
          "funds",
          "member",
          "user",
          "data",
          "result",
        ];
        const parseMoneyFromText = (raw) => {
          if (typeof raw === "number") {
            return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) / 100 : null;
          }
          const s = String(raw || "").trim().replace(/\u00a0/g, " ");
          if (!s) return null;
          const tokens = [...s.matchAll(/-?\d[\d.,]*/g)].map((m) => m[0]);
          if (!tokens.length) return null;
          const token = tokens.sort((a, b) => b.length - a.length)[0];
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
            const lastComma = partsComma[partsComma.length - 1];
            normalized = canBeThousands
              ? partsComma.join("")
              : `${partsComma.slice(0, -1).join("")}.${lastComma}`;
          } else if (hasDot) {
            const canBeThousands = partsDot[0].length <= 3 && partsDot.slice(1).every((p) => /^\d{3}$/.test(p));
            const lastDot = partsDot[partsDot.length - 1];
            normalized = canBeThousands ? partsDot.join("") : `${partsDot.slice(0, -1).join("")}.${lastDot}`;
          } else {
            normalized = clean;
          }
          const amount = Number(normalized);
          return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : null;
        };
        const asMoney = (v) => parseMoneyFromText(v);
        const findByKeys = (data, keys, depth = 0) => {
          if (data == null || depth > 6 || typeof data !== "object") return null;
          for (const k of keys) {
            if (data[k] != null) {
              const n = asMoney(data[k]);
              if (n != null) return n;
            }
          }
          for (const nest of nestKeys) {
            if (data[nest] != null) {
              const n = findByKeys(data[nest], keys, depth + 1);
              if (n != null) return n;
            }
          }
          if (Array.isArray(data)) {
            for (const item of data.slice(0, 12)) {
              const n = findByKeys(item, keys, depth + 1);
              if (n != null) return n;
            }
          }
          return null;
        };
        const extractInfo = (data) => {
          if (data == null) return null;
          if (typeof data !== "object") {
            const n = asMoney(data);
            return n == null ? null : { balance: n, source: "scalar" };
          }
          const available = findByKeys(data, availableKeys);
          const total = findByKeys(data, totalKeys);
          const exposure = findByKeys(data, exposureKeys);
          if (available != null) {
            return {
              balance: available,
              available,
              total,
              exposure,
              source: "available",
            };
          }
          if (total != null && exposure != null) {
            const avail = Math.max(0, Math.round((total - exposure) * 100) / 100);
            return {
              balance: avail,
              available: avail,
              total,
              exposure,
              source: "balance-exposure",
            };
          }
          if (total != null) {
            return {
              balance: total,
              available: total,
              total,
              exposure,
              source: "balance",
            };
          }
          return null;
        };

        const tryOne = async (base, path) => {
          const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
          const timer = setTimeout(() => {
            try {
              ctrl?.abort();
            } catch {
              /* ignore */
            }
          }, 1400);
          try {
            const res = await fetch(`${base}${path}`, {
              method: "GET",
              credentials: "include",
              headers: { Accept: "application/json" },
              cache: "no-store",
              signal: ctrl?.signal,
            });
            if (!res.ok) return null;
            const data = await res.json().catch(() => null);
            const info = extractInfo(data);
            if (!info || info.balance == null || !Number.isFinite(info.balance)) return null;
            return {
              ok: true,
              balance: info.balance,
              available: info.available,
              total: info.total,
              exposure: info.exposure,
              source: info.source,
              currency: "BRL",
              via: "page-api",
              path,
              api: base,
            };
          } catch {
            return null;
          } finally {
            clearTimeout(timer);
          }
        };

        const tasks = [];
        for (const base of apiBases) {
          for (const path of apiPaths) {
            tasks.push(tryOne(base, path));
          }
        }

        return await new Promise((resolve) => {
          let left = tasks.length;
          let settled = false;
          let best = null;
          if (!tasks.length) {
            resolve({ ok: false, error: "sem paths" });
            return;
          }
          const finish = (hit) => {
            if (settled) return;
            settled = true;
            resolve(hit || { ok: false, error: "frames sem saldo" });
          };
          const watchdog = setTimeout(() => finish(best), overallMs);
          for (const t of tasks) {
            t.then((r) => {
              if (!r?.ok) {
                if (--left <= 0) {
                  clearTimeout(watchdog);
                  finish(best);
                }
                return;
              }
              if (r.source === "available") {
                clearTimeout(watchdog);
                finish(r);
                return;
              }
              if (!best) best = r;
              else if (r.source === "balance-exposure" && best.source === "balance") {
                best = r;
              }
              if (--left <= 0) {
                clearTimeout(watchdog);
                finish(best);
              }
            });
          }
        });
      },
      args: [bases, paths, timeoutMs],
    });
    const hit = (results || [])
      .map((r) => r.result)
      .find((x) => x?.ok && x.balance != null && Number.isFinite(Number(x.balance)));
    return hit || null;
  } catch {
    return null;
  }
}

async function readBalanceDomLight(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
      const root = document.body || document.documentElement;
        if (!root) return null;
        const parseBrl = (raw) => {
          const parseMoneyFromText = (value) => {
            const s = String(value || "").trim().replace(/\u00a0/g, " ");
            if (!s) return null;
            const tokens = [...s.matchAll(/-?\d[\d.,]*/g)].map((m) => m[0]);
            if (!tokens.length) return null;
            const token = tokens.sort((a, b) => b.length - a.length)[0];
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
            return Number.isFinite(amount) && amount >= 0 ? amount : null;
          };
          return parseMoneyFromText(raw);
        };
        const blob = (root.innerText || "").replace(/\s+/g, " ").slice(0, 4000);
        const reAvail =
          /(?:Saldo\s*dispon[ií]vel|Dispon[ií]vel(?:\s*para\s*apostar)?|Available(?:\s*to\s*bet)?)[^\dR$]{0,32}(R\$\s*-?\d[\d.,]*|-?\d[\d.,]*\s*R\$)/gi;
        let m;
        while ((m = reAvail.exec(blob))) {
          const n = parseBrl(m[1]);
          if (n != null && n >= 0) {
            return {
              ok: true,
              balance: Math.round(n * 100) / 100,
              currency: "BRL",
              via: "dom-available",
            };
          }
        }
        const re =
          /(?:Saldo(?:\s*da\s*conta)?|Balance|Carteira|Wallet)[^\dR$]{0,24}(R\$\s*-?\d[\d.,]*|-?\d[\d.,]*\s*R\$)/gi;
        while ((m = re.exec(blob))) {
          const n = parseBrl(m[1]);
          if (n != null && n > 0 && n <= 50_000) {
            return {
              ok: true,
              balance: Math.round(n * 100) / 100,
              currency: "BRL",
              via: "dom-label",
            };
          }
        }
        return null;
      },
    });
    return (results || []).map((r) => r.result).find((x) => x?.ok) || null;
  } catch {
    return null;
  }
}

/**
 * Saldo OPERACIONAL (available-to-bet) — caminho rápido:
 * hook → API main-frame (poucos paths em paralelo) → SW → iframes → DOM leve.
 */
async function readBalanceForTab(tabId, pageUrl, forceKind) {
  const mx = self.__BA_MEXCHANGE__;
  const kind = forceKind || exchangeVenueFromUrl(pageUrl);
  const venueBases = exchangeApiBases(pageUrl, kind);
  const primary = venueBases[0];
  const alt = venueBases[1] || null;
  const cached = _balPathCache[kind] || null;
  const fastPaths = [
    ...(cached?.path ? [cached.path] : []),
    ...FAST_BALANCE_PATHS,
  ].filter((v, i, a) => a.indexOf(v) === i);

  // 0) hook já capturado pela página — instantâneo
  const hook = await readBalanceHookOnly(tabId);
  if (hook) return hook;

  // 1) main frame + base certa + paths curtos em paralelo
  const mainHit = await fetchBalancePageApi(tabId, [primary], fastPaths, {
    allFrames: false,
    timeoutMs: 2200,
  });
  if (mainHit) {
    _balPathCache[kind] = { path: mainHit.path, api: mainHit.api };
    return mainHit;
  }

  // 2) base alternativa (só 2 paths)
  if (alt && alt !== primary) {
    const altHit = await fetchBalancePageApi(
      tabId,
      [alt],
      cached?.path ? [cached.path, "/account"] : ["/account", "/members"],
      { allFrames: false, timeoutMs: 1800 },
    );
    if (altHit) {
      _balPathCache[kind] = { path: altHit.path, api: altHit.api };
      return altHit;
    }
  }

  // 3) SW + cookie (paths rápidos)
  try {
    const { token, from } = await findSessionToken(pageUrl);
    const k = mx.kindFromAuthUrl(from) || kind;
    if (token) await ensureApiCookie(token, k);
    if (typeof mx.fetchBalanceFast === "function") {
      const swFast = await mx.fetchBalanceFast(pageUrl, k, fastPaths);
      if (swFast?.ok && swFast.balance != null) {
        _balPathCache[kind] = { path: swFast.path, api: swFast.api };
        return swFast;
      }
    }
    const sw = await mx.fetchBalance(pageUrl, k);
    if (sw?.ok && sw.balance != null && Number.isFinite(Number(sw.balance))) {
      if (sw.path) _balPathCache[kind] = { path: sw.path, api: sw.api };
      return sw;
    }
  } catch {
    /* continue */
  }

  // 4) iframes (só se main falhou)
  const frameHit = await fetchBalancePageApi(tabId, [primary], ["/account", "/members"], {
    allFrames: true,
    timeoutMs: 2000,
  });
  if (frameHit) {
    _balPathCache[kind] = { path: frameHit.path, api: frameHit.api };
    return frameHit;
  }

  // 5) DOM leve (último recurso)
  const dom = await readBalanceDomLight(tabId);
  if (dom) return dom;

  return { ok: false, error: "saldo não encontrado" };
}

function withOfferId(payload, mx, hint = {}) {
  const offerId = mx.pickOfferId(payload.data, {
    side: hint.side || payload.side,
    odds: hint.odds || payload.odds,
    stake: hint.stake || payload.stake,
    runnerId: hint.runnerId || payload.runnerId || payload.quote?.runnerId,
  });
  return { ...payload, offerId: offerId || payload.offerId || "" };
}

/** POST via isolated world (extensão ignora CORS; manda cookies do host da API). */
async function placeOfferIsolated(tabId, body, pageUrl) {
  const bases = exchangeApiBases(pageUrl);

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: async (apiBases, offerBody) => {
      const errors = [];
      for (const base of apiBases) {
        try {
          const res = await fetch(`${base}/offers`, {
            method: "POST",
            credentials: "include",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(offerBody),
          });
          const text = await res.text();
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = { raw: String(text).slice(0, 300) };
          }
          if (res.ok) return { ok: true, data, base, status: res.status };
          errors.push({
            status: res.status,
            base,
            msg: data?.message || data?.error || String(text).slice(0, 120),
          });
        } catch (e) {
          errors.push({ error: String(e?.message || e), base });
        }
      }
      return { ok: false, errors };
    },
    args: [bases, body],
  });

  const res = results?.[0]?.result;
  if (!res) return { ok: false, error: "isolated fetch sem resultado" };
  if (res.ok) return res;
  const first = res.errors?.[0] || {};
  return {
    ok: false,
    error: first.msg || first.error || (first.status ? `HTTP ${first.status}` : "isolated falhou"),
    status: first.status,
    errors: res.errors,
  };
}

/** DELETE /offers no MAIN world (cookies da página) — tenta vários formatos de body. */
async function cancelOfferInPageFrames(tabId, offerIds, pageUrl) {
  const mx = self.__BA_MEXCHANGE__;
  const bases = exchangeApiBases(pageUrl);
  const bodies = mx.cancelOfferBodies(offerIds);

  const results = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: async (apiBases, cancelBodies, ids) => {
      const href = location.href;
      const errors = [];
      for (const base of apiBases) {
        for (const body of cancelBodies) {
          try {
            const res = await fetch(`${base}/offers`, {
              method: "DELETE",
              credentials: "include",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
              },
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
              return { ok: true, data, base, href, status: res.status, body };
            }
            errors.push({
              status: res.status,
              base,
              msg: data?.message || data?.error || String(text).slice(0, 120),
            });
          } catch (e) {
            errors.push({ error: String(e?.message || e), base });
          }
        }
        for (const id of ids) {
          try {
            const res = await fetch(`${base}/offers/${encodeURIComponent(id)}`, {
              method: "DELETE",
              credentials: "include",
              headers: { Accept: "application/json" },
            });
            const text = await res.text();
            let data = null;
            try {
              data = text ? JSON.parse(text) : null;
            } catch {
              data = { raw: String(text).slice(0, 300) };
            }
            if (res.ok) {
              return { ok: true, data, base, href, status: res.status, path: id };
            }
            errors.push({
              status: res.status,
              base,
              msg: data?.message || data?.error || String(text).slice(0, 120),
              path: id,
            });
          } catch (e) {
            errors.push({ error: String(e?.message || e), base, path: id });
          }
        }
      }
      return { ok: false, errors, href };
    },
    args: [bases, bodies, offerIds.map(String)],
  });

  const win = (results || []).map((r) => r.result).find((x) => x?.ok);
  if (win) return win;
  const first = (results || []).map((r) => r.result).find((x) => x?.errors)?.errors?.[0] || {};
  return {
    ok: false,
    error: first.msg || first.error || (first.status ? `HTTP ${first.status}` : "cancel frames falhou"),
    status: first.status,
  };
}

async function cancelOfferIsolated(tabId, offerIds, pageUrl) {
  const mx = self.__BA_MEXCHANGE__;
  const bases = exchangeApiBases(pageUrl);
  const bodies = mx.cancelOfferBodies(offerIds);

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: async (apiBases, cancelBodies, ids) => {
      const errors = [];
      for (const base of apiBases) {
        for (const body of cancelBodies) {
          try {
            const res = await fetch(`${base}/offers`, {
              method: "DELETE",
              credentials: "include",
              headers: {
                Accept: "application/json",
                "Content-Type": "application/json",
              },
              body: JSON.stringify(body),
            });
            const text = await res.text();
            let data = null;
            try {
              data = text ? JSON.parse(text) : null;
            } catch {
              data = { raw: String(text).slice(0, 300) };
            }
            if (res.ok) return { ok: true, data, base, status: res.status, body };
            errors.push({
              status: res.status,
              base,
              msg: data?.message || data?.error || String(text).slice(0, 120),
            });
          } catch (e) {
            errors.push({ error: String(e?.message || e), base });
          }
        }
        for (const id of ids) {
          try {
            const res = await fetch(`${base}/offers/${encodeURIComponent(id)}`, {
              method: "DELETE",
              credentials: "include",
              headers: { Accept: "application/json" },
            });
            const text = await res.text();
            let data = null;
            try {
              data = text ? JSON.parse(text) : null;
            } catch {
              data = { raw: String(text).slice(0, 300) };
            }
            if (res.ok) return { ok: true, data, base, status: res.status, path: id };
            errors.push({
              status: res.status,
              base,
              msg: data?.message || data?.error || String(text).slice(0, 120),
            });
          } catch (e) {
            errors.push({ error: String(e?.message || e), base });
          }
        }
      }
      return { ok: false, errors };
    },
    args: [bases, bodies, offerIds.map(String)],
  });

  const res = results?.[0]?.result;
  if (!res) return { ok: false, error: "isolated cancel sem resultado" };
  if (res.ok) return res;
  const first = res.errors?.[0] || {};
  return {
    ok: false,
    error: first.msg || first.error || (first.status ? `HTTP ${first.status}` : "isolated cancel falhou"),
    status: first.status,
  };
}

/** POST /offers no MAIN world — um único frame do exchange (evita multi-POST = identical bet). */
async function placeOfferInPageFrames(tabId, body, pageUrl) {
  const bases = exchangeApiBases(pageUrl);

  // Descobre frames do exchange sem postar.
  const probe = await chrome.scripting.executeScript({
    target: { tabId, allFrames: true },
    world: "MAIN",
    func: () => {
      const href = location.href;
      const isMx =
        /mexchange\./i.test(href) ||
        /\/exchange/i.test(href) ||
        /\/b\//i.test(href) ||
        /bolsadeaposta\.bet\.br\/b\//i.test(href) ||
        /betbra\.bet\.br\/b\//i.test(href) ||
        /betespecial\.bet\.br\/b\//i.test(href);
      return { href, isMx, frameId: 0 };
    },
  });

  const mxFrames = (probe || [])
    .filter((r) => r?.result?.isMx)
    .sort((a, b) => {
      // Prefere o frame da URL atual / mexchange
      const ah = String(a.result?.href || "");
      const bh = String(b.result?.href || "");
      const score = (h) =>
        (/mexchange\./i.test(h) ? 0 : 2) + (/\/exchange|\/b\//i.test(h) ? 0 : 1);
      return score(ah) - score(bh);
    });

  const targetFrameId = mxFrames[0]?.frameId;
  if (targetFrameId == null && !mxFrames.length) {
    return {
      ok: false,
      error: "Nenhum frame do exchange para POST /offers",
      framesTried: 0,
    };
  }

  const results = await chrome.scripting.executeScript({
    target:
      targetFrameId != null
        ? { tabId, frameIds: [targetFrameId] }
        : { tabId, allFrames: false },
    world: "MAIN",
    func: async (apiBases, offerBody) => {
      const href = location.href;
      const errors = [];
      for (const base of apiBases) {
        try {
          const res = await fetch(`${base}/offers`, {
            method: "POST",
            credentials: "include",
            headers: {
              Accept: "application/json",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(offerBody),
          });
          const text = await res.text();
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = { raw: String(text).slice(0, 300) };
          }
          if (res.ok) {
            return { ok: true, data, base, href, status: res.status, isMx: true };
          }
          const msg = String(
            data?.message || data?.error || JSON.stringify(data).slice(0, 160),
          );
          const identicalTooSoon =
            /identical\s*bet\s*so\s*quickly|mesma\s*aposta|too\s*quickly/i.test(msg);
          errors.push({
            status: res.status,
            base,
            href,
            msg,
            identicalTooSoon,
          });
          if (identicalTooSoon || res.status === 409 || res.status === 429) break;
        } catch (e) {
          errors.push({ error: String(e?.message || e), base, href });
        }
      }
      return { ok: false, errors, href, isMx: true };
    },
    args: [bases, body],
  });

  const list = (results || []).map((r) => r.result).filter(Boolean);
  const win = list.find((x) => x.ok);
  if (win) return { ok: true, ...win, framesTried: 1 };

  const first = (list[0]?.errors && list[0].errors[0]) || {};
  const identicalTooSoon = !!(
    first.identicalTooSoon ||
    /identical\s*bet|too\s*quickly/i.test(String(first.msg || first.error || ""))
  );
  return {
    ok: false,
    error:
      first.msg ||
      first.error ||
      (first.status ? `HTTP ${first.status}` : "Falha ao POST /offers no frame"),
    status: first.status,
    identicalTooSoon,
    framesTried: 1,
    frames: list.map((x) => ({ href: x.href, isMx: x.isMx, errors: x.errors })),
  };
}

async function resolveEventId(tabId, pageUrl) {
  const mx = self.__BA_MEXCHANGE__;
  let id = mx.extractEventId(pageUrl);
  if (id) return id;

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: "MAIN",
      func: () => {
        const href = location.href;
        const m =
          href.match(/\/event\/(\d{12,})/i) ||
          href.match(/[?&#](?:eventId|event-id|event)=(\d{12,})/i);
        if (m) return m[1];
        const attrs = document.querySelector(
          "[data-event-id], [data-eventid], [data-id*='event']",
        );
        if (attrs) {
          const v =
            attrs.getAttribute("data-event-id") ||
            attrs.getAttribute("data-eventid") ||
            "";
          if (/\d{12,}/.test(v)) return v.match(/(\d{12,})/)[1];
        }
        const links = Array.from(document.querySelectorAll("a[href*='event']"));
        for (const a of links) {
          const hm = String(a.href || "").match(/\/event\/(\d{12,})/i);
          if (hm) return hm[1];
        }
        const body = (document.body && document.body.innerText) || "";
        // evita placar; procura id longo típico mexchange
        const ids = body.match(/\b\d{15,20}\b/g) || [];
        return ids[0] || "";
      },
    });
    for (const r of results || []) {
      if (r?.result) return String(r.result);
    }
  } catch {
    /* ignore */
  }
  return "";
}

const _tips3x3EntryBusy = new Map();
/** Após SEM SALDO: bloqueia novos sinais tips3x3 (persistido em storage). */
let _noFundsUntil = 0;
let _noFundsNotifiedAt = 0;
const NO_FUNDS_PAUSE_MS = 15 * 60_000;
/** Evita 2º sinal navegar enquanto o 1º ainda está colocando o Lay. */
let _entryInflight = false;
/** Admissão síncrona global: fecha a corrida antes do primeiro await. */
let _entryAdmissionOperationId = "";

async function loadNoFundsPause() {
  try {
    const data = await chrome.storage.local.get({ noFundsUntil: 0 });
    const until = Number(data.noFundsUntil) || 0;
    if (until > _noFundsUntil) _noFundsUntil = until;
  } catch {
    /* ignore */
  }
}

async function setNoFundsPause(ms = NO_FUNDS_PAUSE_MS, reason = "") {
  _noFundsUntil = Date.now() + Math.max(60_000, Number(ms) || NO_FUNDS_PAUSE_MS);
  try {
    await chrome.storage.local.set({ noFundsUntil: _noFundsUntil });
  } catch {
    /* ignore */
  }
  console.warn(
    `[Bolsa Manual] SEM SALDO · pausa sinais até ${new Date(_noFundsUntil).toLocaleTimeString()} · ${reason || ""}`,
  );
}

async function clearNoFundsPause() {
  _noFundsUntil = 0;
  _noFundsNotifiedAt = 0;
  try {
    await chrome.storage.local.set({ noFundsUntil: 0 });
  } catch {
    /* ignore */
  }
}

/** Saldo disponível na aba da bolsa (force refresh). */
async function queryExchangeBalance() {
  try {
    const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
    for (const tab of tabs) {
      if (!tab?.id) continue;
      try {
        const res = await chrome.tabs.sendMessage(tab.id, {
          type: "BA_GET_BALANCE",
          force: true,
        });
        const bal = Number(res?.balance);
        if (Number.isFinite(bal) && bal >= 0) {
          return { balance: bal, tabId: tab.id };
        }
      } catch {
        /* content ainda não carregou */
      }
    }
  } catch {
    /* ignore */
  }
  return { balance: null, tabId: null };
}

/** Responsabilidade estimada do sinal: um único percentual para todo Lay→Back. */
async function estimateEntryLiability(score, kind) {
  try {
    const data = await chrome.storage.sync.get({
      stakeMode: "percent",
      savedStake: "100",
      bankrollPct: 5,
    });
    void score;
    void kind;
    const balInfo = await queryExchangeBalance();
    const bal = Number(balInfo.balance);
    if (!(Number.isFinite(bal) && bal > 0)) return null;
    const pctRaw = Number(data.bankrollPct);
    const pct = Number.isFinite(pctRaw) && pctRaw >= 1 && pctRaw <= 100 ? pctRaw : 5;
    const buffer = Math.max(0.5, Math.round(bal * 0.005 * 100) / 100);
    const maxLay = Math.max(0, bal - buffer);
    return Math.min(Math.round(bal * (pct / 100) * 100) / 100, maxLay);
  } catch {
    return null;
  }
}

/** Pré-checagem: sem saldo não navega nem dispara Lay. */
async function preflightFundsForEntry(score, kind) {
  await loadNoFundsPause();
  if (Date.now() < _noFundsUntil) {
    return {
      ok: false,
      insufficientBalance: true,
      skipped: true,
      error: "SEM SALDO · novos sinais pausados",
    };
  }
  const { balance } = await queryExchangeBalance();
  if (balance == null) return { ok: true, balance: null };
  if (balance < 1) {
    await setNoFundsPause(NO_FUNDS_PAUSE_MS, `disponível R$ ${balance}`);
    return {
      ok: false,
      insufficientBalance: true,
      skipped: true,
      error: `Disponível R$ ${balance} · sem margem para novo Lay`,
      balance,
    };
  }
  const need = await estimateEntryLiability(score, kind);
  if (need != null && balance + 0.009 < need) {
    await setNoFundsPause(
      NO_FUNDS_PAUSE_MS,
      `disp R$ ${balance} < resp R$ ${need}`,
    );
    return {
      ok: false,
      insufficientBalance: true,
      skipped: true,
      error: `Disponível R$ ${balance} < resp R$ ${need} · Lay bloqueado`,
      balance,
      need,
    };
  }
  return { ok: true, balance, need };
}

function waitTabComplete(tabId, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const tick = async () => {
      try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.status === "complete") {
          resolve(true);
          return;
        }
      } catch {
        resolve(false);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, 250);
    };
    void tick();
  });
}

function defaultExchangeUrl(eventId, marketId) {
  const venue =
    DEFAULT_EXCHANGE_VENUE === "betespecial" ? "betespecial" : "betbra";
  const base = `https://${venue}.bet.br/b`;
  if (marketId) {
    return `${base}/exchange/sport/soccer/event/${eventId}/market/${marketId}`;
  }
  return `${base}/exchange/sport/soccer/event/${eventId}`;
}

async function setTradeLock(partial) {
  try {
    const cur = await chrome.storage.local.get({ tradeLock: null });
    const prev = cur.tradeLock && typeof cur.tradeLock === "object" ? cur.tradeLock : {};
    await chrome.storage.local.set({
      tradeLock: {
        ...prev,
        ...partial,
        at: Date.now(),
      },
    });
  } catch {
    /* ignore */
  }
}

async function clearTradeLock(operationId) {
  try {
    const requestedId = String(operationId || "").trim();
    if (!requestedId) return;
    const data = await chrome.storage.local.get({
      openPosition: null,
      tradeLock: null,
    });
    if (data.openPosition) return;
    if (String(data.tradeLock?.operationId || "") !== requestedId) return;
    await chrome.storage.local.set({ tradeLock: null });
  } catch {
    /* ignore */
  }
}

let _orderMutationLock = null;

function acquireOrderMutation(operationId, side) {
  if (_orderMutationLock) return null;
  const token = crypto.randomUUID();
  _orderMutationLock = {
    token,
    operationId: String(operationId || ""),
    side: String(side || ""),
    at: Date.now(),
  };
  return token;
}

function releaseOrderMutation(token) {
  if (_orderMutationLock?.token === token) _orderMutationLock = null;
}

async function ensureSingleOperationEntry(operation) {
  const requestedId = String(operation?.operationId || "").trim();
  if (
    _entryAdmissionOperationId &&
    requestedId !== _entryAdmissionOperationId
  ) {
    return {
      ok: false,
      busy: true,
      error: "EM TRADE",
      activeOperationId: _entryAdmissionOperationId,
      activeEventId: "",
    };
  }
  const data = await chrome.storage.local.get({
    openPosition: null,
    tradeLock: null,
    activeTrade: null,
  });
  const active = [data.openPosition, data.activeTrade, data.tradeLock].find(
    (item) =>
      item &&
      typeof item === "object" &&
      item.phase !== "closed" &&
      (item.operationId || item.eventId || item.layOdds),
  );
  if (!active) return { ok: true };

  const activeId = String(active.operationId || "").trim();
  const requestedEvent = String(operation?.eventId || "").trim();
  const activeEvent = String(active.eventId || "").trim();
  const isCurrentOperation =
    (requestedId && activeId && requestedId === activeId) ||
    (!activeId &&
      requestedId &&
      requestedId === _entryAdmissionOperationId &&
      requestedEvent &&
      requestedEvent === activeEvent);
  if (isCurrentOperation) return { ok: true, current: true };
  return {
    ok: false,
    busy: true,
    error: "EM TRADE",
    activeOperationId: activeId,
    activeEventId: activeEvent,
  };
}

async function clearTradeLockForOperation(operationId) {
  const requestedId = String(operationId || "").trim();
  if (!requestedId) return;
  const data = await chrome.storage.local.get({
    openPosition: null,
    tradeLock: null,
  });
  if (data.openPosition) return;
  if (String(data.tradeLock?.operationId || "") !== requestedId) return;
  await chrome.storage.local.set({ tradeLock: null });
}

/**
 * Resíduo de sessão antiga (aba fechada no meio do trade, partida encerrada
 * sem settle) travava toda entrada nova em silêncio. Passado esse tempo a
 * posição/lock do storage não vale mais — quem manda é a aba viva (BA_TRADE_BUSY).
 */
const STALE_POSITION_MS = 45 * 60_000;
const STALE_LOCK_ACTIVE_MS = 20 * 60_000;
const STALE_LOCK_INFLIGHT_MS = 60_000;

async function dropStaleTradeState(reason) {
  try {
    await chrome.storage.local.set({ openPosition: null, tradeLock: null });
    console.warn(`[Bolsa Manual] trava de trade residual limpa · ${reason}`);
  } catch {
    /* ignore */
  }
}

/** Classifica busy: green (Lay 3x3 / lay_back) | hold (ER/LC) | inflight | nofunds */
function classifyBusyKind(busy) {
  if (!busy?.busy) return "";
  if (busy.via === "inflight" || busy.phase === "inflight") return "inflight";
  if (
    busy.kind === "green" ||
    busy.kind === "hold" ||
    busy.kind === "nofunds" ||
    busy.kind === "inflight"
  ) {
    return busy.kind;
  }
  const score = String(busy.score || "").trim();
  if (score === "3-3") return "green";
  if (/^\d+\s*[-–—]\s*\d+$/.test(score)) return "hold";
  if (busy.layMatched != null || busy.backProposed != null) return "green";
  return "green";
}

function isHoldSignal(key, payload = {}) {
  const exitMode = String(payload?.exitMode || "").toLowerCase();
  const kind = String(payload?.kind || "").trim();
  return (
    exitMode === "hold" ||
    key === "lay_eventos_raros" ||
    key === "lay_lucro_certo" ||
    kind === "lucro-certo"
  );
}

const EXCHANGE_TAB_PATTERNS = exchangeTabPatterns();

async function isTradeBusyBlockingEntry(forEventId) {
  if (_entryInflight) {
    return { busy: true, via: "inflight", kind: "inflight", sameEvent: false };
  }

  try {
    const data = await chrome.storage.local.get({
      openPosition: null,
      tradeLock: null,
      lockedEntryAt: 0,
      activeTrade: null,
    });
    const pos = data.openPosition;
    const lock = data.tradeLock;
    const trade = data.activeTrade;
    const tradeAge =
      Date.now() - Number(trade?.updatedAt || trade?.startedAt || trade?.at || 0);
    if (
      !pos &&
      trade &&
      trade.phase &&
      trade.phase !== "closed" &&
      tradeAge >= 0 &&
      tradeAge < 4 * 3600_000 &&
      (trade.eventId || trade.layOdds)
    ) {
      const eid = String(trade.eventId || "");
      const score = trade.score || "";
      return {
        busy: true,
        via: "storage-active-trade",
        kind: score === "3-3" || trade.flowMode !== "lay" ? "green" : "hold",
        eventId: eid,
        score,
        sameEvent: !!(forEventId && eid && eid === String(forEventId)),
      };
    }
    const posAt = Number(data.lockedEntryAt || 0);
    const posAge = posAt > 0 ? Date.now() - posAt : Infinity;
    if (pos && (pos.eventId || pos.layOdds)) {
      if (posAge > STALE_POSITION_MS) {
        await dropStaleTradeState(
          `posição ${pos.eventId || "?"} parada há ${Math.round(posAge / 60_000)}min`,
        );
      } else {
        const eid = String(pos.eventId || "");
        const score = pos.score || "";
        return {
          busy: true,
          via: "storage-position",
          kind: classifyBusyKind({ busy: true, score }),
          eventId: eid,
          score,
          sameEvent: !!(forEventId && eid && eid === String(forEventId)),
        };
      }
    } else if (lock && lock.eventId) {
      const age = Date.now() - Number(lock.at || 0);
      const maxAge =
        lock.phase === "inflight"
          ? STALE_LOCK_INFLIGHT_MS
          : STALE_LOCK_ACTIVE_MS;
      if (age >= 0 && age < maxAge) {
        const eid = String(lock.eventId || "");
        const score = lock.score || "";
        return {
          busy: true,
          via: "storage-lock",
          kind:
            lock.phase === "inflight"
              ? "inflight"
              : classifyBusyKind({ busy: true, score, phase: lock.phase }),
          eventId: eid,
          score,
          sameEvent: !!(forEventId && eid && eid === String(forEventId)),
          phase: lock.phase || "",
        };
      }
      await dropStaleTradeState(
        `lock ${lock.phase || "?"} de ${lock.eventId} com ${Math.round(age / 60_000)}min`,
      );
    }
  } catch {
    /* ignore */
  }

  try {
    const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
    for (const tab of tabs) {
      if (!tab?.id) continue;
      try {
        const res = await chrome.tabs.sendMessage(tab.id, { type: "BA_TRADE_BUSY" });
        if (res?.busy) {
          const eid = String(res.eventId || "");
          const score = res.score || "";
          return {
            busy: true,
            via: "tab",
            kind: res.kind || classifyBusyKind({ busy: true, score, layMatched: res.layMatched, backProposed: res.backProposed }),
            tabId: tab.id,
            eventId: eid,
            score,
            sameEvent: !!(forEventId && eid && eid === String(forEventId)),
            layMatched: !!res.layMatched,
            backProposed: !!res.backProposed,
            balance: Number.isFinite(Number(res.balance)) ? Number(res.balance) : null,
          };
        }
      } catch {
        /* content script ainda não carregou nesta aba */
      }
    }
  } catch {
    /* ignore */
  }
  return { busy: false };
}

/**
 * Uma única aba da bolsa: atualiza a existente; só cria se não houver nenhuma.
 * Hold com green noutro evento: reutiliza a aba do green SEM navegar (API).
 */
async function ensureExchangeTab(
  payload,
  { allowNavigate = true, parallelHold = false, busyGreenEventId = "" } = {},
) {
  const eventId = String(payload.eventId || "");
  const suppliedUrl = String(payload.mexchangeUrl || "");
  const venueHost =
    DEFAULT_EXCHANGE_VENUE === "betespecial"
      ? "betespecial.bet.br"
      : "betbra.bet.br";
  const url = suppliedUrl.includes(venueHost)
    ? suppliedUrl
    : defaultExchangeUrl(eventId, payload.marketId);

  const busy = await isTradeBusyBlockingEntry(eventId);
  const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });

  // Hold paralelo: mesma aba do green, sem abrir página nova e sem tabs.update.
  if (parallelHold && busyGreenEventId && busyGreenEventId !== eventId) {
    const greenTab =
      (busy.tabId && tabs.find((t) => t.id === busy.tabId)) ||
      tabs.find((t) => t.url && t.url.includes(busyGreenEventId)) ||
      tabs.find((t) => t.active) ||
      tabs[0];
    if (!greenTab?.id) {
      throw new Error("sem aba da bolsa para hold paralelo");
    }
    await showPanelOnTab(greenTab.id);
    await new Promise((r) => setTimeout(r, 300));
    return greenTab.id;
  }

  // Trade ativo noutro evento: não troca URL (evita abandonar green).
  if (busy.busy && busy.eventId && eventId && !busy.sameEvent) {
    allowNavigate = false;
  } else if (busy.busy && busy.sameEvent) {
    allowNavigate = false;
  }

  // Prefere aba do evento; senão a ativa / primeira — NUNCA cria 2ª aba.
  let tab =
    (eventId && tabs.find((t) => t.url && t.url.includes(eventId))) ||
    (busy.eventId &&
      tabs.find((t) => t.url && String(t.url).includes(String(busy.eventId)))) ||
    tabs.find((t) => t.active) ||
    tabs[0] ||
    null;

  if (tab?.id) {
    const tabHasTarget = eventId && (tab.url || "").includes(eventId);
    if (allowNavigate && url && !tabHasTarget) {
      const again = await isTradeBusyBlockingEntry(eventId);
      if (again.busy && again.eventId && again.eventId !== eventId) {
        // Mantém a aba atual — não abre outra página.
        allowNavigate = false;
      } else if (!again.busy || again.sameEvent) {
        await chrome.tabs.update(tab.id, { url, active: false });
        await waitTabComplete(tab.id);
      }
    }
  } else {
    // Só cria quando não existe NENHUMA aba da bolsa.
    if (!allowNavigate && busy.busy) {
      throw new Error("sem aba da bolsa e navegação bloqueada (trade em andamento)");
    }
    tab = await chrome.tabs.create({ url, active: false });
    await waitTabComplete(tab.id);
  }

  if (!tab?.id) throw new Error("não abriu aba da bolsa");
  await showPanelOnTab(tab.id);
  await new Promise((r) => setTimeout(r, 400));
  return tab.id;
}

async function handleTips3x3AutoEntry(payload) {
  const requestedOperationId =
    String(payload?.operationId || payload?.candidateId || "").trim() ||
    `${EXTENSION_CONTROL_PRODUCT}:${String(payload?.eventId || "")}:${String(payload?.score || "3-3")}`;
  if (_entryAdmissionOperationId || _orderMutationLock?.side === "lay") {
    return {
      ok: false,
      busy: true,
      skipped: true,
      error: "EM TRADE",
      activeOperationId:
        _entryAdmissionOperationId || _orderMutationLock?.operationId || "",
    };
  }
  _entryAdmissionOperationId = requestedOperationId;
  try {
    return await handleTips3x3AutoEntryUnlocked({
      ...(payload || {}),
      operationId: requestedOperationId,
    });
  } finally {
    if (_entryAdmissionOperationId === requestedOperationId) {
      _entryAdmissionOperationId = "";
    }
  }
}

async function handleTips3x3AutoEntryUnlocked(payload) {
  const eventId = String(payload?.eventId || "");
  const layOdds = Number(payload?.layOdds);
  const score = String(payload?.score || "3-3").trim() || "3-3";
  const operationId =
    String(payload?.operationId || payload?.candidateId || "").trim() ||
    `${EXTENSION_CONTROL_PRODUCT}:${eventId}:${score}:${Number(payload?.at) || Date.now()}`;
  if (!eventId) return { ok: false, error: "eventId ausente" };
  if (!(layOdds > 1.01)) return { ok: false, error: "layOdds inválida" };

  const kind = String(payload?.kind || "").trim();
  const overLine = (() => {
    const m = score.match(/^over\s*([0-9]+(?:[.,][0-9]+)?)/i);
    return m ? Number(String(m[1]).replace(",", ".")) : null;
  })();
  const key =
    kind === "qov-lay-zebra" ||
          /^qov\b/i.test(score) ||
          /any\s*other/i.test(score)
        ? "lay_qov"
        : overLine != null || /^over\s*/i.test(score)
              ? "lay_over_dynamic"
              : score === "3-3"
                ? "lay_3_3"
                : "unsupported";
  if (!new Set(["lay_3_3", "lay_qov", "lay_over_dynamic"]).has(key)) {
    return {
      ok: false,
      error: `mercado ${score} fora do produto Lay→Back`,
      skipped: true,
      marketOff: true,
      score,
    };
  }

  const signalAt = Number(payload?.at || 0);
  if (signalAt > 0 && Date.now() - signalAt > 45_000) {
    return {
      ok: false,
      error: `sinal antigo (${Math.round((Date.now() - signalAt) / 1000)}s)`,
      skipped: true,
      stale: true,
    };
  }

  // Uma única operação global: qualquer posição, ordem ou entrada pendente bloqueia outra.
  const holdSignal = false;
  const tradeBusy = await isTradeBusyBlockingEntry(eventId);
  if (tradeBusy.busy) {
    return {
      ok: false,
      error: "EM TRADE · sinal adiado (sem navegar)",
      busy: true,
      skipped: true,
      score,
      eventId,
      layOdds,
      activeEventId: tradeBusy.eventId || "",
    };
  }

  const fundsOk = await preflightFundsForEntry(score, payload.kind || "");
  if (!fundsOk.ok) {
    return { ...fundsOk, score, eventId, layOdds };
  }

  const dedupeKey = `${eventId}:${score}`;
  const prev = _tips3x3EntryBusy.get(dedupeKey) || 0;
  if (Date.now() - prev < 90_000) {
    return { ok: false, error: "já disparado há pouco para este evento/mercado", deduped: true };
  }

  // Lock IMEDIATO (antes de ensureExchangeTab) — fecha a janela de race.
  // Hold paralelo: não sobrescreve tradeLock do green noutro evento.
  _tips3x3EntryBusy.set(dedupeKey, Date.now());
  _entryInflight = true;
  let skipTradeLockWrite = false;
  if (holdSignal) {
    try {
      const cur = await chrome.storage.local.get({ openPosition: null });
      const greenEid = String(cur.openPosition?.eventId || "");
      if (greenEid && greenEid !== eventId) {
        skipTradeLockWrite = true;
      }
    } catch {
      /* ignore */
    }
  }
  if (!skipTradeLockWrite) {
    await setTradeLock({ eventId, score, operationId, phase: "inflight" });
  }

  const parallelHold =
    holdSignal &&
    tradeBusy.busy &&
    !tradeBusy.sameEvent &&
    (classifyBusyKind(tradeBusy) === "green" ||
      String(tradeBusy.score || "") === "3-3");
  const busyGreenEventId = parallelHold
    ? String(tradeBusy.eventId || "")
    : "";

  try {
    const tabId = await ensureExchangeTab(payload, {
      allowNavigate: true,
      parallelHold,
      busyGreenEventId,
    });

    const res = await new Promise((resolve) => {
      chrome.tabs.sendMessage(
        tabId,
        {
          type: "BA_TIPS3X3_ENTRY",
          payload: {
            eventId,
            eventName: payload.eventName || "",
            at: signalAt || Date.now(),
            score,
            kind: payload.kind || "",
            home: payload.home || "",
            away: payload.away || "",
            minute: payload.minute ?? null,
            liveScore: payload.liveScore || "",
            layOdds,
            marketId: payload.marketId || "",
            runnerId: payload.runnerId || "",
            operationId,
            candidateId: payload.candidateId || "",
            entryTotal: payload.entryTotal,
            stopAtTotal: payload.stopAtTotal,
            mexchangeUrl: payload.mexchangeUrl || "",
            exitMode: payload.exitMode || "",
          },
        },
        (r) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(r || { ok: false, error: "sem resposta do painel" });
        },
      );
    });

    if (res?.ok || res?.armed) {
      if (res?.manual) {
        if (!skipTradeLockWrite) await clearTradeLock(operationId);
      } else if (!skipTradeLockWrite && !holdSignal) {
        await setTradeLock({ eventId, score, operationId, phase: "active" });
      } else if (!skipTradeLockWrite && holdSignal) {
        // Hold sem green: limpa lock inflight (hold não usa openPosition)
        await clearTradeLock(operationId);
      }
    } else {
      // SEM SALDO: mantém dedupe e pausa sinais (não apaga a chave).
      if (res?.insufficientBalance) {
        await setNoFundsPause(
          NO_FUNDS_PAUSE_MS,
          `${score} @ ${eventId} · ${res.error || "sem saldo"}`,
        );
      } else {
        _tips3x3EntryBusy.delete(dedupeKey);
      }
      if (!skipTradeLockWrite) await clearTradeLock(operationId);
    }

    return { ...res, tabId, eventId, layOdds, score };
  } catch (e) {
    _tips3x3EntryBusy.delete(dedupeKey);
    if (!skipTradeLockWrite) await clearTradeLock(operationId);
    return { ok: false, error: String(e?.message || e), eventId, layOdds, score };
  } finally {
    _entryInflight = false;
  }
}

async function handleTips3x3MatchFinished(payload) {
  const eventId = String(payload?.eventId || "");
  if (!eventId) return { ok: false, error: "eventId ausente" };

  const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
  if (!tabs.length) return { ok: true, delivered: 0, skipped: true };

  let delivered = 0;
  await Promise.all(
    tabs.map(
      (tab) =>
        new Promise((resolve) => {
          if (!tab?.id) {
            resolve();
            return;
          }
          chrome.tabs.sendMessage(
            tab.id,
            {
              type: "BA_TIPS3X3_MATCH_FINISHED",
              payload: {
                eventId,
                score: payload.score || "",
                status: payload.status || "FT",
                at: payload.at || Date.now(),
              },
            },
            () => {
              if (!chrome.runtime.lastError) delivered += 1;
              resolve();
            },
          );
        }),
    ),
  );
  return { ok: true, delivered, eventId };
}

async function handleTips3x3ScoreUpdate(payload) {
  const eventId = String(payload?.eventId || "");
  const score = String(payload?.score || "").trim();
  if (!eventId || !score) return { ok: false, error: "eventId/score ausente" };

  const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
  if (!tabs.length) return { ok: true, delivered: 0, skipped: true };

  let delivered = 0;
  await Promise.all(
    tabs.map(
      (tab) =>
        new Promise((resolve) => {
          if (!tab?.id) {
            resolve();
            return;
          }
          chrome.tabs.sendMessage(
            tab.id,
            {
              type: "BA_TIPS3X3_SCORE_UPDATE",
              payload: {
                eventId,
                score,
                eventName: payload.eventName || "",
                at: payload.at || Date.now(),
              },
            },
            () => {
              if (!chrome.runtime.lastError) delivered += 1;
              resolve();
            },
          );
        }),
    ),
  );
  return { ok: true, delivered, eventId, score };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const tabId = sender.tab?.id;
  const pageUrl = sender.tab?.url || msg?.pageUrl || "";

  if (msg?.type === "BA_SET_NO_FUNDS") {
    void setNoFundsPause(
      Number(msg.ms) > 0 ? Number(msg.ms) : NO_FUNDS_PAUSE_MS,
      msg.reason || "content",
    ).then(() => sendResponse({ ok: true, until: _noFundsUntil }));
    return true;
  }

  if (msg?.type === "BA_CLEAR_NO_FUNDS") {
    void clearNoFundsPause().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg?.type === "TIPS3X3_AUTO_ENTRY") {
    void handleTips3x3AutoEntry(msg.payload || {})
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === "BA_REPORT_OPERATION") {
    void Promise.all([
      reportOperationToPanel(msg.payload || {}),
      reportControlledTelemetry(msg.payload || {}),
    ])
      .then(([panel, control]) => sendResponse({ ...panel, control }))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === "BA_POLL_EXT_SIGNAL") {
    void pollExtSignalQueue()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === "TIPS3X3_MATCH_FINISHED") {
    void handleTips3x3MatchFinished(msg.payload || {})
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === "TIPS3X3_SCORE_UPDATE") {
    void handleTips3x3ScoreUpdate(msg.payload || {})
      .then((res) => sendResponse(res))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === "BA_READ_SLIP") {
    if (!tabId) {
      sendResponse({ ok: false, error: "sem aba" });
      return false;
    }
    void callSlipAllFrames(tabId, "read", []).then((list) => {
      const best =
        list.find((x) => x.ok && x.odd) ||
        list.find((x) => x.ok && x.count > 0) ||
        list.find((x) => x.count > 0) ||
        list[0] ||
        { ok: false, error: "nenhum frame com bilhete", count: 0 };
      sendResponse(best);
    });
    return true;
  }

  if (msg?.type === "BA_APPLY_AMOUNT") {
    if (!tabId) {
      sendResponse({ ok: false, error: "sem aba" });
      return false;
    }
    const amount = String(msg.amount || "");
    const side = msg.side || "lay";
    void callSlipAllFrames(tabId, "apply", [amount, side]).then((list) => {
      const best = list.find((x) => x.ok) || list[0] || { ok: false, error: "falha" };
      best.frames = list.map((x) => ({
        count: x.count,
        href: x.href,
        ok: x.ok,
        error: x.error,
        odd: x.odd,
      }));
      sendResponse(best);
    });
    return true;
  }

  if (msg?.type === "BA_API_QUOTE") {
    void (async () => {
      const mx = self.__BA_MEXCHANGE__;
      const url = pageUrl || msg.pageUrl || "";
      const eventId = msg.eventId || (tabId ? await resolveEventId(tabId, url) : mx.extractEventId(url));
      const { token, from } = await findSessionToken(url);
      const forceKind = mx.kindFromAuthUrl(from) || exchangeVenueFromUrl(url);
      if (token) await ensureApiCookie(token, forceKind);
      try {
        const q = await mx.quoteLayScore({
          pageUrl: url,
          eventId,
          score: msg.score || "3-3",
          token: token || mx.GUEST_TOKEN,
          forceKind,
        });
        sendResponse({ ...q, hasAuth: !!token, eventId: eventId || q.eventId, authFrom: from });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e), eventId });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_API_OFFERS") {
    void (async () => {
      const mx = self.__BA_MEXCHANGE__;
      const url = pageUrl || msg.pageUrl || "";
      if (!tabId) {
        sendResponse({ ok: false, error: "sem aba" });
        return;
      }
      const { from } = await findSessionToken(url);
      const forceKind =
        mx.kindFromAuthUrl(from) || exchangeVenueFromUrl(url);
      try {
        const res = await listOffersForTab(tabId, url, forceKind);
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_API_OFFER") {
    void (async () => {
      const mx = self.__BA_MEXCHANGE__;
      const url = pageUrl || msg.pageUrl || "";
      const offerId = String(msg.offerId || "").trim();
      if (!tabId) {
        sendResponse({ ok: false, error: "sem aba" });
        return;
      }
      const { from } = await findSessionToken(url);
      const forceKind =
        mx.kindFromAuthUrl(from) || exchangeVenueFromUrl(url);
      try {
        const res = await getOfferForTab(tabId, url, offerId, forceKind);
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_API_BALANCE") {
    void (async () => {
      const mx = self.__BA_MEXCHANGE__;
      const url = pageUrl || msg.pageUrl || "";
      if (!tabId) {
        sendResponse({ ok: false, error: "sem aba" });
        return;
      }
      const { from } = await findSessionToken(url);
      const forceKind =
        mx.kindFromAuthUrl(from) || exchangeVenueFromUrl(url);
      try {
        const res = await readBalanceForTab(tabId, url, forceKind);
        sendResponse(res);
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_INSTALL_BALANCE_HOOK") {
    void (async () => {
      if (!tabId) {
        sendResponse({ ok: false });
        return;
      }
      try {
        await chrome.scripting.executeScript({
          target: { tabId, allFrames: true },
          world: "MAIN",
          func: () => {
            if (window.__BA_BAL_HOOK__) return { ok: true, already: true };
            window.__BA_BAL_HOOK__ = true;
            window.__BA_LAST_BALANCE__ = window.__BA_LAST_BALANCE__ ?? null;
            window.__BA_LAST_BALANCE_META__ = window.__BA_LAST_BALANCE_META__ || {};
            const availableKeys = [
              "available-to-bet",
              "available_to_bet",
              "availableToBet",
              "available-funds",
              "available_funds",
              "availableFunds",
              "available-balance",
              "availableBalance",
              "available",
            ];
            const totalKeys = ["balance", "funds", "wallet", "saldo", "amount", "credit"];
            const exposureKeys = [
              "exposure",
              "total-exposure",
              "totalExposure",
              "open-exposure",
              "openExposure",
            ];
            const nestKeys = ["account", "accounts", "wallet", "funds", "member", "user", "data", "result"];
            const parseMoneyFromText = (raw) => {
              if (typeof raw === "number") {
                return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) / 100 : null;
              }
              const s = String(raw || "").trim().replace(/\u00a0/g, " ");
              if (!s) return null;
              const tokens = [...s.matchAll(/-?\d[\d.,]*/g)].map((m) => m[0]);
              if (!tokens.length) return null;
              const token = tokens.sort((a, b) => b.length - a.length)[0];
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
              return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : null;
            };
            const asMoney = (v) => parseMoneyFromText(v);
            const findByKeys = (data, keys, depth = 0) => {
              if (data == null || depth > 6 || typeof data !== "object") return null;
              for (const k of keys) {
                if (data[k] != null) {
                  const n = asMoney(data[k]);
                  if (n != null) return n;
                }
              }
              for (const nest of nestKeys) {
                if (data[nest] != null) {
                  const n = findByKeys(data[nest], keys, depth + 1);
                  if (n != null) return n;
                }
              }
              return null;
            };
            const extractInfo = (data) => {
              if (data == null) return null;
              const available = findByKeys(data, availableKeys);
              const total = findByKeys(data, totalKeys);
              const exposure = findByKeys(data, exposureKeys);
              if (available != null) return { balance: available, source: "available" };
              if (total != null && exposure != null) {
                return {
                  balance: Math.max(0, Math.round((total - exposure) * 100) / 100),
                  source: "balance-exposure",
                };
              }
              if (total != null) return { balance: total, source: "balance" };
              return null;
            };
            const orig = window.fetch.bind(window);
            window.fetch = async (...args) => {
              const res = await orig(...args);
              try {
                const url = String(args[0]?.url || args[0] || "");
                if (/balance|wallet|fund|account|member|saldo|exposure|available/i.test(url)) {
                  const clone = res.clone();
                  const data = await clone.json().catch(() => null);
                  const info = extractInfo(data);
                  if (info && info.balance != null && Number.isFinite(info.balance)) {
                    window.__BA_LAST_BALANCE__ = info.balance;
                    window.__BA_LAST_BALANCE_META__ = {
                      source: info.source,
                      at: Date.now(),
                    };
                  }
                }
              } catch {
                /* ignore */
              }
              return res;
            };
            return { ok: true };
          },
        });
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e?.message || e) });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_API_CANCEL") {
    void (async () => {
      const url = pageUrl || msg.pageUrl || "";
      if (!tabId) {
        sendResponse({ ok: false, error: "sem aba" });
        return;
      }
      const offerIds = (
        Array.isArray(msg.offerIds)
          ? msg.offerIds
          : [msg.offerId || msg.id]
      )
        .map((id) => String(id || "").trim())
        .filter(Boolean);
      if (!offerIds.length) {
        sendResponse({ ok: false, error: "sem offerId" });
        return;
      }

      let submittedControl = null;
      try {
        const operation = {
          operationId: String(msg.operationId || "").trim(),
          eventId: String(msg.eventId || ""),
          eventName: String(msg.eventName || ""),
          marketId: String(msg.marketId || ""),
          marketName: String(msg.score || ""),
          minute: null,
          totalStake: null,
          expectedProfit: null,
          realizedProfit: null,
          legs: [],
          message: "Cancelar ordens",
        };
        if (!operation.operationId) {
          sendResponse({ ok: false, blocked: true, error: "OPERAÇÃO SEM ID" });
          return;
        }
        const control = await authorizeControlledMutation(
          "protect_pending",
          operation,
        );
        if (!control.ok) {
          sendResponse({
            ok: false,
            blocked: true,
            controlMode: control.mode,
            error: String(control.error || "BLOQUEADA"),
          });
          return;
        }
        submittedControl = control;
        const pageRes = await cancelOfferInPageFrames(tabId, offerIds, url);
        if (pageRes.ok) {
          await recordControlledOutcome(control, "accepted", "ORDENS CANCELADAS");
          sendResponse({ ...pageRes, offerIds, via: pageRes.via || "page-frame" });
          return;
        }
        const uncertain = !pageRes.status || /timeout|network|fetch/i.test(
          String(pageRes.error || ""),
        );
        await recordControlledOutcome(
          control,
          uncertain ? "confirmation-unknown" : "failed",
          String(pageRes.error || "CANCELAMENTO RECUSADO"),
        );
        sendResponse({
          ok: false,
          error: String(pageRes.error || "CANCELAMENTO RECUSADO").slice(0, 320),
          confirmationUnknown: uncertain,
          offerIds,
          status: pageRes.status,
        });
      } catch (e) {
        if (submittedControl) {
          await recordControlledOutcome(
            submittedControl,
            "confirmation-unknown",
            String(e?.message || e),
          ).catch(() => {});
        }
        sendResponse({ ok: false, error: String(e?.message || e), offerIds });
      }
    })();
    return true;
  }

  if (msg?.type === "BA_API_PLACE") {
    void (async () => {
      const mx = self.__BA_MEXCHANGE__;
      const url = pageUrl || msg.pageUrl || "";
      if (!tabId) {
        sendResponse({ ok: false, error: "sem aba" });
        return;
      }
      const eventId = msg.eventId || (await resolveEventId(tabId, url));

      let { token, from, debug } = await findSessionToken(url);
      if (!token) {
        const tabAuth = await findSessionInTab(tabId);
        if (tabAuth.token) {
          token = tabAuth.token;
          from = tabAuth.from || from;
        }
      }

      const forceKind =
        mx.kindFromAuthUrl(from) || exchangeVenueFromUrl(url);

      let submittedControl = null;
      try {
        if (!token) {
          sendResponse({
            ok: false,
            error: "SEM SESSÃO · faça login na casa",
            skipped: true,
            noSession: true,
          });
          return;
        }
        const prepared = await mx.prepareOffer({
          pageUrl: url,
          eventId,
          score: msg.score || "3-3",
          side: msg.side || "lay",
          amount: msg.amount || msg.liability || "100",
          odds: msg.odds,
          token,
          forceKind,
          marketId: msg.marketId || "",
          runnerId: msg.runnerId || "",
        });
        if (!prepared.ok || !prepared.ready) {
          sendResponse({ ...prepared, authDebug: debug });
          return;
        }

        const operation = controlledOperationFromPlace(msg, prepared, eventId);
        if (!operation.operationId) {
          sendResponse({ ok: false, blocked: true, error: "OPERAÇÃO SEM ID" });
          return;
        }
        const orderSide = String(prepared.side || msg.side || "lay").toLowerCase();
        const mutationToken = acquireOrderMutation(operation.operationId, orderSide);
        if (!mutationToken) {
          sendResponse({
            ok: false,
            busy: true,
            blocked: true,
            error: "EM TRADE",
            activeOperationId: _orderMutationLock?.operationId || "",
          });
          return;
        }
        let entryGuardSet = false;
        let entryAccepted = false;
        try {
        const action =
          orderSide === "back"
            ? "protect_pending"
            : "open_batch";
        if (action === "open_batch") {
          const slot = await ensureSingleOperationEntry(operation);
          if (!slot.ok) {
            sendResponse({
              ok: false,
              busy: true,
              blocked: true,
              error: slot.error || "EM TRADE",
              activeOperationId: slot.activeOperationId || "",
              activeEventId: slot.activeEventId || "",
            });
            return;
          }
          await setTradeLock({
            eventId: operation.eventId,
            score: operation.marketName,
            operationId: operation.operationId,
            phase: "inflight",
          });
          entryGuardSet = true;
        }
        const control = await authorizeControlledMutation(action, operation);
        if (!control.ok) {
          sendResponse({
            ok: false,
            blocked: true,
            controlMode: control.mode,
            error: String(control.error || "BLOQUEADA"),
          });
          return;
        }
        submittedControl = control;

        // Uma autorização consumida corresponde a uma única tentativa de
        // mutação. Não há fallback que possa duplicar a ordem após timeout.
        const pageRes = await placeOfferInPageFrames(tabId, prepared.body, url);
        if (pageRes.ok) {
          if (action === "open_batch") {
            entryAccepted = true;
            await setTradeLock({
              eventId: operation.eventId,
              score: operation.marketName,
              operationId: operation.operationId,
              phase: "active",
            });
          }
          await recordControlledOutcome(control, "accepted", "ORDEM ACEITA");
          sendResponse(
            withOfferId(
              {
                ok: true,
                quote: prepared.quote,
                stake: prepared.stake,
                odds: prepared.odds,
                liability: prepared.liability,
                requestedLiability: prepared.requestedLiability,
                bumped: prepared.bumped,
                side: prepared.side,
                data: pageRes.data,
                api: pageRes.base,
                authFrom: from || pageRes.href,
                via: "page-frame",
                marketId: prepared.quote?.marketId,
                runnerId: prepared.quote?.runnerId,
                eventId: prepared.quote?.eventId,
                operationId: operation.operationId,
                controlPermitId: control.permitId,
              },
              mx,
            ),
          );
          return;
        }

        const pageIdentical =
          pageRes.identicalTooSoon ||
          /identical\s*bet|too\s*quickly/i.test(String(pageRes.error || ""));
        const uncertain = !pageRes.status || /timeout|network|fetch/i.test(
          String(pageRes.error || ""),
        );
        await recordControlledOutcome(
          control,
          uncertain ? "confirmation-unknown" : "failed",
          String(pageRes.error || "ORDEM RECUSADA"),
        );
        sendResponse({
          ok: false,
          error: String(pageRes.error || "ORDEM RECUSADA").slice(0, 280),
          identicalTooSoon: pageIdentical,
          confirmationUnknown: uncertain,
          status: pageRes.status,
          eventId,
          quote: prepared.quote,
          stake: prepared.stake,
          odds: prepared.odds,
          via: "page-frame",
          operationId: operation.operationId,
        });
        } finally {
          if (entryGuardSet && !entryAccepted) {
            await clearTradeLockForOperation(operation.operationId).catch(() => {});
          }
          releaseOrderMutation(mutationToken);
        }
      } catch (e) {
        if (submittedControl) {
          await recordControlledOutcome(
            submittedControl,
            "confirmation-unknown",
            String(e?.message || e),
          ).catch(() => {});
        }
        sendResponse({ ok: false, error: String(e?.message || e), eventId });
      }
    })();
    return true;
  }

  return false;
});

/** Origins do painel tips3x3 para poll da fila de sinais. */
const TIPS3X3_API_ORIGINS = [
  "https://tips3x3.com",
  "https://www.tips3x3.com",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];

const EXT_SIGNAL_POLL_ALARM = "tips3x3-ext-signal-poll";
let _extSignalPollInflight = false;
const UNIFIED_LIVE_SCAN_MS = 5_000;
let _lastUnifiedLiveScanAt = 0;

async function requestUnifiedLiveScan(origin, publishCandidates = true) {
  if (Date.now() - _lastUnifiedLiveScanAt < UNIFIED_LIVE_SCAN_MS) return;
  _lastUnifiedLiveScanAt = Date.now();
  try {
    const identity = await controlIdentity();
    const headers = await tips3x3RequestHeaders(origin, {}, true);
    const response = await fetch(
      `${origin}/api/live?all=1&autoExt=${publishCandidates ? "1" : "0"}&profitPct=1&push=0&product=${encodeURIComponent(EXTENSION_CONTROL_PRODUCT)}&deviceId=${encodeURIComponent(identity.deviceId)}`,
      {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers,
      },
    );
    if (!response.ok) return;
    const data = await response.json().catch(() => null);
    const rows = Array.isArray(data?.rows) ? data.rows : [];
    const local = await chrome.storage.local.get({ openPosition: null });
    const position = local.openPosition;
    if (!position?.eventId) return;
    const row = rows.find(
      (item) =>
        String(item?.analysis?.eventId || "") === String(position.eventId),
    );
    const score = String(row?.live?.scoreLabel || "").trim();
    if (score) {
      await handleTips3x3ScoreUpdate({
        eventId: String(position.eventId),
        eventName: row?.analysis?.eventName || position.eventName || "",
        score,
        at: Date.now(),
      });
    }
  } catch {
    /* a próxima varredura tenta novamente */
  }
}

async function resolveTips3x3ApiOrigin() {
  for (const origin of TIPS3X3_API_ORIGINS) {
    try {
      const cookie = await chrome.cookies.get({
        url: origin,
        name: "tips3x3_session",
      });
      if (cookie?.value) return origin;
    } catch {
      /* ignore */
    }
  }
  // Fallback produção mesmo sem cookie (GET devolverá 401 e seguimos).
  return TIPS3X3_API_ORIGINS[0];
}

const CONTROL_LEASE_REFRESH_MS = 15_000;
const CONTROL_STATE_KEY = "tips3x3LaybackControlState";
const CONTROL_DEVICE_KEY = "tips3x3LaybackDeviceId";
const CONTROL_TOKEN_KEY = "tips3x3LaybackDeviceToken";
const CONTROL_PERMITS_KEY = "tips3x3LaybackControlPermits";
const CONTROL_OUTBOX_KEY = "tips3x3LaybackControlOutbox";
let _controlLease = null;
let _controlLeaseInflight = null;
let _controlPermitStorageTail = Promise.resolve();
let _controlAuditStorageTail = Promise.resolve();
let _controlAuditSendTail = Promise.resolve();
let _controlAuditFlushInflight = null;

function withControlPermitStorageLock(work) {
  const run = _controlPermitStorageTail.then(work, work);
  _controlPermitStorageTail = run.catch(() => {});
  return run;
}

function withControlAuditStorageLock(work) {
  const run = _controlAuditStorageTail.then(work, work);
  _controlAuditStorageTail = run.catch(() => {});
  return run;
}

async function controlIdentity() {
  const stored = await chrome.storage.local.get({
    [CONTROL_DEVICE_KEY]: "",
    [CONTROL_TOKEN_KEY]: "",
  });
  let deviceId = String(stored[CONTROL_DEVICE_KEY] || "").trim();
  if (!deviceId) {
    deviceId = crypto.randomUUID();
    await chrome.storage.local.set({ [CONTROL_DEVICE_KEY]: deviceId });
  }
  return {
    deviceId,
    deviceToken: String(stored[CONTROL_TOKEN_KEY] || "").trim(),
  };
}

async function controlBootstrapSession(origin) {
  try {
    const cookie = await chrome.cookies.get({
      url: origin,
      name: "tips3x3_session",
    });
    return String(cookie?.value || "").trim();
  } catch {
    return "";
  }
}

async function tips3x3RequestHeaders(origin, extra = {}, useDeviceToken = false) {
  const headers = { ...extra };
  if (useDeviceToken) {
    const identity = await controlIdentity();
    if (identity.deviceToken) {
      headers["X-Extension-Device-Token"] = identity.deviceToken;
      return headers;
    }
  }
  const session = await controlBootstrapSession(origin);
  if (session) headers.Authorization = `Bearer ${session}`;
  return headers;
}

async function broadcastControlState(state) {
  try {
    await chrome.storage.local.set({ [CONTROL_STATE_KEY]: state });
    const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
    await Promise.all(
      tabs.map(async (tab) => {
        if (!tab.id) return;
        try {
          await chrome.tabs.sendMessage(tab.id, {
            type: "BA_CONTROL_STATE",
            payload: state,
          });
        } catch {
          /* aba ainda sem content script */
        }
      }),
    );
  } catch {
    /* estado local nunca derruba a proteção */
  }
}

async function postExtensionControl(pathname, body, opts = {}) {
  const origin = await resolveTips3x3ApiOrigin();
  const identity = await controlIdentity();
  const headers = { "Content-Type": "application/json" };
  if (identity.deviceToken) {
    headers["X-Extension-Device-Token"] = identity.deviceToken;
  } else if (opts.bootstrap) {
    const session = await controlBootstrapSession(origin);
    if (!session) {
      return { ok: false, status: 401, error: "SEM SESSÃO" };
    }
    headers.Authorization = `Bearer ${session}`;
  }
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    const response = await fetch(`${origin}${pathname}`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    const data = await response.json().catch(() => null);
    if (response.status === 401 && identity.deviceToken) {
      await chrome.storage.local.remove(CONTROL_TOKEN_KEY);
      _controlLease = null;
      if (pathname === "/api/ext/control/lease" && opts.retryRevoked !== false) {
        return postExtensionControl(pathname, body, {
          ...opts,
          bootstrap: true,
          retryRevoked: false,
        });
      }
    }
    const ok = response.ok && data?.ok === true;
    return {
      ...(data || {}),
      ok,
      status: response.status,
      error:
        data?.error ||
        data?.reason ||
        (!ok ? `HTTP ${response.status} · RESPOSTA INVÁLIDA` : ""),
    };
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message || error) };
  }
}

async function controlRuntimeSnapshot() {
  const [sync, local] = await Promise.all([
    chrome.storage.sync.get({ enabled: false }),
    chrome.storage.local.get({ openPosition: null, activeTrade: null }),
  ]);
  const running = Boolean(
    local.openPosition ||
      (local.activeTrade && local.activeTrade.phase !== "closed"),
  );
  return {
    pendingCount: running ? 1 : 0,
    running,
    localEnabled: sync.enabled === true,
  };
}

async function renewExtensionControlLease(force = false) {
  const expiresAt = Date.parse(_controlLease?.expiresAt || "");
  const fresh =
    _controlLease?.leaseId &&
    Number.isFinite(expiresAt) &&
    expiresAt - Date.now() > CONTROL_LEASE_REFRESH_MS;
  if (!force && fresh) return _controlLease;
  if (_controlLeaseInflight) return _controlLeaseInflight;

  _controlLeaseInflight = (async () => {
    const identity = await controlIdentity();
    const runtime = await controlRuntimeSnapshot();
    const result = await postExtensionControl(
      "/api/ext/control/lease",
      {
        product: EXTENSION_CONTROL_PRODUCT,
        deviceId: identity.deviceId,
        version: EXTENSION_CONTROL_VERSION,
        ...runtime,
      },
      { bootstrap: !identity.deviceToken },
    );

    if (!result.ok || !result.leaseId) {
      _controlLease = {
        mode: "blocked",
        allowNewEntries: false,
        allowProtection: false,
        reason: String(result.error || "BLOQUEADA"),
        expiresAt: new Date(Date.now() + 5_000).toISOString(),
      };
      await broadcastControlState(_controlLease);
      return _controlLease;
    }
    if (result.deviceToken) {
      await chrome.storage.local.set({
        [CONTROL_TOKEN_KEY]: String(result.deviceToken),
      });
    }
    _controlLease = {
      leaseId: String(result.leaseId),
      mode: String(result.mode || "blocked"),
      allowNewEntries: result.allowNewEntries === true,
      allowProtection: result.allowProtection === true,
      reason: String(result.reason || ""),
      issuedAt: result.issuedAt,
      expiresAt: result.expiresAt,
      policyRevision: result.policyRevision,
    };
    await broadcastControlState(_controlLease);
    void flushControlAuditOutbox();
    return _controlLease;
  })();
  try {
    return await _controlLeaseInflight;
  } finally {
    _controlLeaseInflight = null;
  }
}

async function rememberControlPermit(operationId, permitId, action) {
  if (!operationId || !permitId) return;
  return withControlPermitStorageLock(async () => {
    const data = await chrome.storage.local.get({ [CONTROL_PERMITS_KEY]: {} });
    const permits = { ...(data[CONTROL_PERMITS_KEY] || {}) };
    permits[operationId] = { permitId, action, at: Date.now() };
    await chrome.storage.local.set({ [CONTROL_PERMITS_KEY]: permits });
  });
}

async function controlPermitFor(operationId) {
  return withControlPermitStorageLock(async () => {
    const data = await chrome.storage.local.get({ [CONTROL_PERMITS_KEY]: {} });
    return data[CONTROL_PERMITS_KEY]?.[operationId] || null;
  });
}

async function postControlAuditItem(item) {
  const identity = await controlIdentity();
  if (!identity.deviceToken) {
    return { ok: false, error: "SEM AUTORIZAÇÃO" };
  }
  const result = await postExtensionControl("/api/ext/control/audit", {
    product: EXTENSION_CONTROL_PRODUCT,
    deviceId: identity.deviceId,
    permitId: item.permitId || null,
    action: item.action,
    status: item.status,
    operation: item.operation,
  });
  return result;
}

async function enqueueControlAudit(item) {
  return withControlAuditStorageLock(async () => {
    const data = await chrome.storage.local.get({ [CONTROL_OUTBOX_KEY]: [] });
    const outbox = Array.isArray(data[CONTROL_OUTBOX_KEY])
      ? data[CONTROL_OUTBOX_KEY]
      : [];
    const key = `${item.operation.operationId}:${item.action}:${item.status}`;
    const next = outbox.filter((entry) => entry.key !== key);
    next.push({ ...item, key, at: Date.now() });
    await chrome.storage.local.set({
      [CONTROL_OUTBOX_KEY]: next.slice(-100),
    });
  });
}

async function hasPendingControlAudit() {
  return withControlAuditStorageLock(async () => {
    const data = await chrome.storage.local.get({ [CONTROL_OUTBOX_KEY]: [] });
    return Array.isArray(data[CONTROL_OUTBOX_KEY]) && data[CONTROL_OUTBOX_KEY].length > 0;
  });
}

async function sendControlAudit(item, required = false) {
  if (_controlAuditFlushInflight) {
    await _controlAuditFlushInflight.catch(() => {});
  }
  const work = async () => {
    if (
      !required &&
      item.status !== "submitted" &&
      (await hasPendingControlAudit())
    ) {
      await enqueueControlAudit(item);
      return { ok: false, queued: true, error: "AUDITORIA PENDENTE" };
    }
    const result = await postControlAuditItem(item);
    if (!result.ok && !required && item.status !== "submitted") {
      await enqueueControlAudit(item);
    }
    return result;
  };
  const run = _controlAuditSendTail.then(work, work);
  _controlAuditSendTail = run.catch(() => {});
  return run;
}

async function flushControlAuditOutbox() {
  if (_controlAuditFlushInflight) return _controlAuditFlushInflight;
  const run = (async () => {
    await _controlAuditSendTail.catch(() => {});
    const outbox = await withControlAuditStorageLock(async () => {
      const data = await chrome.storage.local.get({ [CONTROL_OUTBOX_KEY]: [] });
      return Array.isArray(data[CONTROL_OUTBOX_KEY])
        ? [...data[CONTROL_OUTBOX_KEY]]
        : [];
    });
    if (!outbox.length) return;
    const keep = [];
    for (let index = 0; index < outbox.length; index += 1) {
      const item = outbox[index];
      const result = await postControlAuditItem(item);
      if (result.ok || result.status === 400 || result.status === 409) continue;
      keep.push(...outbox.slice(index));
      break;
    }
    await withControlAuditStorageLock(async () => {
      await chrome.storage.local.set({
        [CONTROL_OUTBOX_KEY]: keep.slice(-100),
      });
    });
  })();
  _controlAuditFlushInflight = run;
  try {
    return await run;
  } finally {
    if (_controlAuditFlushInflight === run) _controlAuditFlushInflight = null;
  }
}

async function authorizeControlledMutation(action, operation) {
  if (_controlAuditFlushInflight) {
    await _controlAuditFlushInflight.catch(() => {});
  }
  if (action === "open_batch" && (await hasPendingControlAudit())) {
    return {
      ok: false,
      blocked: true,
      error: "AUDITORIA PENDENTE",
      mode: "blocked",
    };
  }
  const lease = await renewExtensionControlLease(true);
  const allowedByLease =
    action === "open_batch"
      ? lease?.allowNewEntries === true && lease.mode === "active"
      : lease?.allowProtection === true &&
        (lease.mode === "active" || lease.mode === "drain");
  if (!allowedByLease || !lease?.leaseId) {
    return {
      ok: false,
      blocked: true,
      error: String(lease?.reason || "BLOQUEADA"),
      mode: lease?.mode || "blocked",
    };
  }

  const identity = await controlIdentity();
  const decision = await postExtensionControl("/api/ext/control/authorize", {
    product: EXTENSION_CONTROL_PRODUCT,
    deviceId: identity.deviceId,
    version: EXTENSION_CONTROL_VERSION,
    leaseId: lease.leaseId,
    action,
    operation,
  });
  if (!decision.ok || decision.allowed !== true || !decision.permit?.permitId) {
    return {
      ok: false,
      blocked: true,
      error: String(decision.reason || decision.error || "BLOQUEADA"),
      mode: decision.mode || lease.mode,
    };
  }

  const permitId = String(decision.permit.permitId);
  await rememberControlPermit(operation.operationId, permitId, action);
  const submitted = await sendControlAudit(
    { permitId, action, status: "submitted", operation },
    true,
  );
  if (!submitted.ok) {
    return {
      ok: false,
      blocked: true,
      error: String(submitted.error || "AUTORIZAÇÃO EXPIRADA"),
      mode: decision.mode || lease.mode,
    };
  }
  return { ok: true, permitId, action, operation };
}

function controlledOperationFromPlace(msg, prepared, eventId) {
  const side = String(msg.side || prepared?.side || "lay").toLowerCase();
  const operationId = String(msg.operationId || "").trim();
  const score = String(msg.score || "3-3");
  return {
    operationId,
    eventId: String(eventId || prepared?.quote?.eventId || ""),
    eventName: String(msg.eventName || prepared?.quote?.eventName || ""),
    marketId: String(msg.marketId || prepared?.quote?.marketId || ""),
    marketName: score,
    minute: Number.isFinite(Number(msg.minute)) ? Number(msg.minute) : null,
    totalStake: Number(prepared?.stake || msg.amount || 0) || null,
    expectedProfit: Number.isFinite(Number(msg.expectedProfit))
      ? Number(msg.expectedProfit)
      : null,
    legs: [
      {
        runnerId: String(msg.runnerId || prepared?.quote?.runnerId || ""),
        selection: `${side.toUpperCase()} ${score}`,
        odds: Number(prepared?.odds || msg.odds || 0) || null,
        stake: Number(prepared?.stake || 0) || null,
        matchedStake: null,
        remainingStake: Number(prepared?.stake || 0) || null,
      },
    ],
    message: side === "back" ? "Back" : "Lay",
  };
}

async function recordControlledOutcome(control, status, message = "") {
  if (!control?.operation?.operationId) return;
  const operation = {
    ...control.operation,
    message: String(message || control.operation.message || "").slice(0, 500),
  };
  await sendControlAudit({
    permitId: control.permitId,
    action: control.action,
    status,
    operation,
  });
}

async function ackExtSignal(origin, id, status, error) {
  try {
    const identity = await controlIdentity();
    const headers = await tips3x3RequestHeaders(origin, {
      "Content-Type": "application/json",
    }, true);
    await fetch(`${origin}/api/ext/signal/ack`, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify({
        id,
        status,
        product: EXTENSION_CONTROL_PRODUCT,
        deviceId: identity.deviceId,
        error: error ? String(error).slice(0, 300) : undefined,
      }),
    });
  } catch {
    /* ignore */
  }
}

/** Sinais já reivindicados que ficaram para trás (EM TRADE) e serão retentados. */
const _extSignalRetry = new Map();
const SIGNAL_RETRY_WINDOW_MS = 60_000;

/** Registra no painel a ordem que não saiu, com o motivo. */
async function reportSignalNotPlaced(origin, payload, reason) {
  const score = String(payload.score || "");
  const kind =
    payload.kind ||
    (score === "3-3" ? "lay-3x3" : score ? "eventos-raros" : "");
  if (!payload.eventId || !score || !(Number(payload.layOdds) > 1.01)) return;
  try {
    await fetch(`${origin}/api/indications`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind,
        eventId: String(payload.eventId),
        eventName: payload.eventName || "",
        home: payload.home || "",
        away: payload.away || "",
        scoreLabel: score,
        layOdds: Number(payload.layOdds),
        minute: payload.minute ?? null,
        liveScoreLabel: payload.liveScore || null,
        source: "extensao",
        execStatus: "failed",
        event: {
          type: "failed",
          odds: Number(payload.layOdds) || null,
          message: reason,
        },
      }),
    });
  } catch {
    /* reporte nunca pode derrubar o poll */
  }
}

/** Mostra o motivo no painel flutuante da bolsa (antes só ia para o vazio). */
async function notifyTabsSignalNotPlaced(payload, reason) {
  try {
    const tabs = await chrome.tabs.query({ url: EXCHANGE_TAB_PATTERNS });
    for (const tab of tabs) {
      if (!tab?.id) continue;
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "BA_TIPS3X3_SIGNAL_DROPPED",
          payload: {
            eventId: String(payload.eventId || ""),
            eventName: payload.eventName || "",
            score: payload.score || "",
            layOdds: Number(payload.layOdds) || null,
            reason,
          },
        });
      } catch {
        /* aba sem content script */
      }
    }
  } catch {
    /* ignore */
  }
}

async function deliverExtSignal(origin, signal) {
  const p = signal.payload || {};
  const entryRes = await handleTips3x3AutoEntry({
    eventId: p.eventId,
    eventName: p.eventName || "",
    score: p.score || "3-3",
    kind: p.kind || "",
    home: p.home || "",
    away: p.away || "",
    minute: p.minute ?? null,
    liveScore: p.liveScore || "",
    layOdds: Number(p.layOdds),
    marketId: p.marketId || "",
    runnerId: p.runnerId || "",
    operationId: p.operationId || signal.id || "",
    candidateId: p.candidateId || "",
    entryTotal: p.entryTotal,
    stopAtTotal: p.stopAtTotal,
    mexchangeUrl: p.mexchangeUrl || "",
    exitMode: p.exitMode || "",
    at: Number(p.at) || signal.createdAt || Date.now(),
    dedupeKey: p.dedupeKey || "",
  });

  if (entryRes?.manual) {
    _extSignalRetry.delete(signal.id);
    await ackExtSignal(origin, signal.id, "failed", "EXTENSÃO DESLIGADA");
    return;
  }

  if (entryRes?.ok || entryRes?.armed || entryRes?.deduped) {
    _extSignalRetry.delete(signal.id);
    await ackExtSignal(origin, signal.id, "acked");
    return;
  }

  // Sem saldo / pausa: ack silencioso (sem spam de erro no HUD a cada poll).
  if (entryRes?.insufficientBalance) {
    _extSignalRetry.delete(signal.id);
    const reason = String(entryRes.error || "SEM SALDO").slice(0, 300);
    if (Date.now() - _noFundsNotifiedAt > 60_000) {
      _noFundsNotifiedAt = Date.now();
      await notifyTabsSignalNotPlaced(p, reason);
    }
    await ackExtSignal(origin, signal.id, "failed", reason);
    return;
  }

  // "EM TRADE" é adiamento, não descarte: o sinal já foi reivindicado e o
  // servidor não o devolve, então a retentativa fica aqui.
  if (entryRes?.busy) {
    const prev = _extSignalRetry.get(signal.id);
    const firstAt = prev?.firstAt ?? Date.now();
    if (Date.now() - firstAt < SIGNAL_RETRY_WINDOW_MS) {
      _extSignalRetry.set(signal.id, {
        signal,
        firstAt,
        lastError: entryRes.error || "EM TRADE",
      });
      return;
    }
  }

  _extSignalRetry.delete(signal.id);
  const reason = String(entryRes?.error || "entrada não executada").slice(0, 300);
  // Mercado desligado de propósito não é falha de execução.
  if (!entryRes?.marketOff) {
    await reportSignalNotPlaced(origin, p, reason);
  }
  await notifyTabsSignalNotPlaced(p, reason);
  await ackExtSignal(origin, signal.id, "failed", reason);
}

async function retryPendingExtSignals(origin) {
  if (!_extSignalRetry.size) return;
  for (const [, entry] of [..._extSignalRetry]) {
    await deliverExtSignal(origin, entry.signal);
  }
}

/**
 * Mercados ligados nas pills do painel. Quem manda é o painel: o HUD passa a
 * espelhar essa escolha em vez de manter uma lista própria, que divergia e
 * fazia o sinal ser recusado com "mercado desabilitado".
 */
let _panelMarketsSig = "";

async function applyPanelMarkets(markets) {
  void markets;
  const next = {
    lay_3_3: true,
    lay_qov: true,
    lay_eventos_raros: false,
    lay_lucro_certo: false,
    lay_over_35: false,
    lay_over_45: false,
    lay_over_limit_pressure: true,
  };
  const sig = JSON.stringify(next);
  if (sig === _panelMarketsSig) return;
  _panelMarketsSig = sig;
  await chrome.storage.sync.set({ enabledMarkets: next, marketsFromPanel: false });
}

async function pollExtSignalQueue() {
  if (_extSignalPollInflight) return;
  _extSignalPollInflight = true;
  try {
    const origin = await resolveTips3x3ApiOrigin();
    const lease = await renewExtensionControlLease(false);
    const localConfig = await chrome.storage.sync.get({ enabled: false });
    const localEnabled = localConfig.enabled === true;
    const busyBeforeScan = await isTradeBusyBlockingEntry("");
    if (
      lease?.allowProtection === true &&
      (localEnabled || busyBeforeScan.busy)
    ) {
      await requestUnifiedLiveScan(
        origin,
        localEnabled &&
          lease.allowNewEntries === true &&
          !busyBeforeScan.busy,
      );
    }
    if (!localEnabled) return;
    if (
      lease?.mode !== "active" ||
      lease?.allowNewEntries !== true
    ) {
      return;
    }
    if (busyBeforeScan.busy) return;
    const busyAfterScan = await isTradeBusyBlockingEntry("");
    if (busyAfterScan.busy) return;
    await retryPendingExtSignals(origin);
    const busyAfterRetry = await isTradeBusyBlockingEntry("");
    if (busyAfterRetry.busy) return;

    const identity = await controlIdentity();
    const headers = await tips3x3RequestHeaders(origin, {}, true);
    const res = await fetch(
      `${origin}/api/ext/signal?claim=1&product=${encodeURIComponent(EXTENSION_CONTROL_PRODUCT)}&deviceId=${encodeURIComponent(identity.deviceId)}`,
      {
      method: "GET",
      credentials: "include",
      cache: "no-store",
      headers,
      },
    );
    if (res.status === 401) return;
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    await applyPanelMarkets(data?.markets);
    const signal = data?.signal;
    if (!signal?.id || !signal?.payload?.eventId) return;

    await deliverExtSignal(origin, signal);
  } catch (e) {
    console.warn("[Bolsa Manual] poll ext signal", e?.message || e);
  } finally {
    _extSignalPollInflight = false;
  }
}

function ensureExtSignalPollAlarm() {
  try {
    chrome.alarms.create(EXT_SIGNAL_POLL_ALARM, { periodInMinutes: 0.5 });
    // Config de trade fica SÓ na extensão (HUD) — sem sync do admin.
    try {
      chrome.alarms.clear(EXT_CONFIG_SYNC_ALARM);
    } catch {
      /* ignore */
    }
  } catch {
    /* ignore */
  }
}

/**
 * Porta viva com a aba da bolsa. Sem ela o service worker dorme e o poll de
 * 2s fica refém do timer da aba, que o Chrome estrangula para 1/min quando a
 * aba está em segundo plano — o sinal chegava velho e era descartado.
 */
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ba-keepalive") return;
  port.onMessage.addListener(() => {
    void pollExtSignalQueue();
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
  });
});

const EXT_CONFIG_SYNC_ALARM = "tips3x3-ext-config-sync";

/**
 * Config de operação (mercados, stake%, lucro) é exclusividade da extensão (HUD).
 * Admin /api/ext/config NÃO sobrescreve mais — evita divergência com o painel.
 */
async function syncPanelDefaults() {
  /* no-op de propósito */
}

/** Toda ordem da extensão vira histórico do usuário logado no painel. */
async function reportOperationToPanel(payload) {
  if (!payload?.eventId || !payload?.scoreLabel) return { ok: false };
  try {
    const origin = await resolveTips3x3ApiOrigin();
    const res = await fetch(`${origin}/api/indications`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, source: "extensao" }),
    });
    return { ok: res.ok, status: res.status };
  } catch (e) {
    console.warn("[Bolsa Manual] report", e?.message || e);
    return { ok: false, error: String(e?.message || e) };
  }
}

async function reportControlledTelemetry(payload) {
  const operationId = String(payload?.operationId || "").trim();
  if (!operationId) return { ok: false, skipped: true };
  const eventType = String(payload?.event?.type || "");
  const permit = await controlPermitFor(operationId);
  const action =
    permit?.action ||
    (/back|green|forced-exit|settle/i.test(eventType)
      ? "protect_pending"
      : "open_batch");
  const status =
    /green|forced-exit|completed|settle/i.test(eventType)
      ? "completed"
      : eventType === "failed" || payload.execStatus === "failed"
        ? "failed"
        : /matched|partial/i.test(eventType)
          ? "partial"
          : "accepted";
  const operation = {
    operationId,
    eventId: String(payload.eventId || ""),
    eventName: String(payload.eventName || ""),
    marketId: String(payload.marketId || ""),
    marketName: String(payload.scoreLabel || ""),
    minute: Number.isFinite(Number(payload.minute)) ? Number(payload.minute) : null,
    totalStake: Number(payload.stake || 0) || null,
    expectedProfit: Number.isFinite(Number(payload.expectedProfit))
      ? Number(payload.expectedProfit)
      : null,
    realizedProfit: Number.isFinite(Number(payload.event?.profit))
      ? Number(payload.event.profit)
      : null,
    legs: [
      {
        runnerId: String(payload.runnerId || ""),
        selection: `${/back|green|forced-exit|settle/i.test(eventType) ? "BACK" : "LAY"} ${String(payload.scoreLabel || "")}`,
        odds: Number(payload.event?.odds || payload.layOdds || 0) || null,
        stake: Number(payload.event?.stake || payload.stake || 0) || null,
        matchedStake: /matched|green|forced-exit|settle/i.test(eventType)
          ? Number(payload.event?.stake || payload.stake || 0) || null
          : null,
        remainingStake: null,
      },
    ],
    message: String(payload.event?.message || eventType || "").slice(0, 500),
  };
  return sendControlAudit({
    permitId: permit?.permitId || null,
    action,
    status,
    operation,
  });
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === EXT_SIGNAL_POLL_ALARM) {
    void pollExtSignalQueue();
  }
  if (alarm.name === EXT_CONFIG_SYNC_ALARM) {
    void syncPanelDefaults();
  }
});

// Poll ~2s enquanto o SW estiver acordado (aba exchange / mensagens).
setInterval(() => {
  void pollExtSignalQueue();
}, 2000);

setInterval(() => {
  void renewExtensionControlLease(false);
}, CONTROL_LEASE_REFRESH_MS);

/** Varre resíduo de trade ao acordar: lock velho travava toda entrada nova. */
async function sweepStaleTradeState() {
  try {
    const data = await chrome.storage.local.get({
      openPosition: null,
      tradeLock: null,
      lockedEntryAt: 0,
      activeTrade: null,
      trackedOffers: [],
    });
    // Anti-abandono: ledger/watch vivo → não apaga posição/lock.
    const trade = data.activeTrade;
    const tradeAge =
      Date.now() - Number(trade?.updatedAt || trade?.startedAt || trade?.at || 0);
    const tradeAlive =
      trade &&
      trade.phase &&
      trade.phase !== "closed" &&
      tradeAge >= 0 &&
      tradeAge < 4 * 3600_000;
    const trackedAlive = (Array.isArray(data.trackedOffers) ? data.trackedOffers : []).some(
      (t) =>
        t &&
        !t.abandon &&
        (t.side === "lay" || t.side === "back") &&
        Date.now() - Number(t.placedAt || 0) < 4 * 3600_000,
    );
    if (tradeAlive || trackedAlive) return;

    const posAt = Number(data.lockedEntryAt || 0);
    const posStale =
      !!data.openPosition && (!posAt || Date.now() - posAt > STALE_POSITION_MS);
    const lockAge = Date.now() - Number(data.tradeLock?.at || 0);
    const lockStale =
      !!data.tradeLock?.eventId &&
      lockAge >
        (data.tradeLock.phase === "inflight"
          ? STALE_LOCK_INFLIGHT_MS
          : STALE_LOCK_ACTIVE_MS);
    if (posStale || lockStale) {
      await dropStaleTradeState("varredura na inicialização");
    }
  } catch {
    /* ignore */
  }
}

ensureExtSignalPollAlarm();
void loadNoFundsPause();
void sweepStaleTradeState();
void syncPanelDefaults();

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;
  const url = tab.url || "";
  if (url.startsWith("chrome://") || url.startsWith("edge://") || url.startsWith("about:")) {
    return;
  }
  try {
    await showPanelOnTab(tab.id);
  } catch (err) {
    console.error("[Bolsa Manual] não foi possível abrir o painel", err);
  }
});
