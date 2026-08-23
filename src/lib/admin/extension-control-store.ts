import fs from "fs";
import path from "path";
import { createHash, randomUUID, timingSafeEqual } from "crypto";

export const LEGACY_SUREBET_LIVE_PRODUCT = "surebet-betbra-live";
export const SUREBET_LIVE_PRODUCT = "surebet-betespecial-mixed";
export const LUCRO_CERTO_PRODUCT = "lucro-certo-betbra-live";
export const LUCRO_CERTO_BETESPECIAL_PRODUCT = "lucro-certo-betespecial-live";
export const TIPS3X3_LAYBACK_BETBRA_PRODUCT =
  "tips3x3-layback-betbra-live";
export const TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT =
  "tips3x3-layback-betespecial-live";
export const EXTENSION_CONTROL_PRODUCTS = [
  SUREBET_LIVE_PRODUCT,
  LUCRO_CERTO_PRODUCT,
  LUCRO_CERTO_BETESPECIAL_PRODUCT,
  TIPS3X3_LAYBACK_BETBRA_PRODUCT,
  TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT,
] as const;

export function isExtensionControlProduct(value: unknown): value is string {
  return EXTENSION_CONTROL_PRODUCTS.includes(
    String(value || "") as (typeof EXTENSION_CONTROL_PRODUCTS)[number],
  );
}
// Autoriza clientes antigos mesmo quando o relógio do navegador está alguns
// segundos adiantado em relação ao VPS. A política continua sendo revalidada
// no servidor imediatamente antes de cada POST/PUT.
export const EXTENSION_LEASE_TTL_MS = 60_000;
export const EXTENSION_PERMIT_TTL_MS = 60_000;
const MAX_DEVICES_PER_USER = 12;
const DEVICE_RETENTION_MS = 90 * 24 * 60 * 60 * 1_000;

export type ExtensionControlMode = "active" | "drain" | "blocked";
export type ExtensionAction = "open_batch" | "protect_pending";
export type ExtensionOperationStatus =
  | "authorized"
  | "denied"
  | "submitted"
  | "accepted"
  | "confirmation-unknown"
  | "partial"
  | "completed"
  | "failed";

export type ExtensionPolicy = {
  mode: ExtensionControlMode;
  minVersion: string;
  reason: string;
  updatedAt: string;
  updatedBy: string;
  revision: number;
};

export type ExtensionDevice = {
  key: string;
  deviceId: string;
  email: string;
  product: string;
  version: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastLeaseAt: string | null;
  pendingCount: number;
  running: boolean;
  localEnabled: boolean;
  modeOverride: ExtensionControlMode | null;
  resolvedMode: ExtensionControlMode;
  lastOperationAt: string | null;
};

export type ExtensionLeg = {
  runnerId: string;
  selection: string;
  odds: number | null;
  stake: number | null;
  matchedStake: number | null;
  remainingStake: number | null;
};

export type ExtensionOperation = {
  operationId: string;
  permitId: string | null;
  email: string;
  product: string;
  deviceId: string;
  action: ExtensionAction;
  status: ExtensionOperationStatus;
  /**
   * Marca que esta operação nasceu de `open_batch`. A ação corrente pode virar
   * `protect_pending` durante o Back, portanto `action` sozinho não identifica
   * mais quem ocupa a vaga global de entrada.
   *
   * É opcional somente para ler stores anteriores a esta barreira. Registros
   * legados sem a marca são tratados de forma conservadora como entradas.
   */
  entryOperation?: boolean;
  eventId: string;
  eventName: string;
  marketId: string;
  marketName: string;
  minute: number | null;
  totalStake: number | null;
  expectedProfit: number | null;
  realizedProfit: number | null;
  legs: ExtensionLeg[];
  message: string;
  createdAt: string;
  updatedAt: string;
  mutationStartedAt: string | null;
  completedAt: string | null;
};

type StoredPermit = {
  permitId: string;
  operationId: string;
  email: string;
  product: string;
  deviceId: string;
  action: ExtensionAction;
  issuedAt: string;
  expiresAt: string;
  usedAt: string | null;
};

type StoredLease = {
  leaseId: string;
  email: string;
  product: string;
  deviceId: string;
  version: string;
  issuedAt: string;
  expiresAt: string;
  policyRevision: number;
};

type AuditItem = {
  id: string;
  at: string;
  actor: string;
  action: string;
  target: string;
  detail: string;
};

type UserPreauthorization = {
  enabled: boolean;
  updatedAt: string;
  updatedBy: string;
};

type StoreShape = {
  schemaVersion: 1;
  revision: number;
  productPolicies: Record<string, ExtensionPolicy>;
  userPolicies: Record<string, ExtensionPolicy>;
  userPreauthorizations: Record<string, UserPreauthorization>;
  devices: Record<string, ExtensionDevice>;
  deviceCredentials: Record<string, string>;
  leases: Record<string, StoredLease>;
  permits: Record<string, StoredPermit>;
  operations: Record<string, ExtensionOperation>;
  audit: AuditItem[];
};

export type ExtensionOperationInput = {
  operationId: string;
  eventId?: string;
  eventName?: string;
  marketId?: string;
  marketName?: string;
  minute?: number | null;
  totalStake?: number | null;
  expectedProfit?: number | null;
  realizedProfit?: number | null;
  legs?: Array<Partial<ExtensionLeg>>;
  message?: string;
};

let writeQueue = Promise.resolve();

function resolveStorePath() {
  if (process.env.EXTENSION_CONTROL_PATH?.trim()) {
    return process.env.EXTENSION_CONTROL_PATH.trim();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("EXTENSION_CONTROL_PATH precisa apontar para armazenamento persistente fora do deploy.");
  }
  return path.join(
    /* turbopackIgnore: true */ process.cwd(),
    "data",
    "extension-control.json",
  );
}

function nowIso() {
  return new Date().toISOString();
}

function cleanText(value: unknown, max = 240) {
  return String(value ?? "").trim().slice(0, max);
}

