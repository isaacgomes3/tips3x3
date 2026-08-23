"use client";

import Link from "next/link";
import Image from "next/image";
import { useCallback, useEffect, useState } from "react";
import { PageContainer, ProLayout, type MenuDataItem } from "@ant-design/pro-components";
import { Button, Space, Tag } from "antd";
import { AppstoreOutlined, BarChartOutlined, CreditCardOutlined, DashboardOutlined, DatabaseOutlined, DollarOutlined, ProductOutlined, ReloadOutlined, SafetyCertificateOutlined, SettingOutlined, TeamOutlined } from "@ant-design/icons";
import AdminFinance from "@/app/admin/AdminFinance";
import AdminExtensionControl from "@/app/admin/AdminExtensionControl";
import AdminOperations from "@/app/admin/AdminOperations";
import AdminSurebetOperations from "@/app/admin/AdminSurebetOperations";
import AdminSettings from "@/app/admin/AdminSettings";
import AdminStatement, {
  type StatementSummary,
} from "@/app/admin/AdminStatement";
import AdminUpdates from "@/app/admin/AdminUpdates";
import AdminWallets from "@/app/admin/AdminWallets";
import UsersAdmin from "@/components/UsersAdmin";
import { brl, shortDate, type AdminOverview } from "@/app/admin/types";
import {
  LUCRO_CERTO_BETESPECIAL_PRODUCT,
  LUCRO_CERTO_PRODUCT,
  TIPS3X3_LAYBACK_BETBRA_PRODUCT,
  TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT,
} from "@/lib/admin/extension-control-products";
import styles from "@/app/admin/AdminWeb.module.css";

type TabId =
  | "visao"
  | "usuarios"
  | "operacoes"
  | "operacoes-surebet"
  | "operacoes-lucro-certo"
  | "operacoes-lucro-certo-betespecial"
  | "operacoes-layback-betbra"
  | "operacoes-layback-betespecial"
  | "financeiro"
  | "carteiras"
  | "atualizacoes"
  | "extensao-live"
  | "lucro-certo"
  | "lucro-certo-betespecial"
  | "controle-layback-betbra"
  | "controle-layback-betespecial"
  | "config";

const TAB_GROUPS: Array<{ label: string; items: Array<{ id: TabId; label: string }> }> = [
  { label: "Comando", items: [
    { id: "visao", label: "Overview" },
    { id: "usuarios", label: "Traders" },
    { id: "operacoes", label: "Fluxo geral" },
  ] },
  { label: "Operações", items: [
    { id: "operacoes-surebet", label: "Surebet" },
    { id: "operacoes-lucro-certo", label: "Lucro Certo · BetBra" },
    { id: "operacoes-lucro-certo-betespecial", label: "Lucro Certo · BetEspecial" },
    { id: "operacoes-layback-betbra", label: "LayBack · BetBra" },
    { id: "operacoes-layback-betespecial", label: "LayBack · BetEspecial" },
  ] },
  { label: "Produtos", items: [
    { id: "extensao-live", label: "Controle Surebet" },
    { id: "lucro-certo", label: "Controle LC · BetBra" },
    { id: "lucro-certo-betespecial", label: "Controle LC · BetEspecial" },
    { id: "controle-layback-betbra", label: "Controle LayBack · BetBra" },
    { id: "controle-layback-betespecial", label: "Controle LayBack · BetEspecial" },
    { id: "atualizacoes", label: "Produtos & versões" },
  ] },
  { label: "Gestão", items: [
    { id: "financeiro", label: "Financeiro" },
    { id: "carteiras", label: "Carteiras" },
    { id: "config", label: "Configurações" },
  ] },
];

