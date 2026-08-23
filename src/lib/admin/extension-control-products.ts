export const LEGACY_SUREBET_LIVE_PRODUCT = "surebet-betbra-live";
export const SUREBET_LIVE_PRODUCT = "surebet-betespecial-mixed";
export const LUCRO_CERTO_PRODUCT = "lucro-certo-betbra-live";
export const LUCRO_CERTO_BETESPECIAL_PRODUCT =
  "lucro-certo-betespecial-live";
export const TIPS3X3_LAYBACK_BETBRA_PRODUCT =
  "tips3x3-layback-betbra-live";
export const TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT =
  "tips3x3-layback-betespecial-live";

export const TIPS3X3_LAYBACK_PRODUCTS = [
  TIPS3X3_LAYBACK_BETBRA_PRODUCT,
  TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT,
] as const;

export function isTips3x3LayBackProduct(
  value: unknown,
): value is (typeof TIPS3X3_LAYBACK_PRODUCTS)[number] {
  return TIPS3X3_LAYBACK_PRODUCTS.includes(
    String(value || "") as (typeof TIPS3X3_LAYBACK_PRODUCTS)[number],
  );
}

export const EXTENSION_CONTROL_PRODUCTS = [
  SUREBET_LIVE_PRODUCT,
  LUCRO_CERTO_PRODUCT,
  LUCRO_CERTO_BETESPECIAL_PRODUCT,
  TIPS3X3_LAYBACK_BETBRA_PRODUCT,
  TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT,
] as const;

export type ExtensionControlProduct =
  (typeof EXTENSION_CONTROL_PRODUCTS)[number];

export function isExtensionControlProduct(
  value: unknown,
): value is ExtensionControlProduct {
  return EXTENSION_CONTROL_PRODUCTS.includes(
    String(value || "") as ExtensionControlProduct,
  );
}