function cleanEmail(value: unknown) {
  return cleanText(value, 180).toLowerCase();
}

function finiteOrNull(value: unknown) {
  if (value == null || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function cleanMode(value: unknown): ExtensionControlMode | null {
  return value === "active" || value === "drain" || value === "blocked"
    ? value
    : null;
}

function defaultPolicy(): ExtensionPolicy {
  return {
    mode: "blocked",
    minVersion: "1.7.56",
    reason: "Aguardando liberação do administrador",
    updatedAt: nowIso(),
    updatedBy: "sistema",
    revision: 1,
  };
}

function emptyStore(): StoreShape {
  return {
    schemaVersion: 1,
    revision: 1,
    productPolicies: {
      [SUREBET_LIVE_PRODUCT]: defaultPolicy(),
      [LUCRO_CERTO_PRODUCT]: defaultPolicy(),
      [LUCRO_CERTO_BETESPECIAL_PRODUCT]: { ...defaultPolicy(), minVersion: "1.0.0" },
      [TIPS3X3_LAYBACK_BETBRA_PRODUCT]: {
        ...defaultPolicy(),
        minVersion: "2.0.0",
      },
      [TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT]: {
        ...defaultPolicy(),
        minVersion: "2.0.0",
      },
    },
    userPolicies: {},
    userPreauthorizations: {},
    devices: {},
    deviceCredentials: {},
    leases: {},
    permits: {},
    operations: {},
    audit: [],
  };
}

function normalizeStore(raw: unknown): StoreShape {
  const input = raw && typeof raw === "object" ? (raw as Partial<StoreShape>) : {};
  const base = emptyStore();
  return {
    schemaVersion: 1,
    revision: Math.max(1, Number(input.revision) || 1),
    productPolicies:
      input.productPolicies && typeof input.productPolicies === "object"
        ? { ...base.productPolicies, ...input.productPolicies }
        : base.productPolicies,
    userPolicies:
      input.userPolicies && typeof input.userPolicies === "object"
        ? input.userPolicies
        : {},
    userPreauthorizations:
      input.userPreauthorizations && typeof input.userPreauthorizations === "object"
        ? input.userPreauthorizations
        : {},
    devices:
      input.devices && typeof input.devices === "object" ? input.devices : {},
    deviceCredentials:
      input.deviceCredentials && typeof input.deviceCredentials === "object"
        ? input.deviceCredentials
        : {},
    leases:
      input.leases && typeof input.leases === "object" ? input.leases : {},
    permits:
      input.permits && typeof input.permits === "object" ? input.permits : {},
    operations:
      input.operations && typeof input.operations === "object"
        ? input.operations
        : {},
    audit: Array.isArray(input.audit) ? input.audit.slice(-2_000) : [],
  };
}

function readStore(): StoreShape {
  const storePath = resolveStorePath();
  try {
    if (!fs.existsSync(storePath)) return emptyStore();
    return normalizeStore(JSON.parse(fs.readFileSync(storePath, "utf8")));
  } catch (error) {
    console.error("[extension-control] read failed", error);
    throw error;
  }
}

function writeStore(data: StoreShape) {
  const storePath = resolveStorePath();
  const dir = path.dirname(storePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${storePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {
    encoding: "utf8",
    mode: 0o600,
  });
  fs.renameSync(tmp, storePath);
}

function withWriteLock<T>(task: (data: StoreShape) => T | Promise<T>): Promise<T> {
  let resolveResult!: (value: T | PromiseLike<T>) => void;
  let rejectResult!: (reason?: unknown) => void;
  const result = new Promise<T>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      try {
        const data = readStore();
        const value = await task(data);
        trimStore(data);
        writeStore(data);
        resolveResult(value);
      } catch (error) {
        rejectResult(error);
      }
    });
  return result;
}

function trimStore(data: StoreShape) {
  const now = Date.now();
  expireStaleEntryReservations(data, now);
  for (const [id, permit] of Object.entries(data.permits)) {
    const operation = data.operations[permit.operationId];
    const isCurrentPermit = operation?.permitId === id;
    const isTerminal = operation ? isTerminalOperationStatus(operation.status) : false;
    const terminalAt = Date.parse(
      operation?.completedAt || operation?.updatedAt || "",
    );
    // O TTL curto limita o início da mutação, não a duração da operação.
    // Preserve a autorização corrente enquanto o lote ainda puder emitir
    // partial/completed; do contrário uma entrada longa perde a auditoria.
    const canDiscardCurrent =
      isTerminal && Number.isFinite(terminalAt) && terminalAt < now - 60_000;
    if (
      Date.parse(permit.expiresAt) < now - 60_000 &&
      (!isCurrentPermit || canDiscardCurrent || !operation)
    ) {
      delete data.permits[id];
    }
  }
  for (const [id, lease] of Object.entries(data.leases)) {
    if (Date.parse(lease.expiresAt) < now - 60_000) delete data.leases[id];
  }
  for (const [key, device] of Object.entries(data.devices)) {
    const hasOpenOperation = Object.values(data.operations).some(
      (operation) =>
        operation.email === device.email &&
        operation.product === device.product &&
        operation.deviceId === device.deviceId &&
        !isTerminalOperationStatus(operation.status),
    );
    if (
      Date.parse(device.lastSeenAt) < now - DEVICE_RETENTION_MS &&
      device.pendingCount === 0 &&
      !hasOpenOperation
    ) {
      delete data.devices[key];
      delete data.deviceCredentials[key];
    }
  }
  // As operações são o extrato permanente da extensão. A consulta é paginada,
  // portanto nunca descarte entradas antigas somente para limitar a resposta do
  // ADM. Permissões e leases continuam tendo retenção curta por serem efêmeros.
  data.audit = data.audit.slice(-2_000);
}

function isTerminalOperationStatus(status: ExtensionOperationStatus) {
  // O cliente traduz cancelamento/rejeição terminal para `failed`. `denied`
  // permanece aqui para compatibilidade com registros antigos do store.
  return status === "completed" || status === "failed" || status === "denied";
}

function isEntryOperation(operation: ExtensionOperation) {
  // A trava de uma entrada é uma regra deste produto LayBack. Surebet e Lucro
  // Certo mantêm seus fluxos existentes e não compartilham essa restrição.
  const singleEntryProduct =
    operation.product === TIPS3X3_LAYBACK_BETBRA_PRODUCT ||
    operation.product === TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT;
  // Antes desta marca existir, toda operação LayBack persistida podia ser uma
  // entrada; o fallback conservador impede liberar duas exposições no upgrade.
  return singleEntryProduct && operation.entryOperation !== false;
}

function entryReservationExpiresAt(
  data: StoreShape,
  operation: ExtensionOperation,
) {
  const permit = operation.permitId ? data.permits[operation.permitId] : null;
  const permitExpiry = Date.parse(permit?.expiresAt || "");
  const stateAt = Date.parse(operation.updatedAt || operation.createdAt || "");
  const stateExpiry = Number.isFinite(stateAt)
    ? stateAt + EXTENSION_PERMIT_TTL_MS
    : 0;
  return Math.max(Number.isFinite(permitExpiry) ? permitExpiry : 0, stateExpiry);
}

function isExpirableEntryReservation(operation: ExtensionOperation) {
  // Somente a abertura ainda não confirmada expira. Depois de accepted/partial
  // — ou quando a ação corrente já é o Back protetivo — a exposição permanece
  // ativa até um evento terminal explícito.
  return (
    operation.action === "open_batch" &&
    (operation.status === "authorized" ||
      operation.status === "submitted" ||
      operation.status === "confirmation-unknown")
  );
}

function failEntryOperation(
  operation: ExtensionOperation,
  reason: string,
  at = nowIso(),
) {
  operation.status = "failed";
  operation.updatedAt = at;
  operation.completedAt = operation.completedAt || at;
  operation.message = cleanText(reason, 500);
}

function expireStaleEntryReservations(data: StoreShape, now = Date.now()) {
  const at = new Date(now).toISOString();
  for (const operation of Object.values(data.operations)) {
    if (
      !isEntryOperation(operation) ||
      isTerminalOperationStatus(operation.status) ||
      !isExpirableEntryReservation(operation) ||
      entryReservationExpiresAt(data, operation) > now
    ) {
      continue;
    }
    const previousStatus = operation.status;
    failEntryOperation(
      operation,
      "Reserva de entrada expirou sem confirmação da exchange.",
      at,
    );
    data.audit.push({
      id: randomUUID(),
      at,
      actor: "sistema",
      action: "extension:open_batch:reservation-expired",
      target: `${operation.email}:${operation.product}`,
      detail: `${operation.operationId} (${previousStatus})`,
    });
  }
}

function activeEntryOperation(
  data: StoreShape,
  input: { email: string; product: string; operationId: string },
) {
  const email = cleanEmail(input.email);
  const product = cleanText(input.product, 80);
  const operationId = cleanText(input.operationId, 220);
  return Object.values(data.operations).find(
    (operation) =>
      operation.operationId !== operationId &&
      operation.email === email &&
      operation.product === product &&
      isEntryOperation(operation) &&
      !isTerminalOperationStatus(operation.status),
  );
}

function userPolicyKey(email: string, product: string) {
  return `${cleanEmail(email)}|${cleanText(product, 80)}`;
}

export function extensionDeviceKey(email: string, product: string, deviceId: string) {
  return `${userPolicyKey(email, product)}|${cleanText(deviceId, 120)}`;
}

function tokenHash(token: string) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function equalTokenHash(left: string, right: string) {
  if (!/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) {
    return false;
  }
  return timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

/**
 * Resolve a identidade operacional sem reutilizar a sessão longa do Tips3x3.
 * A credencial só é válida para a combinação exata usuário + produto + aparelho
 * que a recebeu no primeiro lease autenticado.
 */
export function authenticateExtensionDeviceToken(input: {
  product: string;
  deviceId: string;
  deviceToken?: string | null;
}): { email: string; product: string; deviceId: string } | null {
  const product = cleanText(input.product, 80);
  const deviceId = cleanText(input.deviceId, 120);
  const suppliedToken = cleanText(input.deviceToken, 300);
  if (!product || !deviceId || !suppliedToken) return null;

  const suppliedHash = tokenHash(suppliedToken);
  const data = readStore();
  for (const device of Object.values(data.devices)) {
    if (device.product !== product || device.deviceId !== deviceId) continue;
    const expectedHash = data.deviceCredentials[device.key];
    if (expectedHash && equalTokenHash(expectedHash, suppliedHash)) {
      return {
        email: device.email,
        product: device.product,
        deviceId: device.deviceId,
      };
    }
  }
  return null;
}

function compareVersions(left: string, right: string) {
  const parse = (value: string) =>
    String(value || "")
      .split(/[+-]/, 1)[0]!
      .split(".")
      .map((part) => Number.parseInt(part.replace(/\D.*$/, ""), 10) || 0);
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.length, b.length, 3); index += 1) {
    const delta = (a[index] || 0) - (b[index] || 0);
    if (delta !== 0) return delta > 0 ? 1 : -1;
  }
  return 0;
}

