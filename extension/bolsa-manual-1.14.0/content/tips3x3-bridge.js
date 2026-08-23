/**
 * Roda no tips3x3.com / localhost — encaminha alertas ENTRAR / FT para o background.
 */
(() => {
  if (window.__BA_TIPS3X3_BRIDGE__) return;
  window.__BA_TIPS3X3_BRIDGE__ = true;

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== "tips3x3") return;
    if (
      data.type !== "TIPS3X3_AUTO_ENTRY" &&
      data.type !== "TIPS3X3_MATCH_FINISHED" &&
      data.type !== "TIPS3X3_SCORE_UPDATE"
    ) {
      return;
    }
    const payload = data.payload;
    if (!payload?.eventId) return;

    try {
      chrome.runtime.sendMessage({ type: data.type, payload }, (res) => {
        if (chrome.runtime.lastError) {
          console.warn("[Bolsa Manual] bridge:", chrome.runtime.lastError.message);
          return;
        }
        if (res && !res.ok && data.type === "TIPS3X3_AUTO_ENTRY") {
          console.warn("[Bolsa Manual] auto entry:", res.error || res);
        }
      });
    } catch (e) {
      console.warn("[Bolsa Manual] bridge fail", e);
    }
  });
})();
