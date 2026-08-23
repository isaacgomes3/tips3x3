"use client";

import { useState } from "react";
import AdminExtensionControl from "@/app/admin/AdminExtensionControl";
import AdminSurebetOperations from "@/app/admin/AdminSurebetOperations";
import {
  TIPS3X3_LAYBACK_BETBRA_PRODUCT,
  TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT,
} from "@/lib/admin/extension-control-products";

type View =
  | "control-betbra"
  | "operations-betbra"
  | "control-betespecial"
  | "operations-betespecial";

const VIEWS: Array<{ id: View; label: string }> = [
  { id: "control-betbra", label: "Controle BetBra" },
  { id: "operations-betbra", label: "Operações BetBra" },
  { id: "control-betespecial", label: "Controle BetEspecial" },
  { id: "operations-betespecial", label: "Operações BetEspecial" },
];

export default function AdminLayBackProducts() {
  const [view, setView] = useState<View>("control-betbra");

  return (
    <div className="admin-grid admin-operations">
      <section className="config-card">
        <h3>Tips3x3 Lay→Back</h3>
        <div className="admin-row-actions" style={{ flexWrap: "wrap" }}>
          {VIEWS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="admin-inline-btn"
              aria-pressed={view === item.id}
              disabled={view === item.id}
              onClick={() => setView(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
      </section>

      {view === "control-betbra" ? (
        <AdminExtensionControl
          product={TIPS3X3_LAYBACK_BETBRA_PRODUCT}
          title="Tips3x3 Lay→Back BetBra"
          operationLabel="posições"
        />
      ) : null}
      {view === "operations-betbra" ? (
        <AdminSurebetOperations
          product={TIPS3X3_LAYBACK_BETBRA_PRODUCT}
          title="Tips3x3 Lay→Back BetBra"
          marketFallback="Lay→Back ao vivo"
        />
      ) : null}
      {view === "control-betespecial" ? (
        <AdminExtensionControl
          product={TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT}
          title="Tips3x3 Lay→Back BetEspecial"
          operationLabel="posições"
        />
      ) : null}
      {view === "operations-betespecial" ? (
        <AdminSurebetOperations
          product={TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT}
          title="Tips3x3 Lay→Back BetEspecial"
          marketFallback="Lay→Back ao vivo"
        />
      ) : null}
    </div>
  );
}