function restrictiveMode(...values: ExtensionControlMode[]) {
  if (values.includes("blocked")) return "blocked" as const;
  if (values.includes("drain")) return "drain" as const;
  return "active" as const;
}

function resolveMode(data: StoreShape, device: ExtensionDevice): ExtensionControlMode {
  if (process.env.SUREBET_EMERGENCY_STOP === "1") return "blocked";
  const policy = data.productPolicies[device.product] || defaultPolicy();
  const versionMode: ExtensionControlMode =
    compareVersions(device.version, policy.minVersion || "1.7.56") < 0
      ? device.pendingCount > 0
        ? "drain"
        : "blocked"
      : "active";
  const globalMode = cleanMode(policy.mode) ?? "blocked";
  // Ausência de regra por usuário não libera nem bloqueia: a aprovação fica no
  // aparelho. Quando existe, ela sempre funciona como limite restritivo.
  const userMode =
    cleanMode(data.userPolicies[userPolicyKey(device.email, device.product)]?.mode) ??
    "active";
  // Um aparelho novo nasce bloqueado até o master reconhecê-lo.
  const localMode = cleanMode(device.modeOverride) ?? "blocked";
  // A compatibilidade da versão também é apenas mais um limite restritivo.
  // Uma versão antiga com lote pendente pode drenar somente se produto,
  // usuário e aparelho já estiverem explicitamente autorizados.
  return restrictiveMode(globalMode, userMode, localMode, versionMode);
}

