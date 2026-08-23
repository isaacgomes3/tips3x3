"use client";

import { useCallback, useEffect, useState } from "react";
import type { ExtensionOperation } from "@/lib/admin/extension-control-store";

const brl = (value: number) =>
  value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

type SurebetOperationsSnapshot = {
  operations: ExtensionOperation[];
  operationPagination: {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    hasPrevious: boolean;
    hasNext: boolean;
  };
  totals: {
    operations: number;
    staked: number;
    profit: number;
  };
  error?: string;
};

const STATUS_LABEL: Record<string, string> = {
  authorized: "Autorizada",
  denied: "Negada",
  submitted: "Enviada",
  accepted: "Aceita pela exchange",
  "confirmation-unknown": "Confirmação pendente",
  partial: "Parcial",
  completed: "Concluída",
  failed: "Falhou",
};

export default function AdminSurebetOperations({
  product = "surebet-betespecial-mixed",
  title = "Surebet BetEspecial Mista",
  marketFallback = "Match Odds",
}: {
  product?: string;
  title?: string;
  marketFallback?: string;
}) {
  const [data, setData] = useState<SurebetOperationsSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({
        product,
        operationPage: String(page),
        operationPageSize: "100",
        matchedOnly: "true",
      });
      const response = await fetch(`/api/admin/extension-control?${query}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as SurebetOperationsSnapshot;
      if (!response.ok) {
        throw new Error(json.error || "Falha ao carregar as operações Surebet.");
      }
      setData(json);
      setError(null);
    } catch (loadError) {
      setError(
        loadError instanceof Error
          ? loadError.message
          : `Falha de rede ao carregar as operações ${title}.`,
      );
    } finally {
      setLoading(false);
    }
  }, [page, product, title]);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), 5_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [load]);

  return (
    <div className="admin-grid admin-operations">
      <section className="config-card">
        <h3>Operações {title}</h3>
        <p className="config-lead">
          Somente entradas com valor efetivamente correspondido no mercado.
        </p>
        {error ? <p className="users-admin-msg is-down">{error}</p> : null}
        {data ? (
          <div className="admin-kpis">
            <Kpi label="Operações" value={String(data.totals.operations)} />
            <Kpi label="Movimentado" value={brl(data.totals.staked)} />
            <Kpi
              label="Lucro líquido"
              value={brl(data.totals.profit)}
              tone={data.totals.profit >= 0 ? "ok" : "down"}
            />
          </div>
        ) : null}
      </section>

      <section className="config-card">
        <h3>Histórico {title}</h3>
        {loading && !data ? <p className="config-hint">Carregando…</p> : null}
        {data && data.operations.length === 0 ? (
          <p className="config-hint">Nenhuma operação {title} registrada.</p>
        ) : null}

        <ul className="admin-list">
          {data?.operations.map((operation) => {
            const profit = operation.realizedProfit ?? operation.expectedProfit;
            const matchedStake = operation.legs.reduce(
              (sum, leg) => sum + Math.max(0, Number(leg.matchedStake) || 0),
              0,
            );
            return (
              <li key={operation.operationId}>
                <div>
                  <strong>{operation.eventName || operation.eventId}</strong>
                  <span>
                    {operation.email} · {operation.marketName || marketFallback} ·
                    minuto {operation.minute ?? "?"}
                  </span>
                  <span>
                    {STATUS_LABEL[operation.status] || operation.status} ·{" "}
                    {operation.legs.length} perna(s) ·{" "}
                    {new Date(operation.updatedAt).toLocaleString("pt-BR")}
                  </span>
                  {operation.legs.map((leg, index) => (
                    <span
                      key={`${operation.operationId}:${leg.runnerId || index}`}
                    >
                      {leg.selection || `Seleção ${index + 1}`}
                      {leg.odds != null ? ` @ ${leg.odds.toFixed(2)}` : ""}
                      {leg.stake != null ? ` · entrada ${brl(leg.stake)}` : ""}
                      {leg.matchedStake != null
                        ? ` · casado ${brl(leg.matchedStake)}`
                        : ""}
                      {leg.remainingStake != null
                        ? ` · restante ${brl(leg.remainingStake)}`
                        : ""}
                    </span>
                  ))}
                </div>
                <div className="admin-row-actions">
                  <span className="admin-badge">
                    {brl(matchedStake)}
                  </span>
                  {operation.status === "completed" && profit != null ? (
                    <span
                      className={`admin-badge ${profit >= 0 ? "is-up" : "is-down"}`}
                    >
                      {brl(profit)}
                    </span>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>

        {data?.operationPagination ? (
          <div
            className="admin-row-actions"
            style={{ marginTop: 14, flexWrap: "wrap" }}
          >
            <button
              type="button"
              className="admin-inline-btn"
              disabled={!data.operationPagination.hasPrevious}
              onClick={() => setPage((current) => Math.max(1, current - 1))}
            >
              Página anterior
            </button>
            <span className="config-hint">
              Página {data.operationPagination.page} de{" "}
              {data.operationPagination.totalPages} ·{" "}
              {data.operationPagination.total} operação(ões)
            </span>
            <button
              type="button"
              className="admin-inline-btn"
              disabled={!data.operationPagination.hasNext}
              onClick={() => setPage((current) => current + 1)}
            >
              Próxima página
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}

function Kpi({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "ok" | "down";
}) {
  return (
    <div className={`admin-kpi ${tone ? `is-${tone}` : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