const TAB_META: Record<TabId, { title: string; subtitle: string }> = {
  visao: { title: "Command center", subtitle: "Saúde da operação e indicadores do ecossistema" },
  usuarios: { title: "Traders", subtitle: "Acessos, vínculos e situação dos usuários" },
  operacoes: { title: "Fluxo geral", subtitle: "Operações consolidadas de todos os filtros" },
  "operacoes-surebet": { title: "Operações Surebet", subtitle: "Entradas, proteções e resultado confirmado" },
  "operacoes-lucro-certo": { title: "Lucro Certo · BetBra", subtitle: "Execuções confirmadas no mercado" },
  "operacoes-lucro-certo-betespecial": { title: "Lucro Certo · BetEspecial", subtitle: "Execuções confirmadas no mercado" },
  "operacoes-layback-betbra": { title: "LayBack · BetBra", subtitle: "Entradas e saídas confirmadas no mercado" },
  "operacoes-layback-betespecial": { title: "LayBack · BetEspecial", subtitle: "Entradas e saídas confirmadas no mercado" },
  financeiro: { title: "Financeiro", subtitle: "Planos, pagamentos e situação comercial" },
  carteiras: { title: "Carteiras", subtitle: "Saldos, créditos e movimentações" },
  atualizacoes: { title: "Produtos & versões", subtitle: "Distribuição das extensões Tips3x3" },
  "extensao-live": { title: "Controle Surebet", subtitle: "Políticas, usuários e dispositivos autorizados" },
  "lucro-certo": { title: "Controle LC · BetBra", subtitle: "Governança do produto e dos aparelhos" },
  "lucro-certo-betespecial": { title: "Controle LC · BetEspecial", subtitle: "Governança do produto e dos aparelhos" },
  "controle-layback-betbra": { title: "Controle LayBack · BetBra", subtitle: "Liberar, drenar ou bloquear aparelhos" },
  "controle-layback-betespecial": { title: "Controle LayBack · BetEspecial", subtitle: "Liberar, drenar ou bloquear aparelhos" },
  config: { title: "Configurações", subtitle: "Parâmetros globais da plataforma" },
};

const ADMIN_ROUTES: MenuDataItem[] = TAB_GROUPS.map((group) => ({
  path: `/group-${group.label}`,
  name: group.label,
  icon: group.label === "Comando" ? <DashboardOutlined /> : group.label === "Operações" ? <BarChartOutlined /> : group.label === "Produtos" ? <ProductOutlined /> : <SettingOutlined />,
  children: group.items.map((item) => ({
    path: `/${item.id}`,
    name: item.label,
    icon: item.id === "visao" ? <AppstoreOutlined /> : item.id === "usuarios" ? <TeamOutlined /> : item.id === "financeiro" ? <DollarOutlined /> : item.id === "carteiras" ? <CreditCardOutlined /> : item.id === "config" ? <SettingOutlined /> : item.id.includes("controle") || item.id === "extensao-live" || item.id === "lucro-certo" || item.id === "lucro-certo-betespecial" ? <SafetyCertificateOutlined /> : <DatabaseOutlined />,
  })),
}));