function policyReason(data: StoreShape, device: ExtensionDevice) {
  if (process.env.SUREBET_EMERGENCY_STOP === "1") return "Parada emergencial do servidor";
  const globalPolicy = data.productPolicies[device.product];
  const userPolicy = data.userPolicies[userPolicyKey(device.email, device.product)];
  if (
    globalPolicy &&
    compareVersions(device.version, globalPolicy.minVersion || "1.7.56") < 0
  ) {
    return `Atualização obrigatória: versão mínima ${globalPolicy.minVersion || "1.7.56"}`;
  }
  if (globalPolicy?.mode !== "active") return globalPolicy?.reason || "Produto bloqueado";
  if (userPolicy?.mode && userPolicy.mode !== "active") {
    return userPolicy.reason || "Usuário bloqueado pelo administrador";
  }
  if (device.modeOverride === "drain") return "Aparelho em drenagem";
  if (device.modeOverride === "blocked") return "Aparelho bloqueado pelo administrador";
  if (!device.modeOverride) return "Aparelho aguardando liberação do administrador";
  return "Autorizado pelo administrador";
}

function ensureDeviceCredential(
  data: StoreShape,
  identity: { email: string; product: string; deviceId: string },
  suppliedToken?: string | null,
) {
  const key = extensionDeviceKey(identity.email, identity.product, identity.deviceId);
  const expected = data.deviceCredentials[key];
  const supplied = cleanText(suppliedToken, 300);
  if (expected) {
    if (!supplied || tokenHash(supplied) !== expected) {
      throw new Error("Credencial deste aparelho é inválida.");
    }
    return { deviceToken: null as string | null };
  }
  const deviceToken = randomUUID() + randomUUID();
  data.deviceCredentials[key] = tokenHash(deviceToken);
  return { deviceToken };
}

function validateLease(
  data: StoreShape,
  input: {
    leaseId: string;
    email: string;
    product: string;
    deviceId: string;
    version: string;
  },
) {
  const leaseId = cleanText(input.leaseId, 100);
  const lease = data.leases[leaseId];
  if (!lease || Date.parse(lease.expiresAt) <= Date.now()) {
    throw new Error("Autorização de funcionamento expirou.");
  }
  if (
    lease.email !== cleanEmail(input.email) ||
    lease.product !== cleanText(input.product, 80) ||
    lease.deviceId !== cleanText(input.deviceId, 120) ||
    lease.version !== cleanText(input.version, 40)
  ) {
    throw new Error("Autorização de funcionamento pertence a outro aparelho.");
  }
  return lease;
}

function upsertDevice(
  data: StoreShape,
  input: {
    email: string;
    product: string;
    deviceId: string;
    version: string;
    pendingCount?: number;
    running?: boolean;
    localEnabled?: boolean;
  },
) {
  const email = cleanEmail(input.email);
  const product = cleanText(input.product, 80);
  const deviceId = cleanText(input.deviceId, 120);
  const key = extensionDeviceKey(email, product, deviceId);
  const at = nowIso();
  const previous = data.devices[key];
  const preauthorized = data.userPreauthorizations[userPolicyKey(email, product)]?.enabled === true;
  if (!previous) {
    const registered = Object.values(data.devices).filter(
      (device) => device.email === email && device.product === product,
    ).length;
    if (registered >= MAX_DEVICES_PER_USER) {
      throw new Error("Limite de aparelhos atingido; remova um aparelho antigo no ADM.");
    }
  }
  const device: ExtensionDevice = {
    key,
    deviceId,
    email,
    product,
    version: cleanText(input.version, 40),
    firstSeenAt: previous?.firstSeenAt || at,
    lastSeenAt: at,
    lastLeaseAt: at,
    pendingCount:
      input.pendingCount === undefined
        ? previous?.pendingCount || 0
        : Math.max(0, Math.floor(Number(input.pendingCount) || 0)),
    running: Boolean(input.running),
    localEnabled: Boolean(input.localEnabled),
    modeOverride: previous ? cleanMode(previous.modeOverride) : preauthorized ? "active" : null,
    resolvedMode: previous?.resolvedMode || "blocked",
    lastOperationAt: previous?.lastOperationAt || null,
  };
  device.resolvedMode = resolveMode(data, device);
  data.devices[key] = device;
  return device;
}

function normalizeLegs(value: unknown): ExtensionLeg[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 3).map((leg) => {
    const item = leg && typeof leg === "object" ? (leg as Partial<ExtensionLeg>) : {};
    return {
      runnerId: cleanText(item.runnerId, 120),
      selection: cleanText(item.selection, 160),
      odds: finiteOrNull(item.odds),
      stake: finiteOrNull(item.stake),
      matchedStake: finiteOrNull(item.matchedStake),
      remainingStake: finiteOrNull(item.remainingStake),
    };
  });
}

function mergeOperationLegs(
  previous: ExtensionLeg[] | undefined,
  incoming: unknown,
) {
  const current = previous || [];
  const next = normalizeLegs(incoming);
  if (!next.length) return current;
  const merged = [...current];
  for (const leg of next) {
    const key = `${leg.runnerId}|${leg.selection}`.toLowerCase();
    const index = merged.findIndex(
      (item) => `${item.runnerId}|${item.selection}`.toLowerCase() === key,
    );
    if (index < 0) {
      merged.push(leg);
      continue;
    }
    const prior = merged[index];
    merged[index] = {
      runnerId: leg.runnerId || prior.runnerId,
      selection: leg.selection || prior.selection,
      odds: leg.odds ?? prior.odds,
      stake: leg.stake ?? prior.stake,
      matchedStake: leg.matchedStake ?? prior.matchedStake,
      remainingStake: leg.remainingStake ?? prior.remainingStake,
    };
  }
  return merged.slice(0, 3);
}

