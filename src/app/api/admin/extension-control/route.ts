import { NextResponse } from "next/server";
import { requireMaster } from "@/lib/auth/require-master";
import {
  getExtensionControlSnapshot,
  removeExtensionDevice,
  setExtensionPolicy,
  setExtensionUserPreauthorization,
  type ExtensionControlMode,
  isExtensionControlProduct,
  SUREBET_LIVE_PRODUCT,
} from "@/lib/admin/extension-control-store";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const gate = await requireMaster();
  if (!gate.ok) return gate.res;
  const url = new URL(request.url);
  const operationPage = Number(url.searchParams.get("operationPage"));
  const operationPageSize = Number(url.searchParams.get("operationPageSize"));
  const matchedOnly = ["1", "true"].includes(
    (url.searchParams.get("matchedOnly") || "").toLowerCase(),
  );
  const requestedProduct = url.searchParams.get("product") || SUREBET_LIVE_PRODUCT;
  if (!isExtensionControlProduct(requestedProduct)) {
    return NextResponse.json({ error: "Produto inválido." }, { status: 400 });
  }
  return NextResponse.json(getExtensionControlSnapshot(requestedProduct, {
    operationPage,
    operationPageSize,
    matchedOnly,
  }), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function DELETE(request: Request) {
  const gate = await requireMaster();
  if (!gate.ok) return gate.res;
  try {
    const body = (await request.json()) as {
      product?: string;
      email?: string;
      deviceId?: string;
    };
    if (!body.email || !body.deviceId) {
      return NextResponse.json({ error: "Aparelho inválido." }, { status: 400 });
    }
    const product = body.product || SUREBET_LIVE_PRODUCT;
    if (!isExtensionControlProduct(product)) {
      return NextResponse.json({ error: "Produto inválido." }, { status: 400 });
    }
    const snapshot = await removeExtensionDevice({
      product,
      email: body.email,
      deviceId: body.deviceId,
      actor: gate.session.email,
    });
    return NextResponse.json(snapshot, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Não foi possível remover o aparelho." },
      { status: 400 },
    );
  }
}

export async function PATCH(request: Request) {
  const gate = await requireMaster();
  if (!gate.ok) return gate.res;
  try {
    const body = (await request.json()) as {
      scope?: "product" | "user" | "device" | "user-preauthorization";
      product?: string;
      email?: string;
      deviceId?: string;
      mode?: ExtensionControlMode | "inherit";
      reason?: string;
      minVersion?: string;
      enabled?: boolean;
    };
    const product = body.product || SUREBET_LIVE_PRODUCT;
    if (!isExtensionControlProduct(product)) {
      return NextResponse.json({ error: "Produto inválido." }, { status: 400 });
    }
    if (body.scope === "user-preauthorization") {
      if (!body.email || typeof body.enabled !== "boolean") {
        return NextResponse.json({ error: "Pré-autorização inválida." }, { status: 400 });
      }
      const snapshot = await setExtensionUserPreauthorization({
        product,
        email: body.email,
        enabled: body.enabled,
        actor: gate.session.email,
      });
      return NextResponse.json(snapshot, { headers: { "Cache-Control": "no-store" } });
    }
    if (
      (body.scope !== "product" && body.scope !== "user" && body.scope !== "device") ||
      (body.mode !== "active" &&
        body.mode !== "drain" &&
        body.mode !== "blocked" &&
        body.mode !== "inherit")
    ) {
      return NextResponse.json({ error: "Política inválida." }, { status: 400 });
    }
    const snapshot = await setExtensionPolicy({
      scope: body.scope,
      product,
      email: body.email,
      deviceId: body.deviceId,
      mode: body.mode,
      reason: body.reason,
      actor: gate.session.email,
      minVersion: body.minVersion,
    });
    return NextResponse.json(snapshot, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Não foi possível alterar a política." },
      { status: 400 },
    );
  }
}

