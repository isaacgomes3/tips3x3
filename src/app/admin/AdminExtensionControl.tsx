"use client";

import { useCallback, useEffect, useState } from "react";
import type {
  ExtensionControlMode,
  ExtensionDevice,
  ExtensionPolicy,
} from "@/lib/admin/extension-control-store";

type ControlSnapshot = {
  generatedAt: string;
  revision: number;
  product: string;
  policy: ExtensionPolicy;
  userPolicies: Array<{ email: string; policy: ExtensionPolicy }>;
  preauthorizedUsers: string[];
  devices: ExtensionDevice[];
  totals: {
    devices: number;
    online: number;
    active: number;
    draining: number;
    blocked: number;
    pending: number;
    operations: number;
    staked: number;
    profit: number;
  };
  error?: string;
};

const MODE_LABEL: Record<ExtensionControlMode, string> = {
  active: "Ativo",
  drain: "Drenando",
  blocked: "Bloqueado",
};

export default function AdminExtensionControl({
  product = "surebet-betespecial-mixed",
  title = "Surebet BetEspecial Mista",
  operationLabel = "lotes",
}: {
  product?: string;
  title?: string;
  operationLabel?: string;
}) {
  const isLucroCerto = product === "lucro-certo-betbra-live" || product === "lucro-certo-betespecial-live";
  const isLayBack =
    product === "tips3x3-layback-betbra-live" ||
    product === "tips3x3-layback-betespecial-live";
  const [data, setData] = useState<ControlSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState("");
  const [minVersion, setMinVersion] = useState("1.9.0");
  const [minVersionDirty, setMinVersionDirty] = useState(false);
  const [preauthorizeEmail, setPreauthorizeEmail] = useState("");

  const load = useCallback(async () => {
    try {
      const query = new URLSearchParams({ product, operationPageSize: "1" });
      const response = await fetch(`/api/admin/extension-control?${query}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as ControlSnapshot;
      if (!response.ok) throw new Error(json.error || "Falha ao carregar o controle.");
      setData(json);
      if (!minVersionDirty) setMinVersion(json.policy.minVersion || "1.9.0");
      setError(null);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : "Falha de rede.");
    }
  }, [minVersionDirty, product]);

  useEffect(() => {
    const initial = window.setTimeout(() => void load(), 0);
    const timer = window.setInterval(() => void load(), 5_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, [load]);

  async function changePolicy(input: {
      scope: "product" | "user" | "device";
      mode: ExtensionControlMode | "inherit";
      email?: string;
      deviceId?: string;
      minVersion?: string;
    }) {
      if (
        input.mode === "blocked" &&
        !window.confirm(
          isLucroCerto
            ? "Bloquear imediatamente impede novas Lays. As pendentes continuarão apenas em conferência. Confirma?"
            : isLayBack
              ? "Bloquear imediatamente impede novas entradas e também saídas automáticas de posições abertas. Confirma?"
              : "Bloquear imediatamente também impede a proteção automática de lotes parciais. Confirma?",
        )
      ) {
        return;
      }
      const key = `${input.scope}:${input.email || "global"}:${input.deviceId || ""}:${input.mode}`;
      setSaving(key);
      try {
        const response = await fetch("/api/admin/extension-control", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...input,
            product,
            reason:
              input.mode === "active"
                ? "Liberado pelo administrador"
                : input.mode === "drain"
                  ? isLucroCerto
                    ? "Novas entradas pausadas; conferindo Lays pendentes"
                    : isLayBack
                      ? "Novas entradas pausadas; protegendo posições abertas"
                      : "Novas entradas pausadas; protegendo lotes pendentes"
                  : input.mode === "blocked"
                    ? "Parada imediata pelo administrador"
                    : "Herdar controle superior",
          }),
        });
        const json = (await response.json()) as ControlSnapshot & { error?: string };
        if (!response.ok) throw new Error(json.error || "Falha ao alterar o controle.");
        if (input.minVersion) setMinVersionDirty(false);
        await load();
        setError(null);
      } catch (saveError) {
        setError(saveError instanceof Error ? saveError.message : "Falha ao salvar.");
      } finally {
        setSaving("");
    }
  }

  async function removeDevice(email: string, deviceId: string) {
    if (!window.confirm("Remover este aparelho e revogar sua credencial?")) return;
    const key = `remove:${email}:${deviceId}`;
    setSaving(key);
    try {
      const response = await fetch("/api/admin/extension-control", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ product, email, deviceId }),
      });
      const json = (await response.json()) as ControlSnapshot & { error?: string };
      if (!response.ok) throw new Error(json.error || "Falha ao remover o aparelho.");
      await load();
      setError(null);
    } catch (removeError) {
      setError(removeError instanceof Error ? removeError.message : "Falha ao remover.");
    } finally {
      setSaving("");
    }
  }

  async function changePreauthorization(email: string, enabled: boolean) {
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !normalizedEmail.includes("@")) {
      setError("Informe um e-mail válido.");
      return;
    }
    const key = `preauthorize:${normalizedEmail}:${enabled}`;
    setSaving(key);
    try {
      const response = await fetch("/api/admin/extension-control", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scope: "user-preauthorization",
          product,
          email: normalizedEmail,
          enabled,
        }),
      });
      const json = (await response.json()) as ControlSnapshot & { error?: string };
      if (!response.ok) throw new Error(json.error || "Falha ao alterar a pré-autorização.");
      if (enabled) setPreauthorizeEmail("");
      setData(json);
      setError(null);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Falha ao salvar.");
    } finally {
      setSaving("");
    }
  }

  return (
    <div className="admin-grid admin-operations">
      <section className="config-card">
        <h3>Controle do {title}</h3>
        <p className="config-lead">
          {isLucroCerto ? (
            <>
              A versão controlada renova a autorização antes de cada Lay. <strong>Drenar</strong> bloqueia
              novas entradas e mantém somente a conferência das já enviadas. <strong>Bloquear</strong> impede
              novas mutações imediatamente.
            </>
          ) : isLayBack ? (
            <>
              A extensão renova a licença antes de cada entrada ou saída. <strong>Drenar</strong> bloqueia
              novas entradas e mantém as saídas das posições abertas. <strong>Bloquear</strong> interrompe
              todas as novas ordens imediatamente.
            </>
          ) : (
            <>
              A versão controlada precisa renovar autorização antes de abrir ou corrigir cada lote. <strong>Drenar</strong> bloqueia
              entradas novas e mantém a proteção das já iniciadas. <strong>Bloquear</strong> interrompe tudo imediatamente.
            </>
          )}
        </p>
        {error ? <p className="users-admin-msg is-down">{error}</p> : null}
        {data ? (
          <>
            <div className="admin-kpis">
              <Kpi label="Aparelhos" value={String(data.totals.devices)} />
              <Kpi label="Online" value={String(data.totals.online)} tone="ok" />
              <Kpi label="Ativos" value={String(data.totals.active)} tone="ok" />
              <Kpi label="Drenando" value={String(data.totals.draining)} />
              <Kpi label="Bloqueados" value={String(data.totals.blocked)} tone="down" />
              <Kpi label={`${operationLabel} pendentes`} value={String(data.totals.pending)} />
            </div>
            <div className="admin-row-actions" style={{ marginTop: 16, flexWrap: "wrap" }}>
              <ModeBadge mode={data.policy.mode} />
              <button
                type="button"
                className="admin-inline-btn"
                disabled={Boolean(saving)}
                onClick={() => void changePolicy({ scope: "product", mode: "active", minVersion })}
              >
                Ativar serviço
              </button>
              <button
                type="button"
                className="admin-inline-btn"
                disabled={Boolean(saving)}
                onClick={() => void changePolicy({ scope: "product", mode: "drain", minVersion })}
              >
                Drenar e desativar
              </button>
              <button
                type="button"
                className="admin-inline-btn"
                disabled={Boolean(saving)}
                onClick={() => void changePolicy({ scope: "product", mode: "blocked", minVersion })}
              >
                Bloqueio imediato
              </button>
            </div>
            <div className="admin-row-actions" style={{ marginTop: 12, flexWrap: "wrap" }}>
              <label>
                Versão mínima{" "}
                <input
                  value={minVersion}
                  onChange={(event) => {
                    setMinVersion(event.target.value);
                    setMinVersionDirty(true);
                  }}
                  inputMode="decimal"
                  style={{ width: 110 }}
                />
              </label>
              <button
                type="button"
                className="admin-inline-btn"
                disabled={Boolean(saving) || !minVersion.trim()}
                onClick={() =>
                  void changePolicy({
                    scope: "product",
                    mode: data.policy.mode,
                    minVersion: minVersion.trim(),
                  })
                }
              >
                Salvar versão mínima
              </button>
            </div>
            <p className="config-hint">
              {data.policy.reason} · revisão {data.revision} · propagação normal em até 15 segundos.
            </p>
          </>
        ) : (
          <p className="config-hint">Carregando controle…</p>
        )}
      </section>

      <section className="config-card">
        <h3>Controle por usuário</h3>
        <p className="config-lead">
          Uma regra de usuário limita todos os navegadores vinculados ao mesmo e-mail.
          A pré-autorização deste produto libera automaticamente a extensão {title} em novos aparelhos do cliente.
        </p>
        <div className="admin-row-actions" style={{ marginBottom: 16, flexWrap: "wrap" }}>
          <input
            type="email"
            value={preauthorizeEmail}
            onChange={(event) => setPreauthorizeEmail(event.target.value)}
            placeholder={`E-mail para pré-autorizar ${title}`}
            aria-label="E-mail para pré-autorização"
            style={{ minWidth: 260 }}
          />
          <button
            type="button"
            className="admin-inline-btn"
            disabled={Boolean(saving) || !preauthorizeEmail.trim()}
            onClick={() => void changePreauthorization(preauthorizeEmail, true)}
          >
            Pré-autorizar extensão {title}
          </button>
        </div>
        {!data || !new Set([
          ...data.devices.map((device) => device.email),
          ...data.userPolicies.map((item) => item.email),
          ...data.preauthorizedUsers,
        ]).size ? (
          <p className="config-hint">Nenhum usuário da extensão foi identificado ainda.</p>
        ) : (
          <ul className="admin-list">
            {Array.from(new Set([
              ...data.devices.map((device) => device.email),
              ...data.userPolicies.map((item) => item.email),
              ...data.preauthorizedUsers,
            ])).sort().map((email) => {
              const userPolicy = data.userPolicies.find((item) => item.email === email)?.policy;
              const preauthorized = data.preauthorizedUsers.includes(email);
              return (
                <li key={email}>
                  <div>
                    <strong>{email}</strong>
                    <span>{userPolicy ? MODE_LABEL[userPolicy.mode] : "Herda o controle global"}</span>
                    {preauthorized ? <span>Novos aparelhos pré-autorizados</span> : null}
                  </div>
                  <div className="admin-row-actions" style={{ flexWrap: "wrap" }}>
                    {userPolicy ? <ModeBadge mode={userPolicy.mode} /> : null}
                    <button type="button" className="admin-inline-btn" disabled={Boolean(saving)} onClick={() => void changePolicy({ scope: "user", email, mode: "active" })}>
                      Liberar usuário
                    </button>
                    <button type="button" className="admin-inline-btn" disabled={Boolean(saving)} onClick={() => void changePolicy({ scope: "user", email, mode: "drain" })}>
                      Drenar usuário
                    </button>
                    <button type="button" className="admin-inline-btn" disabled={Boolean(saving)} onClick={() => void changePolicy({ scope: "user", email, mode: "blocked" })}>
                      Bloquear usuário
                    </button>
                    <button type="button" className="admin-inline-btn" disabled={Boolean(saving)} onClick={() => void changePolicy({ scope: "user", email, mode: "inherit" })}>
                      Herdar global
                    </button>
                    <button
                      type="button"
                      className="admin-inline-btn"
                      disabled={Boolean(saving)}
                      onClick={() => void changePreauthorization(email, !preauthorized)}
                    >
                      {preauthorized ? "Desativar pré-autorização" : "Pré-autorizar aparelhos"}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="config-card">
        <h3>Aparelhos autorizados</h3>
        <p className="config-lead">
          Sem pré-autorização, um aparelho novo aparece bloqueado. Libere somente o
          usuário e o navegador que você reconhece.
        </p>
        {!data?.devices.length ? (
          <p className="config-hint">Nenhuma extensão controlada entrou em contato ainda.</p>
        ) : (
          <ul className="admin-list">
            {data.devices.map((device) => {
              const online =
                Date.parse(data.generatedAt) - Date.parse(device.lastSeenAt) < 45_000;
              return (
                <li key={device.key}>
                  <div>
                    <strong>{device.email}</strong>
                    <span>
                      v{device.version} · aparelho {device.deviceId.slice(0, 8)} · {online ? "online" : "offline"}
                      {device.pendingCount ? ` · ${device.pendingCount} pendente(s)` : ""}
                    </span>
                    <span>Último contato {new Date(device.lastSeenAt).toLocaleString("pt-BR")}</span>
                  </div>
                  <div className="admin-row-actions" style={{ flexWrap: "wrap" }}>
                    <ModeBadge mode={device.resolvedMode} />
                    <button
                      type="button"
                      className="admin-inline-btn"
                      disabled={Boolean(saving)}
                      onClick={() =>
                        void changePolicy({
                          scope: "device",
                          email: device.email,
                          deviceId: device.deviceId,
                          mode: "active",
                        })
                      }
                    >
                      Liberar
                    </button>
                    <button
                      type="button"
                      className="admin-inline-btn"
                      disabled={Boolean(saving)}
                      onClick={() =>
                        void changePolicy({
                          scope: "device",
                          email: device.email,
                          deviceId: device.deviceId,
                          mode: "drain",
                        })
                      }
                    >
                      Drenar
                    </button>
                    <button
                      type="button"
                      className="admin-inline-btn"
                      disabled={Boolean(saving)}
                      onClick={() =>
                        void changePolicy({
                          scope: "device",
                          email: device.email,
                          deviceId: device.deviceId,
                          mode: "blocked",
                        })
                      }
                    >
                      Bloquear
                    </button>
                    <button
                      type="button"
                      className="admin-inline-btn"
                      disabled={Boolean(saving)}
                      onClick={() => void removeDevice(device.email, device.deviceId)}
                    >
                      Remover
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

    </div>
  );
}

function ModeBadge({ mode }: { mode: ExtensionControlMode }) {
  return (
    <span className={`admin-badge ${mode === "active" ? "is-up" : mode === "blocked" ? "is-down" : ""}`}>
      {MODE_LABEL[mode]}
    </span>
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