function operationFromInput(
  input: ExtensionOperationInput,
  identity: { email: string; product: string; deviceId: string },
  action: ExtensionAction,
  status: ExtensionOperationStatus,
  previous?: ExtensionOperation,
): ExtensionOperation {
  const at = nowIso();
  return {
    operationId: cleanText(input.operationId, 220),
    permitId: previous?.permitId || null,
    email: cleanEmail(identity.email),
    product: cleanText(identity.product, 80),
    deviceId: cleanText(identity.deviceId, 120),
    action,
    status,
    entryOperation: previous
      ? previous.entryOperation !== false
      : action === "open_batch",
    eventId: cleanText(input.eventId ?? previous?.eventId, 180),
    eventName: cleanText(input.eventName ?? previous?.eventName, 240),
    marketId: cleanText(input.marketId ?? previous?.marketId, 180),
    marketName: cleanText(input.marketName ?? previous?.marketName, 120),
    minute: finiteOrNull(input.minute ?? previous?.minute),
    totalStake: finiteOrNull(input.totalStake ?? previous?.totalStake),
    expectedProfit: finiteOrNull(input.expectedProfit ?? previous?.expectedProfit),
    realizedProfit: finiteOrNull(input.realizedProfit ?? previous?.realizedProfit),
    legs:
      input.legs === undefined
        ? previous?.legs || []
        : mergeOperationLegs(previous?.legs, input.legs),
    message: cleanText(input.message ?? previous?.message, 500),
    createdAt: previous?.createdAt || at,
    updatedAt: at,
    mutationStartedAt:
      previous?.mutationStartedAt ||
      (status === "submitted" ? at : null) ||
      (previous &&
      (previous.status === "submitted" ||
        previous.status === "accepted" ||
        previous.status === "confirmation-unknown" ||
        previous.status === "partial" ||
        previous.status === "completed")
        ? previous.updatedAt || previous.createdAt
        : null),
    completedAt:
      status === "completed" || status === "failed"
        ? previous?.completedAt || at
        : null,
  };
}

export async function renewExtensionLease(input: {
  email: string;
  product: string;
  deviceId: string;
  version: string;
  pendingCount?: number;
  running?: boolean;
  localEnabled?: boolean;
  deviceToken?: string | null;
}) {
  return withWriteLock((data) => {
    const credential = ensureDeviceCredential(data, input, input.deviceToken);
    const device = upsertDevice(data, input);
    data.revision += 1;
    const mode = resolveMode(data, device);
    device.resolvedMode = mode;
    const policy = data.productPolicies[device.product] || defaultPolicy();
    const issuedAt = nowIso();
    const expiresAt = new Date(Date.now() + EXTENSION_LEASE_TTL_MS).toISOString();
    const leaseId = randomUUID();
    data.leases[leaseId] = {
      leaseId,
      email: device.email,
      product: device.product,
      deviceId: device.deviceId,
      version: device.version,
      issuedAt,
      expiresAt,
      policyRevision: Math.max(data.revision, policy.revision),
    };
    return {
      leaseId,
      mode,
      reason: policyReason(data, device),
      allowNewEntries: mode === "active",
      allowProtection: mode === "active" || mode === "drain",
      issuedAt,
      expiresAt,
      policyRevision: Math.max(data.revision, policy.revision),
      pendingCount: device.pendingCount,
      minVersion: policy.minVersion || "1.7.56",
      upgradeRequired: compareVersions(device.version, policy.minVersion || "1.7.56") < 0,
      deviceToken: credential.deviceToken,
    };
  });
}

