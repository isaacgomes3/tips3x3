(() => {
  const API_KEY = "__SUREBET_TICKLAY_SESSION_ACK__";
  const WATCH_KEY = "__SUREBET_TICKLAY_SESSION_ACK_WATCH__";
  const INTERACTIVE_SELECTOR = [
    "button",
    "[role='button']",
    "a",
    "input[type='button']",
    "input[type='submit']"
  ].join(",");
  const DIALOG_SELECTOR = [
    "mat-dialog-container",
    ".mat-dialog-container",
    ".mat-mdc-dialog-container",
    "[role='dialog']",
    "[aria-modal='true']",
    "dialog",
    "app-dialog"
  ].join(",");
  const OWN_HOST_SELECTOR = "#surebet-ticklay-root-host";
  const CLICK_COOLDOWN_MS = 2_500;
  const FALLBACK_SCAN_MS = 750;
  const SHADOW_RESCAN_MS = 5_000;

  function normalizeText(value) {
    return String(value ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  function isSessionWarningText(value) {
    const text = normalizeText(value);
    return text.includes("alerta de jogo responsavel")
      && /tempo gasto apos o ultimo login\s*:\s*\d{1,3}:[0-5]\d:[0-5]\d(?![\d:])/.test(text);
  }

  function isAckButtonText(value) {
    return normalizeText(value) === "continuar jogando";
  }

  function isExitButtonText(value) {
    return normalizeText(value) === "sair agora";
  }

  function isSafeSessionDialog(dialogText, buttonLabels) {
    const labels = Array.isArray(buttonLabels) ? buttonLabels : [];
    return isSessionWarningText(dialogText)
      && labels.some(isAckButtonText)
      && labels.some(isExitButtonText);
  }

  self[API_KEY] = Object.freeze({
    normalizeText,
    isSessionWarningText,
    isAckButtonText,
    isExitButtonText,
    isSafeSessionDialog
  });

  if (typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  if (self[WATCH_KEY]) return;
  self[WATCH_KEY] = true;

  const searchRoots = new Set();
  const observedRoots = new WeakSet();
  const observers = [];
  let scanQueued = false;
  let lastClickAt = 0;

  function isElement(value) {
    return typeof Element !== "undefined" && value instanceof Element;
  }

  function elementLabel(element) {
    if (!isElement(element)) return "";
    return element instanceof HTMLInputElement
      ? element.value || element.getAttribute("aria-label") || ""
      : element.innerText || element.textContent || element.getAttribute("aria-label") || "";
  }

  function isOwnInterface(element) {
    return Boolean(isElement(element) && element.closest?.(OWN_HOST_SELECTOR));
  }

  function isVisible(element) {
    if (!isElement(element) || !element.isConnected || isOwnInterface(element)) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isEnabled(element) {
    return isVisible(element)
      && !element.disabled
      && element.getAttribute("aria-disabled") !== "true";
  }

  function labelsInside(scope) {
    if (!scope?.querySelectorAll) return [];
    return [...scope.querySelectorAll(INTERACTIVE_SELECTOR)]
      .filter(isVisible)
      .map(elementLabel);
  }

  function safeScopeForButton(button) {
    if (!isEnabled(button) || !isAckButtonText(elementLabel(button))) return null;
    const scope = button.closest(DIALOG_SELECTOR);
    if (!scope || !isVisible(scope) || scope === document.body || scope === document.documentElement) return null;
    const dialogText = scope.innerText || scope.textContent || "";
    return isSafeSessionDialog(dialogText, labelsInside(scope)) ? scope : null;
  }

  function findSafeButton() {
    for (const root of searchRoots) {
      if (!root?.querySelectorAll) continue;
      const buttons = root.querySelectorAll(INTERACTIVE_SELECTOR);
      for (const button of buttons) {
        if (isAckButtonText(elementLabel(button)) && safeScopeForButton(button)) return button;
      }
    }
    return null;
  }

  function scan() {
    if (Date.now() - lastClickAt < CLICK_COOLDOWN_MS) return false;
    const button = findSafeButton();
    if (!button || !safeScopeForButton(button)) return false;

    // Revalida no instante do clique e aciona apenas o controle positivo exato.
    lastClickAt = Date.now();
    try {
      button.focus?.({ preventScroll: true });
    } catch {
      // Alguns elementos personalizados não aceitam opções em focus().
    }
    button.click();
    return true;
  }

  function queueScan() {
    if (scanQueued) return;
    scanQueued = true;
    const run = () => {
      scanQueued = false;
      scan();
    };
    // rAF pode permanecer suspenso indefinidamente em uma aba oculta.
    setTimeout(run, 0);
  }

  function discoverShadowRoots(root) {
    if (!root?.querySelectorAll) return;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) addSearchRoot(element.shadowRoot);
    }
  }

  function inspectAddedNode(node) {
    if (!isElement(node)) return;
    if (node.shadowRoot) addSearchRoot(node.shadowRoot);
    discoverShadowRoots(node);
  }

  function addSearchRoot(root) {
    if (!root || searchRoots.has(root)) return;
    searchRoots.add(root);

    const target = root === document ? document.documentElement : root;
    if (target && !observedRoots.has(root)) {
      const observer = new MutationObserver((mutations) => {
        let receivedAddedNode = false;
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            receivedAddedNode = true;
            inspectAddedNode(node);
          }
        }
        if (receivedAddedNode) queueScan();
      });
      observer.observe(target, { childList: true, subtree: true });
      observedRoots.add(root);
      observers.push(observer);
    }
    discoverShadowRoots(root);
  }

  addSearchRoot(document);
  queueScan();
  setInterval(queueScan, FALLBACK_SCAN_MS);
  setInterval(() => discoverShadowRoots(document), SHADOW_RESCAN_MS);
})();
