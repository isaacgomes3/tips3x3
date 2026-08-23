(() => {
  const assetUrl = (path, fallback) => {
    try {
      return globalThis.chrome?.runtime?.getURL(path) || fallback;
    } catch {
      return fallback;
    }
  };

  const BRANDS = Object.freeze({
    betbra: Object.freeze({
      id: "betbra",
      label: "BetBra",
      title: "BetBra",
      monogram: "BB",
      logoUrl: assetUrl(
        "icons/betbra-logo.svg",
        "https://betbra.bet.br/assets/logo.svg",
      ),
      iconUrl: "https://betbra.bet.br/assets/android-icon-192x192.png",
      colors: Object.freeze({
        background: "#1D1D1D",
        accent: "#0AA614",
        secondary: "#F2BB16",
        strong: "#0014D2",
        text: "#FFFFFF",
      }),
    }),
    betespecial: Object.freeze({
      id: "betespecial",
      label: "BetEspecial",
      title: "BetEspecial",
      monogram: "BE",
      logoUrl: assetUrl(
        "icons/betespecial-logo.svg",
        "https://betespecial.bet.br/assets/logo.svg",
      ),
      iconUrl: "",
      colors: Object.freeze({
        background: "#0E3232",
        accent: "#C7AB71",
        secondary: "#94733F",
        strong: "#C7AB71",
        text: "#F6F5E6",
      }),
    }),
  });

  function venueFromHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    return host.includes("betespecial") ? "betespecial" : "betbra";
  }

  function resolveBrand(venue) {
    const key = String(venue || "").toLowerCase();
    return BRANDS[key] || BRANDS[venueFromHost(globalThis.location?.hostname)];
  }

  self.__TIPS3X3_LAYBACK_BRANDS__ = BRANDS;
  self.__TIPS3X3_LAYBACK_RESOLVE_BRAND__ = resolveBrand;
  self.__TIPS3X3_LAYBACK_CONFIG__ = resolveBrand(
    self.__TIPS3X3_LAYBACK_VENUE__,
  );
})();