export async function authorizeExtensionAction(input: {
  email: string;
  product: string;
  deviceId: string;
  version: string;
  action: ExtensionAction;
  operation: ExtensionOperationInput;
  leaseId: string;
  deviceToken: string;
}) {
  return withWriteLock((data) => {
    ensureDeviceCredential(data, input, input.deviceToken);
    validateLease(data, input);
    const device = upsertDevice(data, {
      email: input.email,
      product: input.product,
      deviceId: input.deviceId,
      version: input.version,
      running: true,
      localEnabled: true,
    });
    const mode = resolveMode(data, device);
    const allowed =
      input.action === "open_batch"
        ? mode === "active"
        : mode === "active" || mode === "drain";
    const operationId = cleanText(input.operation.operationId, 220);
    const previous = data.operations[operationId];
    if (!operationId) {
      return { allowed: false, mode, reason: "operationId ausente", permit: null };
    }
    if (
      previous &&
      (previous.email !== cleanEmail(input.email) ||
        previous.product !== cleanText(input.product, 80) ||
        previous.deviceId !== cleanText(input.deviceId, 120))
    ) {
      return {
        allowed: false,
        mode,
        reason: "operationId pertence a outro aparelho",
        permit: null,
      };
    }
    if (!allowed) {
      if (!previous) {
        // Uma tentativa negada não é uma entrada financeira e não pode ocupar
        // indefinidamente o extrato permanente. Registre-a apenas no log de
        // auditoria com retenção limitada.
        data.audit.push({
          id: randomUUID(),
          at: nowIso(),
          actor: cleanEmail(input.email),
          action: `extension:${input.action}:denied`,
          target: `${cleanText(input.product, 80)}:${cleanText(input.deviceId, 120)}`,
          detail: cleanText(policyReason(data, device), 500),
        });
      } else {
        previous.updatedAt = nowIso();
        previous.message = cleanText(policyReason(data, device), 500);
      }
      return {
        allowed: false,
        mode,
        reason: policyReason(data, device),
        permit: null,
      };
    }
    if (input.action === "open_batch") {
      // A fila de escrita torna a reserva atômica inclusive entre aparelhos
      // diferentes da mesma conta. Reservas pré-confirmação vencidas são
      // encerradas antes da decisão; accepted/partial nunca vencem por tempo.
      expireStaleEntryReservations(data);
      const activeEntry = activeEntryOperation(data, {
        email: input.email,
        product: input.product,
        operationId,
      });
      if (activeEntry) {
        return {
          allowed: false,
          mode,
          reason: "Já existe outra operação de entrada ativa neste produto.",
          permit: null,
          activeOperationId: activeEntry.operationId,
          activeDeviceId: activeEntry.deviceId,
          activeStatus: activeEntry.status,
        };
      }
    }
    if (
      input.action === "open_batch" &&
      previous &&
      previous.status !== "authorized" &&
      previous.status !== "denied"
    ) {
      return {
        allowed: false,
        mode,
        reason: "Esta operação já foi enviada e não pode ser aberta novamente.",
        permit: null,
      };
    }
    if (
      input.action === "protect_pending" &&
      previous &&
      previous.status === "completed"
    ) {
      return {
        allowed: false,
        mode,
        reason: "Operação já está encerrada.",
        permit: null,
      };
    }
    if (previous?.permitId) {
      const currentPermit = data.permits[previous.permitId];
      if (
        currentPermit &&
        currentPermit.action === input.action &&
        !currentPermit.usedAt &&
        Date.parse(currentPermit.expiresAt) > Date.now()
      ) {
        return {
          allowed: true,
          mode,
          reason: "Autorização vigente reutilizada",
          permit: currentPermit,
        };
      }
    }
    const permitId = randomUUID();
    const issuedAt = nowIso();
    const expiresAt = new Date(Date.now() + EXTENSION_PERMIT_TTL_MS).toISOString();
    data.permits[permitId] = {
      permitId,
      operationId,
      email: device.email,
      product: device.product,
      deviceId: device.deviceId,
      action: input.action,
      issuedAt,
      expiresAt,
      usedAt: null,
    };
    // Uma autorização de proteção é uma nova tentativa sobre o mesmo lote, não
    // uma nova operação. Preserve accepted/partial/submitted para que uma falha
    // no commit remoto não apague o fato de que as ordens originais já foram
    // enviadas e ainda podem casar naturalmente.
    const authorizationStatus =
      input.action === "protect_pending" && previous && previous.status !== "denied"
        ? previous.status
        : "authorized";
    const operation = operationFromInput(
      input.operation,
      input,
      input.action,
      authorizationStatus,
      previous,
    );
    operation.permitId = permitId;
    data.operations[operationId] = operation;
    device.lastOperationAt = issuedAt;
    return {
      allowed: true,
      mode,
      reason: "Autorização emitida",
      permit: { permitId, operationId, action: input.action, issuedAt, expiresAt },
    };
  });
}

export async function recordExtensionOperationEvent(input: {
  email: string;
  product: string;
  deviceId: string;
  permitId?: string | null;
  action: ExtensionAction;
  status: ExtensionOperationStatus;
  operation: ExtensionOperationInput;
  deviceToken: string;
}) {
  return withWriteLock((data) => {
    ensureDeviceCredential(data, input, input.deviceToken);
    const operationId = cleanText(input.operation.operationId, 220);
    const previous = data.operations[operationId];
    if (!operationId) return { ok: false, error: "operationId ausente" };
    if (!previous) return { ok: false, error: "Operação não foi autorizada" };
    if (
      previous &&
      (previous.email !== cleanEmail(input.email) ||
        previous.product !== cleanText(input.product, 80) ||
        previous.deviceId !== cleanText(input.deviceId, 120))
    ) {
      return { ok: false, error: "Operação pertence a outro aparelho" };
    }
    const permitId = cleanText(input.permitId, 100);
    const permit = permitId ? data.permits[permitId] : null;

    // Retentativas do mesmo evento terminal são idempotentes mesmo depois da
    // limpeza do registro efêmero da permissão. A credencial e a propriedade da
    // operação já foram verificadas acima; exigimos ainda a mesma ação e o mesmo
    // permitId que encerrou o lote, impedindo que outro lote seja reutilizado.
    if (previous.status === "completed" && input.status === "completed") {
      if (
        input.action !== previous.action ||
        !permitId ||
        permitId !== previous.permitId
      ) {
        return { ok: false, error: "Conclusão não corresponde à operação encerrada" };
      }
      return { ok: true, operation: previous, idempotent: true };
    }
    if (!permit || previous.permitId !== permitId) {
      return { ok: false, error: "Autorização ausente ou desconhecida" };
    }
    if (
      (permit.operationId !== operationId ||
        permit.email !== cleanEmail(input.email) ||
        permit.product !== cleanText(input.product, 80) ||
        permit.deviceId !== cleanText(input.deviceId, 120) ||
        permit.action !== input.action)
    ) {
      return { ok: false, error: "Autorização não corresponde à operação" };
    }
    if (input.status === "submitted") {
      // Revalida a política no instante imediatamente anterior ao POST/PUT.
      // Um permit emitido enquanto active não atravessa uma mudança posterior
      // para drain/blocked antes de a mutação começar.
      const key = extensionDeviceKey(input.email, input.product, input.deviceId);
      const device = data.devices[key];
      if (!device) return { ok: false, error: "Aparelho não registrado" };
      const mode = resolveMode(data, device);
      device.resolvedMode = mode;
      const allowedNow =
        input.action === "open_batch"
          ? mode === "active"
          : mode === "active" || mode === "drain";
      if (!allowedNow) {
        const reason = policyReason(data, device);
        // A abertura foi recusada antes de tocar a exchange. Fechá-la como
        // falha libera imediatamente a vaga global sem afetar uma proteção Back
        // já iniciada, que continua não terminal quando for recusada.
        if (input.action === "open_batch" && isEntryOperation(previous)) {
          failEntryOperation(previous, reason);
        }
        return { ok: false, error: reason, mode, operation: previous };
      }
    }
    const startsMutation = input.status === "submitted";
    if (startsMutation && permit.usedAt) {
      return { ok: false, error: "Autorização já utilizada para iniciar uma mutação" };
    }
    if (startsMutation) {
      // O TTL limita estritamente o início da mutação. Depois do submitted
      // confirmado, a operação pode durar além do TTL e continuar auditável.
      if (Date.parse(permit.expiresAt) <= Date.now()) {
        const error = "Autorização expirou antes da mutação";
        if (input.action === "open_batch" && isEntryOperation(previous)) {
          failEntryOperation(previous, error);
        }
        return { ok: false, error, operation: previous };
      }
      permit.usedAt = nowIso();
    }
    const reconcilesStartedOperation =
      input.action === "protect_pending" &&
      input.status === "completed" &&
      Boolean(previous.mutationStartedAt);
    if (
      input.status !== "authorized" &&
      input.status !== "denied" &&
      input.status !== "failed" &&
      !permit.usedAt &&
      !startsMutation &&
      !reconcilesStartedOperation
    ) {
      return { ok: false, error: "Autorização ainda não foi utilizada" };
    }
    if (!validOperationTransition(previous.status, input.status, input.action)) {
      return {
        ok: false,
        error: `Transição inválida: ${previous.status} → ${input.status}`,
      };
    }
    const operation = operationFromInput(
      input.operation,
      input,
      input.action,
      input.status,
      previous,
    );
    operation.permitId = permitId || previous?.permitId || null;
    data.operations[operationId] = operation;
    const key = extensionDeviceKey(input.email, input.product, input.deviceId);
    if (data.devices[key]) data.devices[key]!.lastOperationAt = operation.updatedAt;
    return { ok: true, operation };
  });
}