export default function AdminClient() {
  const [tab, setTab] = useState<TabId>("visao");
  const [data, setData] = useState<AdminOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/admin/overview");
        const json = (await res.json()) as AdminOverview & { error?: string };
        if (cancelled) return;
        if (!res.ok) {
          setError(json.error || "Não foi possível carregar os dados.");
          return;
        }
        setError(null);
        setData(json);
      } catch {
        if (!cancelled) setError("Falha de rede ao carregar a administração.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const load = useCallback(() => {
    setLoading(true);
    setReloadKey((k) => k + 1);
  }, []);
  const activeMeta = TAB_META[tab];

  return (
    <div className={`${styles.root} admin-web-root trade-pro-admin`}>
      <ProLayout
        layout="side"
        title={false}
        logo={false}
        siderWidth={278}
        fixedHeader
        fixSiderbar
        breakpoint={false}
        route={{ routes: ADMIN_ROUTES }}
        location={{ pathname: `/${tab}` }}
        menu={{ locale: false, defaultOpenAll: true }}
        menuHeaderRender={() => <div className="trade-admin-brand"><Image src="/logo-tips3x3.png" alt="Tips3x3" width={184} height={51} priority /><span>OPERATIONS CONSOLE</span></div>}
        menuItemRender={(item, dom) => <button type="button" className="trade-pro-menu-button" onClick={() => setTab(String(item.path || "/visao").slice(1) as TabId)}>{dom}</button>}
        headerTitleRender={() => <Space><SafetyCertificateOutlined /><strong>Administração</strong><Tag color="success">PRODUÇÃO</Tag></Space>}
        actionsRender={() => [<Link key="workspace" href="/app"><Button>Voltar ao workspace</Button></Link>, <Button key="reload" type="primary" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>Atualizar dados</Button>]}
        avatarProps={false}
        contentStyle={{ padding: 0 }}
        token={{ header: { colorBgHeader: "#0c1118" }, sider: { colorMenuBackground: "#0c1118", colorTextMenu: "#8996a8", colorTextMenuSelected: "#eaff86", colorBgMenuItemSelected: "rgba(199,240,0,.10)" } }}
      >
        <PageContainer className="trade-admin-page" title={activeMeta.title} subTitle={activeMeta.subtitle} breadcrumbRender={false} extra={<Tag bordered={false} color="processing">Sincronização operacional</Tag>}>
        <main className="admin-content trade-admin-content">
          {error ? <p className="users-admin-msg is-down">{error}</p> : null}
          {loading && !data ? <p className="config-hint">Carregando…</p> : null}

          {tab === "visao" && data ? <Overview data={data} /> : null}
          {tab === "usuarios" ? <UsersAdmin /> : null}
          {tab === "operacoes" && data ? (
            <AdminOperations users={data.users} />
          ) : null}
          {tab === "operacoes-surebet" ? <AdminSurebetOperations /> : null}
          {tab === "operacoes-lucro-certo" ? (
            <AdminSurebetOperations
              product={LUCRO_CERTO_PRODUCT}
              title="Lucro Certo"
              marketFallback="Correct Score"
            />
          ) : null}
          {tab === "operacoes-lucro-certo-betespecial" ? (
            <AdminSurebetOperations
              product={LUCRO_CERTO_BETESPECIAL_PRODUCT}
              title="Lucro Certo BetEspecial"
              marketFallback="Resultado Correto"
            />
          ) : null}
          {tab === "operacoes-layback-betbra" ? (
            <AdminSurebetOperations
              product={TIPS3X3_LAYBACK_BETBRA_PRODUCT}
              title="Tips3x3 Lay→Back BetBra"
              marketFallback="Lay→Back ao vivo"
            />
          ) : null}
          {tab === "operacoes-layback-betespecial" ? (
            <AdminSurebetOperations
              product={TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT}
              title="Tips3x3 Lay→Back BetEspecial"
              marketFallback="Lay→Back ao vivo"
            />
          ) : null}
          {tab === "financeiro" && data ? (
            <AdminFinance data={data} onChanged={load} />
          ) : null}
          {tab === "carteiras" ? <AdminWallets /> : null}
          {tab === "atualizacoes" ? <AdminUpdates /> : null}
          {tab === "extensao-live" ? <AdminExtensionControl /> : null}
          {tab === "lucro-certo" ? (
            <AdminExtensionControl
              product={LUCRO_CERTO_PRODUCT}
              title="Lucro Certo BetBra"
              operationLabel="entradas"
            />
          ) : null}
          {tab === "lucro-certo-betespecial" ? (
            <AdminExtensionControl
              product={LUCRO_CERTO_BETESPECIAL_PRODUCT}
              title="Lucro Certo BetEspecial"
              operationLabel="Lays"
            />
          ) : null}
          {tab === "controle-layback-betbra" ? (
            <AdminExtensionControl
              product={TIPS3X3_LAYBACK_BETBRA_PRODUCT}
              title="Tips3x3 Lay→Back BetBra"
              operationLabel="posições"
            />
          ) : null}
          {tab === "controle-layback-betespecial" ? (
            <AdminExtensionControl
              product={TIPS3X3_LAYBACK_BETESPECIAL_PRODUCT}
              title="Tips3x3 Lay→Back BetEspecial"
              operationLabel="posições"
            />
          ) : null}
          {tab === "config" && data ? (
            <AdminSettings config={data.config} onChanged={load} />
          ) : null}
        </main>
        </PageContainer>
      </ProLayout>
    </div>
  );
}

