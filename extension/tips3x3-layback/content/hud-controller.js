(() => {
  if (window !== window.top || window.__TIPS3X3_LAYBACK_HUD_CONTROLLER__) return;
  window.__TIPS3X3_LAYBACK_HUD_CONTROLLER__ = true;

  const SOUND_KEY = "soundAlerts";
  const BANKROLL_KEY = "bankrollPct";
  const LEGACY_PERCENT_SELECTORS = [
    "[data-stake-pct-over]",
    "[data-stake-pct-over45]",
    "[data-stake-pct-qov]",
    "[data-stake-pct-lolp]",
  ];
  let audioContext = null;
  let soundEnabled = true;
  let configuredPercent = 5;

  function clampPercent(value) {
    const number = Number(value);
    return Number.isFinite(number)
      ? Math.max(1, Math.min(100, Math.round(number)))
      : 5;
  }

  function unlockAudio() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return null;
    if (!audioContext) audioContext = new AudioContext();
    if (audioContext.state === "suspended") void audioContext.resume();
    return audioContext;
  }

  function playAlert(kind = "sent") {
    if (!soundEnabled) return;
    try {
      const context = unlockAudio();
      if (!context) return;
      const notes = kind === "closed" || kind === "matched"
        ? [660, 880, 1100]
        : kind === "emergency"
          ? [420, 330, 260]
          : [740, 980];
      const now = context.currentTime;
      notes.forEach((frequency, index) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const start = now + index * 0.12;
        oscillator.type = "sine";
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start);
        oscillator.stop(start + 0.18);
      });
    } catch {
      // O HUD continua funcional quando WebAudio estiver indisponível.
    }
  }

  function mirrorPercent(root, rawValue) {
    const value = clampPercent(rawValue);
    const output = root.querySelector("[data-bank-pct-value]");
    if (output) output.textContent = `${value}%`;
    for (const selector of LEGACY_PERCENT_SELECTORS) {
      const input = root.querySelector(selector);
      if (input) input.value = String(value);
    }
    return value;
  }

  function bindLogoFallback(root) {
    const image = root.querySelector("[data-brand-logo]");
    const mark = root.querySelector("[data-brand-mark]");
    if (!image || !mark) return;
    const fallback = () => mark.classList.add("is-logo-fallback");
    image.addEventListener("error", fallback, { once: true });
    if (image.complete && image.naturalWidth === 0) fallback();
  }

  function bindRoot(root) {
    if (!root || root.__tips3x3LaybackBound) return;
    root.__tips3x3LaybackBound = true;
    const sound = root.querySelector("[data-sound]");
    const percent = root.querySelector("[data-stake-pct]");

    if (percent) {
      percent.value = String(configuredPercent);
      mirrorPercent(root, configuredPercent);
      percent.addEventListener("input", () => {
        configuredPercent = mirrorPercent(root, percent.value);
      });
      percent.addEventListener("change", () => {
        configuredPercent = mirrorPercent(root, percent.value);
        void chrome.storage.sync.set({ [BANKROLL_KEY]: configuredPercent });
      });
      // O executor legado pinta o valor depois de montar o Shadow DOM. Reaplica
      // a chave unificada e dispara apenas `input`, que atualiza o STATE sem
      // simular um clique nem iniciar uma operação.
      const enforceConfiguredPercent = () => {
        percent.value = String(configuredPercent);
        mirrorPercent(root, configuredPercent);
        percent.dispatchEvent(new Event("input", { bubbles: true }));
      };
      setTimeout(enforceConfiguredPercent, 0);
      setTimeout(enforceConfiguredPercent, 500);
    }

    if (sound) {
      sound.checked = soundEnabled;
      sound.addEventListener("change", () => {
        soundEnabled = Boolean(sound.checked);
        if (soundEnabled) {
          unlockAudio();
          playAlert("sent");
        }
        void chrome.storage.sync.set({ [SOUND_KEY]: soundEnabled });
      });
    }

    root.addEventListener("pointerdown", unlockAudio, { passive: true });
    bindLogoFallback(root);
  }

  function findAndBind() {
    const host = document.querySelector("#ba-root-host, #bm-root-host");
    if (host?.shadowRoot) bindRoot(host.shadowRoot);
  }

  chrome.storage.sync.get({ [SOUND_KEY]: true, [BANKROLL_KEY]: null, stakePct: 5 }, (stored) => {
    if (!chrome.runtime.lastError) {
      soundEnabled = stored[SOUND_KEY] !== false;
      configuredPercent = clampPercent(stored[BANKROLL_KEY] ?? stored.stakePct);
    }
    findAndBind();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    const host = document.querySelector("#ba-root-host, #bm-root-host");
    if (area === "sync" && changes[SOUND_KEY]) {
      soundEnabled = changes[SOUND_KEY].newValue !== false;
      const sound = host?.shadowRoot?.querySelector("[data-sound]");
      if (sound) sound.checked = soundEnabled;
    }
    if (area === "sync" && changes[BANKROLL_KEY]) {
      configuredPercent = clampPercent(changes[BANKROLL_KEY].newValue);
      const root = host?.shadowRoot;
      const percent = root?.querySelector("[data-stake-pct]");
      if (percent) percent.value = String(configuredPercent);
      if (root) mirrorPercent(root, configuredPercent);
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "TIPS3X3_LAYBACK_PLAY_SOUND") {
      playAlert(message.kind || "sent");
    }
  });

  document.addEventListener("tips3x3-layback-alert", (event) => {
    playAlert(event.detail?.kind || "sent");
  });

  new MutationObserver(findAndBind).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  findAndBind();
})();