function validOperationTransition(
  previous: ExtensionOperationStatus,
  next: ExtensionOperationStatus,
  action: ExtensionAction,
) {
  if (previous === next) return true;
  if (
    action === "protect_pending" &&
    next === "submitted" &&
    previous !== "completed"
  ) {
    return true;
  }
  if (
    action === "protect_pending" &&
    next === "completed" &&
    previous !== "denied"
  ) {
    return true;
  }
  const allowed: Record<ExtensionOperationStatus, ExtensionOperationStatus[]> = {
    authorized: ["submitted", "failed"],
    denied: [],
    submitted: ["accepted", "confirmation-unknown", "partial", "completed", "failed"],
    accepted: ["confirmation-unknown", "partial", "completed", "failed"],
    "confirmation-unknown": ["accepted", "partial", "completed", "failed"],
    partial: ["confirmation-unknown", "accepted", "completed", "failed"],
    completed: [],
    failed: [],
  };
  return allowed[previous].includes(next);
}

export async function setExtensionPolicy(input: {
  scope: "product" | "user" | "device";
  product: string;
  email?: string;
  deviceId?: string;
  mode: ExtensionControlMode | "inherit";
  reason?: string;
  actor: string;
  minVersion?: string;
}) {
  return withWriteLock((data) => {
    const product = cleanText(input.product, 80);
    const email = cleanEmail(input.email);
    const deviceId = cleanText(input.deviceId, 120);
    const at = nowIso();
    const requestedMinVersion = cleanText(input.minVersion, 40);
    if (input.minVersion != null && !/^\d+(?:\.\d+){1,3}$/.test(requestedMinVersion)) {
      throw new Error("Versão mínima inválida");
    }
    data.revision += 1;
    const revision = data.revision;
    const policy = (mode: ExtensionControlMode): ExtensionPolicy => ({
      mode,
      minVersion:
        requestedMinVersion ||
        data.productPolicies[product]?.minVersion ||
        "1.7.56",
      reason: cleanText(input.reason, 300) || "Alterado pelo administrador",
      updatedAt: at,
      updatedBy: cleanEmail(input.actor) || "master",
      revision,
    });
    let target = product;
    if (input.scope === "product") {
      if (input.mode === "inherit") throw new Error("Produto não aceita modo herdado");
      data.productPolicies[product] = policy(input.mode);
    } else if (input.scope === "user") {
      if (!email) throw new Error("E-mail ausente");
      target = userPolicyKey(email, product);
      if (input.mode === "inherit") delete data.userPolicies[target];
      else data.userPolicies[target] = policy(input.mode);
    } else {
      if (!email || !deviceId) throw new Error("Aparelho ausente");
      target = extensionDeviceKey(email, product, deviceId);
      const device = data.devices[target];
      if (!device) throw new Error("Aparelho não encontrado");
      device.modeOverride = input.mode === "inherit" ? null : input.mode;
      device.resolvedMode = resolveMode(data, device);
    }
    for (const device of Object.values(data.devices)) {
      if (device.product === product) device.resolvedMode = resolveMode(data, device);
    }
    data.audit.push({
      id: randomUUID(),
      at,
      actor: cleanEmail(input.actor) || "master",
      action: `policy.${input.scope}`,
      target,
      detail: `${input.mode}: ${cleanText(input.reason, 300)} · min ${data.productPolicies[product]?.minVersion || "1.7.56"}`,
    });
    return extensionControlSnapshot(data, product);
  });
}

export async function setExtensionUserPreauthorization(input: {
  product: string;
  email: string;
  enabled: boolean;
  actor: string;
}) {
  return withWriteLock((data) => {
    const product = cleanText(input.product, 80);
    const email = cleanEmail(input.email);
    if (!product || !email || !email.includes("@")) throw new Error("E-mail inválido");
    const key = userPolicyKey(email, product);
    const at = nowIso();
    data.revision += 1;
    if (input.enabled) {
      data.userPreauthorizations[key] = {
        enabled: true,
        updatedAt: at,
        updatedBy: cleanEmail(input.actor) || "master",
      };
      for (const device of Object.values(data.devices)) {
        if (device.email === email && device.product === product && !device.modeOverride) {
          device.modeOverride = "active";
          device.resolvedMode = resolveMode(data, device);
        }
      }
    } else {
      delete data.userPreauthorizations[key];
    }
    data.audit.push({
      id: randomUUID(),
      at,
      actor: cleanEmail(input.actor) || "master",
      action: "user.preauthorization",
      target: key,
      detail: input.enabled
        ? "Novos aparelhos deste usuário serão liberados automaticamente"
        : "Pré-autorização removida; aparelhos já liberados foram preservados",
    });
    return extensionControlSnapshot(data, product);
  });
}

