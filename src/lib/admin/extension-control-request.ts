import { NextResponse } from "next/server";
import {
  consumeExtensionControlRateLimit,
  type ExtensionControlRateLimitKind,
} from "@/lib/admin/extension-control-rate-limit";

const MAX_BODY_BYTES = 32 * 1024;

export class ExtensionControlRequestError extends Error {
  constructor(
    message: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "ExtensionControlRequestError";
  }
}

export async function readExtensionControlJson<T>(request: Request): Promise<T> {
  const declaredLength = Number(request.headers.get("content-length") || 0);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new ExtensionControlRequestError("Pedido excede 32 KiB.", 413);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES) {
    throw new ExtensionControlRequestError("Pedido excede 32 KiB.", 413);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ExtensionControlRequestError("JSON inválido.", 400);
  }
}

export function extensionControlErrorResponse(error: unknown, fallback: string) {
  const status =
    error instanceof ExtensionControlRequestError ? error.status : 400;
  return NextResponse.json(
    { ok: false, error: error instanceof Error ? error.message : fallback },
    { status },
  );
}

export function enforceExtensionControlRateLimit(input: {
  kind: ExtensionControlRateLimitKind;
  email: string;
  product: string;
  deviceId: string;
}) {
  const decision = consumeExtensionControlRateLimit(input);
  if (decision.allowed) return null;
  const retryAfter = Math.max(1, Math.ceil(decision.retryAfterMs / 1_000));
  return NextResponse.json(
    {
      ok: false,
      error: "Muitas solicitações deste aparelho. Aguarde e tente novamente.",
      retryAfter,
    },
    {
      status: 429,
      headers: {
        "Cache-Control": "no-store",
        "Retry-After": String(retryAfter),
      },
    },
  );
}

