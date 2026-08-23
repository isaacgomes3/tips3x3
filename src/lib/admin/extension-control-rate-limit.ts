export type ExtensionControlRateLimitKind =
  | "bootstrap"
  | "lease"
  | "scan"
  | "authorize-open"
  | "authorize-protect"
  | "audit";

type Bucket = {
  count: number;
  resetAt: number;
  lastSeenAt: number;
};

type BucketStore = Map<string, Bucket>;

const MAX_BUCKETS = 5_000;
const RULES: Record<
  ExtensionControlRateLimitKind,
  { deviceLimit: number; aggregateLimit: number; windowMs: number }
> = {
  bootstrap: { deviceLimit: 20, aggregateLimit: 20, windowMs: 60 * 60_000 },
  lease: { deviceLimit: 60, aggregateLimit: 240, windowMs: 60_000 },
  // O Lucro Certo consulta o scanner aproximadamente a cada 750 ms. Essa
  // leitura tem balde próprio para não consumir a reserva de renovação da
  // licença nem bloquear a autorização final de uma entrada.
  scan: { deviceLimit: 120, aggregateLimit: 480, windowMs: 60_000 },
  "authorize-open": { deviceLimit: 60, aggregateLimit: 240, windowMs: 60_000 },
  // A proteção de uma exposição já iniciada tem prioridade operacional. O
  // limite continua impedindo um loop descontrolado, mas não atrasa o PUT
  // protetivo normal, que pode reconciliar várias vezes por segundo.
  "authorize-protect": { deviceLimit: 600, aggregateLimit: 2_400, windowMs: 60_000 },
  audit: { deviceLimit: 1_200, aggregateLimit: 4_800, windowMs: 60_000 },
};

const globalRateLimit = globalThis as typeof globalThis & {
  __tips3x3ExtensionControlRateLimit?: BucketStore;
};

function buckets(): BucketStore {
  if (!globalRateLimit.__tips3x3ExtensionControlRateLimit) {
    globalRateLimit.__tips3x3ExtensionControlRateLimit = new Map();
  }
  return globalRateLimit.__tips3x3ExtensionControlRateLimit;
}

function clean(value: unknown, max: number) {
  return String(value ?? "").trim().toLowerCase().slice(0, max);
}

function prune(store: BucketStore, now: number) {
  for (const [key, bucket] of store) {
    if (bucket.resetAt <= now) store.delete(key);
  }
  if (store.size <= MAX_BUCKETS) return;
  const oldest = [...store.entries()]
    .sort((left, right) => left[1].lastSeenAt - right[1].lastSeenAt)
    .slice(0, store.size - MAX_BUCKETS);
  for (const [key] of oldest) store.delete(key);
}

export function consumeExtensionControlRateLimit(input: {
  kind: ExtensionControlRateLimitKind;
  email: string;
  product: string;
  deviceId: string;
  now?: number;
}) {
  const now = Number.isFinite(input.now) ? Number(input.now) : Date.now();
  const rule = RULES[input.kind];
  const email = clean(input.email, 180);
  const product = clean(input.product, 80);
  const deviceId = clean(input.deviceId, 120);
  const store = buckets();
  const consume = (key: string, limit: number) => {
    const previous = store.get(key);
    const bucket =
      previous && previous.resetAt > now
        ? previous
        : { count: 0, resetAt: now + rule.windowMs, lastSeenAt: now };
    bucket.count += 1;
    bucket.lastSeenAt = now;
    store.set(key, bucket);
    return {
      allowed: bucket.count <= limit,
      remaining: Math.max(0, limit - bucket.count),
      retryAfterMs: Math.max(1, bucket.resetAt - now),
    };
  };
  const device = consume(
    ["device", input.kind, email, product, deviceId].join("|"),
    rule.deviceLimit,
  );
  const aggregate = consume(
    ["account", input.kind, email, product].join("|"),
    rule.aggregateLimit,
  );
  if (store.size > MAX_BUCKETS || store.size % 250 === 0) prune(store, now);

  const allowed = device.allowed && aggregate.allowed;
  return {
    allowed,
    limit: rule.deviceLimit,
    remaining: Math.min(device.remaining, aggregate.remaining),
    retryAfterMs: allowed
      ? 0
      : Math.max(
          device.allowed ? 0 : device.retryAfterMs,
          aggregate.allowed ? 0 : aggregate.retryAfterMs,
        ),
  };
}

/** Reinicia apenas o limitador efêmero. Usado por testes; não altera políticas. */
export function resetExtensionControlRateLimitForTests() {
  buckets().clear();
}