export async function removeExtensionDevice(input: {
  email: string;
  product: string;
  deviceId: string;
  actor: string;
}) {
  return withWriteLock((data) => {
    const email = cleanEmail(input.email);
    const product = cleanText(input.product, 80);
    const deviceId = cleanText(input.deviceId, 120);
    const key = extensionDeviceKey(email, product, deviceId);
    const device = data.devices[key];
    if (!device) throw new Error("Aparelho não encontrado");
    delete data.devices[key];
    delete data.deviceCredentials[key];
    for (const [leaseId, lease] of Object.entries(data.leases)) {
      if (lease.email === email && lease.product === product && lease.deviceId === deviceId) {
        delete data.leases[leaseId];
      }
    }
    for (const [permitId, permit] of Object.entries(data.permits)) {
      if (permit.email === email && permit.product === product && permit.deviceId === deviceId) {
        delete data.permits[permitId];
      }
    }
    data.revision += 1;
    data.audit.push({
      id: randomUUID(),
      at: nowIso(),
      actor: cleanEmail(input.actor) || "master",
      action: "device.remove",
      target: key,
      detail: "Credencial e leases do aparelho removidos",
    });
    return extensionControlSnapshot(data, product);
  });
}

export type ExtensionControlSnapshotOptions = {
  operationPage?: number;
  operationPageSize?: number;
  /** Histórico financeiro: inclui somente operação com stake comprovadamente casada. */
  matchedOnly?: boolean;
};

export function extensionOperationHasMatchedStake(
  operation: Pick<ExtensionOperation, "legs">,
): boolean {
  return extensionOperationMatchedStake(operation) > 0;
}

export function extensionOperationMatchedStake(
  operation: Pick<ExtensionOperation, "legs">,
): number {
  return operation.legs.reduce((sum, leg) => {
    const matchedStake = Number(leg.matchedStake);
    return sum + (Number.isFinite(matchedStake) && matchedStake > 0 ? matchedStake : 0);
  }, 0);
}

function extensionControlSnapshot(
  data: StoreShape,
  product = SUREBET_LIVE_PRODUCT,
  options: ExtensionControlSnapshotOptions = {},
) {
  const devices = Object.values(data.devices)
    .filter((item) => item.product === product)
    .map((item) => ({ ...item, resolvedMode: resolveMode(data, item) }))
    .sort((a, b) => Date.parse(b.lastSeenAt) - Date.parse(a.lastSeenAt));
  const allOperations = Object.values(data.operations)
    .filter(
      (item) =>
        item.product === product &&
        (!options.matchedOnly || extensionOperationHasMatchedStake(item)),
    )
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  const operationPageSize = Math.min(
    1_000,
    Math.max(1, Math.floor(Number(options.operationPageSize) || 500)),
  );
  const operationPage = Math.max(
    1,
    Math.floor(Number(options.operationPage) || 1),
  );
  const operationOffset = (operationPage - 1) * operationPageSize;
  const operations = allOperations.slice(
    operationOffset,
    operationOffset + operationPageSize,
  );
  const operationTotalPages = Math.max(
    1,
    Math.ceil(allOperations.length / operationPageSize),
  );
  const userPolicies = Object.entries(data.userPolicies)
    .filter(([key]) => key.endsWith(`|${product}`))
    .map(([key, policy]) => ({
      email: key.slice(0, -1 * (`|${product}`.length)),
      policy,
    }))
    .sort((left, right) => left.email.localeCompare(right.email));
  const preauthorizedUsers = Object.entries(data.userPreauthorizations)
    .filter(([key, entry]) => entry.enabled && key.endsWith(`|${product}`))
    .map(([key]) => key.slice(0, -1 * (`|${product}`.length)))
    .sort((left, right) => left.localeCompare(right));
  return {
    generatedAt: nowIso(),
    revision: data.revision,
    product,
    policy: data.productPolicies[product] || defaultPolicy(),
    userPolicies,
    preauthorizedUsers,
    devices,
    operations,
    operationPagination: {
      page: operationPage,
      pageSize: operationPageSize,
      total: allOperations.length,
      totalPages: operationTotalPages,
      hasPrevious: operationPage > 1,
      hasNext: operationPage < operationTotalPages,
    },
    audit: data.audit.slice(-200).reverse(),
    totals: {
      devices: devices.length,
      online: devices.filter((item) => Date.now() - Date.parse(item.lastSeenAt) < 45_000).length,
      active: devices.filter((item) => item.resolvedMode === "active").length,
      draining: devices.filter((item) => item.resolvedMode === "drain").length,
      blocked: devices.filter((item) => item.resolvedMode === "blocked").length,
      pending: devices.reduce((sum, item) => sum + item.pendingCount, 0),
      operations: allOperations.length,
      staked: allOperations
        .filter((item) => item.status === "completed")
        .reduce(
          (sum, item) =>
            sum +
            (options.matchedOnly
              ? extensionOperationMatchedStake(item)
              : Number(item.totalStake || 0)),
          0,
        ),
      profit: allOperations
        .filter((item) => item.status === "completed")
        .reduce((sum, item) => sum + Number(item.realizedProfit ?? item.expectedProfit ?? 0), 0),
    },
  };
}

export function getExtensionControlSnapshot(
  product = SUREBET_LIVE_PRODUCT,
  options: ExtensionControlSnapshotOptions = {},
) {
  return extensionControlSnapshot(readStore(), product, options);
}