function Overview({ data }: { data: AdminOverview }) {
  const { finance, performance } = data;
  const totalProfit = performance.reduce((sum, p) => sum + p.profit, 0);
  const [statementEmail, setStatementEmail] = useState<string | null>(null);
  const [statementSummary, setStatementSummary] =
    useState<StatementSummary | null>(null);

  if (statementEmail) {
    return (
      <div className="admin-grid admin-statement-view">
        <section className="admin-statement-summary">
          <Kpi label="Operações" value={String(statementSummary?.count ?? 0)} />
          <Kpi
            label="Green"
            value={String(statementSummary?.green ?? 0)}
            tone="ok"
          />
          <Kpi
            label="Red"
            value={String(statementSummary?.red ?? 0)}
            tone={statementSummary?.red ? "down" : undefined}
          />
          <Kpi
            label="Resultado"
            value={brl(statementSummary?.profit ?? 0)}
            tone={(statementSummary?.profit ?? 0) < 0 ? "down" : "ok"}
          />
        </section>
        <AdminStatement
          key={statementEmail}
          email={statementEmail}
          onClose={() => {
            setStatementEmail(null);
            setStatementSummary(null);
          }}
          onSummaryChange={setStatementSummary}
        />
      </div>
    );
  }

  return (
    <div className="admin-overview-columns">
      <div className="admin-overview-column">
        <section className="config-card">
          <h3>Base de usuários</h3>
          <div className="admin-kpis">
            <Kpi label="Cadastrados" value={String(finance.counts.users)} />
            <Kpi label="Ativos" value={String(finance.counts.active)} tone="ok" />
            <Kpi label="Inadimplentes" value={String(finance.counts.overdue)} tone={finance.counts.overdue > 0 ? "down" : undefined} />
            <Kpi label="Sem plano" value={String(finance.counts.withoutPlan)} />
          </div>
        </section>

        <section className="config-card">
          <h3>Operações por usuário</h3>
          <p className="config-lead">
            Só ordens confirmadas pelos produtos operacionais entram no
            resultado ({brl(totalProfit)}). Ofertas no book aparecem como{" "}
            <em>não correspondidas</em>.
          </p>
          {performance.length === 0 ? (
            <p className="config-hint">Nenhuma operação registrada ainda.</p>
          ) : (
            <ul className="admin-list">
              {performance.map((p) => (
                <li key={p.email}>
                  <div>
                    <strong>{p.email === "sistema" ? "Sistema (sem dono)" : p.email}</strong>
                    <span>
                      {p.total} casadas · {p.green} green · {p.red} red
                      {p.pending > 0 ? ` · ${p.pending} em jogo` : ""}
                      {p.unmatched > 0 ? ` · ${p.unmatched} no book` : ""}
                      {p.hitRate != null ? ` · ${p.hitRate}% acerto` : ""}
                    </span>
                  </div>
                  <div className="admin-row-actions">
                    <span className={`admin-badge ${p.profit >= 0 ? "is-up" : "is-down"}`}>
                      {brl(p.profit)}
                    </span>
                    <button type="button" className="admin-inline-btn" onClick={() => setStatementEmail(p.email)}>
                      Extrato
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="admin-overview-column">
        <section className="config-card">
          <h3>Receita</h3>
          <div className="admin-kpis">
            <Kpi label="MRR" value={brl(finance.mrr)} />
            <Kpi label="Recebido no mês" value={brl(finance.receivedMonth)} />
            <Kpi label="Recebido total" value={brl(finance.receivedTotal)} />
          </div>
        </section>

        <section className="config-card">
          <h3>Vencimentos em 7 dias</h3>
          {finance.upcoming.length === 0 ? (
            <p className="config-hint">Nenhum vencimento próximo.</p>
          ) : (
            <ul className="admin-list">
              {finance.upcoming.map((u) => (
                <li key={u.email}>
                  <div>
                    <strong>{u.email}</strong>
                    <span>{u.plan} · vence {shortDate(u.dueAt)}</span>
                  </div>
                  <span className={`admin-badge ${u.status === "inadimplente" ? "is-down" : ""}`}>
                    {brl(u.amount)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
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
