"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { CalendarDays, CircleCheck, LayoutDashboard, Landmark, ListChecks, Plus, RefreshCw, X } from "lucide-react";

type Debt = { id: string; name: string; amount: number; due: string; paid: boolean };
type Account = { id: string; name?: string; balance?: number; currencyCode?: string };
type Bank = { id: string; name: string; status?: string; synced?: string; accounts: Account[] };
type BankState = { ready: boolean; items: Bank[] };
type Movement = { id: string; description: string; amount: number; date: string; currencyCode?: string };
type Token = { accessToken: string; connectorIds?: number[] };
type PluggyOptions = {
  connectToken: string; connectorIds?: number[]; updateItem?: string; includeSandbox: boolean; language: string; products: string[];
  onSuccess: (data: { item: { id: string } }) => void; onError: () => void; onClose: () => void;
};
type PluggyWindow = Window & { PluggyConnect?: new (options: PluggyOptions) => { init(): void } };

const money = (amount: number, currency = "BRL") => new Intl.NumberFormat("pt-BR", {
  style: "currency", currency: /^[A-Z]{3}$/.test(currency) ? currency : "BRL",
}).format(amount);
const dateText = (date: string) => date.slice(0, 10).split("-").reverse().join("/");
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format(new Date());
const firstDayLabel = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const syncedTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });
const tabs = [{ id: "overview", label: "Visão geral", icon: LayoutDashboard }, { id: "debts", label: "Dívidas", icon: ListChecks },
  { id: "banks", label: "Open Finance", icon: Landmark }] as const;

async function api<T>(path: string, payload?: unknown): Promise<T> {
  const connection = localStorage.getItem(storageKey);
  if (!connection) {
    if (path === "banks" && !payload) return {ready:false,items:[]} as T;
    if (path !== "debts") throw new Error("A conexão bancária ainda não está ativa.");
    const rows: Debt[] = JSON.parse(localStorage.getItem(debtStorageKey) ?? "[]");
    if (!payload) return rows as T;
    const {action, id, name, amount, due, paid} = payload as Debt & {action:string};
    const next = rows.filter(row => row.id !== id);
    if (action === "save") next.push({id,name,amount,due,paid});
    next.sort((a,b) => a.due.localeCompare(b.due));
    localStorage.setItem(debtStorageKey, JSON.stringify(next));
    return {ok:true} as T;
  }
  const {endpoint,key}=JSON.parse(connection);
  const response=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"text/plain"},body:JSON.stringify({path,key,input:payload??null})});
  const data: unknown = await response.json().catch(() => null);
  if (!response.ok || !data || (typeof data==="object" && "error" in data)) {
    const message = data && typeof data === "object" && "error" in data && typeof data.error === "string" ? data.error : null;
    throw new Error(message || "Não consegui acessar seus dados.");
  }
  return data as T;
}

let widgetScript: Promise<void> | undefined;
function loadWidget() {
  if ((window as PluggyWindow).PluggyConnect) return Promise.resolve();
  if (!widgetScript) widgetScript = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://cdn.pluggy.ai/pluggy-connect/v2.8.2/pluggy-connect.js";
    script.onload = () => resolve();
    script.onerror = () => { widgetScript = undefined; script.remove(); reject(new Error("Não consegui carregar a conexão da Pluggy.")); };
    document.head.appendChild(script);
  });
  return widgetScript;
}

function Brand() { return <div className="brand"><span className="brand-mark"><CircleCheck size={21}/></span><span>Em Ordem</span></div>; }

const storageKey = "em-ordem-gui-connection";
const debtStorageKey = "em-ordem-gui-debts";
function remember(hash: string) {
 const values = new URLSearchParams(hash.slice(1));
 const endpoint = values.get("endpoint") ?? "";
 const key = values.get("key") ?? "";
 if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(endpoint) || !/^[a-f0-9]{64}$/i.test(key)) return false;
 localStorage.setItem(storageKey,JSON.stringify({endpoint,key})); return true;
}
if (remember(location.hash)) history.replaceState(null,"",location.pathname);
export default function Finance() {
 return <Dashboard connected={!!localStorage.getItem(storageKey)}/>;
}

function Dashboard({ connected }: { connected: boolean }) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("banks");
  const [debts, setDebts] = useState<Debt[] | null>(null);
  const [banks, setBanks] = useState<BankState | null>(null);
  const [month, setMonth] = useState(() => today().slice(0, 7));
  const [filter, setFilter] = useState("all");
  const [form, setForm] = useState<Debt | null>(null);
  const [amountText, setAmountText] = useState("");
  const [error, setError] = useState("");
  const [bankError, setBankError] = useState("");
  const [bankNote, setBankNote] = useState("");
  const [loading, setLoading] = useState(false);
  const [bankBusy, setBankBusy] = useState(false);
  const [statement, setStatement] = useState<{ name: string; rows: Movement[] } | null>(null);
  const loadDebts = useCallback(async () => setDebts(await api<Debt[]>("debts")), []);
  const loadBanks = useCallback(async () => {
    try { setBanks(await api<BankState>("banks")); setBankError(""); }
    catch (error) { setBankError((error as Error).message); }
  }, []);
  useEffect(() => { void loadDebts().catch(error => setError(error.message)); }, [loadDebts]);
  useEffect(() => {
    if (tab !== "banks") return;
    void loadBanks();
    const timer = setInterval(() => { if (!document.hidden) void loadBanks(); }, 60000);
    return () => clearInterval(timer);
  }, [tab, loadBanks]);

  function openForm(item?: Debt) {
    setForm(item ?? { id: crypto.randomUUID(), name: "", amount: 0, due: today().startsWith(month) ? today() : month + "-01", paid: false });
    setAmountText(item ? (item.amount / 100).toFixed(2).replace(".", ",") : "");
    setError("");
  }
  async function changeDebt(action: string, row: Debt) {
    setLoading(true);
    setError("");
    try {
      await api("debts", { ...row, action });
      setForm(null);
      setMonth(row.due.slice(0, 7));
      await loadDebts();
    } catch (error) { setError((error as Error).message); }
    finally { setLoading(false); }
  }
  function saveDebt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    const raw = amountText.trim();
    if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(raw)) { setError("Informe um valor válido, como 125,50."); return; }
    const amount = Math.round(Number(raw.replaceAll(".", "").replace(",", ".")) * 100);
    if (amount <= 0) { setError("Informe um valor maior que zero."); return; }
    void changeDebt("save", { ...form, amount });
  }
  async function manageBank(action: string, item?: Bank, account?: Account) {
    setBankBusy(true); setBankError(""); setBankNote("");
    try {
      if (action === "connect" || action === "renew") {
        const token = await api<Token>("banks", { action, itemId: item?.id });
        await loadWidget();
        const Widget = (window as PluggyWindow).PluggyConnect;
        if (!Widget || !token.accessToken) throw new Error("Não consegui abrir o consentimento.");
        new Widget({ connectToken: token.accessToken, connectorIds: token.connectorIds, updateItem: item?.id,
          includeSandbox: false, language: "pt", products: ["ACCOUNTS", "TRANSACTIONS"],
          onClose: () => setBankBusy(false),
          onError: () => { setBankError("A conexão do banco não foi concluída."); setBankBusy(false); },
          onSuccess: ({ item: connected }) => {
            void api("banks", { action: "attach", itemId: connected.id }).then(loadBanks)
              .catch(error => setBankError(error.message)).finally(() => setBankBusy(false));
          },
        }).init();
        return;
      }
      if (action === "transactions") {
        const rows = await api<Movement[]>("banks", { action, itemId: item?.id, accountId: account?.id });
        setStatement({ name: account?.name ?? item?.name ?? "Conta", rows });
      } else {
        await api("banks", { action, itemId: item?.id });
        await loadBanks();
        if (action === "refresh") setBankNote("Atualização solicitada. A página consulta o progresso enquanto estiver aberta.");
      }
    } catch (error) { setBankError((error as Error).message); }
    finally { setBankBusy(false); }
  }

  const byMonth = (debts ?? []).filter(row => row.due.startsWith(month));
  const open = byMonth.filter(row => !row.paid);
  const total = (rows: Debt[]) => rows.reduce((sum, row) => sum + row.amount, 0) / 100;
  const overdue = open.filter(row => row.due < today());
  const visible = filter === "late" ? overdue : filter === "open" ? open : filter === "paid" ? byMonth.filter(row => row.paid) : byMonth;
  const monthLabel = firstDayLabel.format(new Date(month + "-01T00:00:00Z"));

  function debtList(rows: Debt[], editing: boolean) {
    if (!debts) return <p className="empty">Carregando dívidas…</p>;
    if (!rows.length) return <p className="empty">{editing ? "Nenhuma dívida para este filtro." : "Nenhuma dívida em aberto neste mês."}</p>;
    return <ul className="debt-list">{rows.map(row => <li key={row.id}>
      <div className="debt-symbol"><CalendarDays size={19}/></div>
      <div className="debt-info"><button className="text-button" onClick={() => openForm(row)}>{row.name}</button>
        <small>{dateText(row.due)} <span className={row.paid ? "good" : row.due < today() ? "late" : ""}>· {row.paid ? "Paga" : row.due < today() ? "Vencida" : "Em aberto"}</span></small></div>
      <strong>{money(row.amount / 100)}</strong>
      {editing && <button className="quiet quick-pay" disabled={loading} onClick={() => void changeDebt("save", { ...row, paid: !row.paid })}>{row.paid ? "Reabrir" : "Marcar paga"}</button>}
    </li>)}</ul>;
  }

  return <div className="shell">
    <header className="top"><Brand/><a className="signout" href="./">Voltar ao painel</a>{connected ? <button className="quiet" onClick={()=>{localStorage.removeItem(storageKey);location.reload();}}>Desconectar</button> : <small>Salvo neste aparelho</small>}</header>
    <div className="workspace">
      <nav aria-label="Seções" className="nav">{tabs.map(({ id, label, icon: Icon }) =>
        <button key={id} aria-current={tab === id ? "page" : undefined} onClick={() => { setTab(id); setError(""); }}>
          <Icon size={20}/>{label}</button>)}</nav>
      <main className="page">
        {tab !== "banks" ? <>
          <div className="heading"><div><h1>{tab === "overview" ? "Visão geral" : "Minhas dívidas"}</h1><p className="period">{monthLabel}</p></div>
            <button className="primary new-debt" onClick={() => openForm()}><Plus size={18}/> Nova dívida</button></div>
          <label className="month">Mês de referência <input aria-label="Mês de referência" value={month} type="month" onChange={e => { if (e.target.value) setMonth(e.target.value); }}/></label>
          {error && !form && <p className="error" role="alert">{error}</p>}
          {tab === "overview" ? <>
            <section className="metrics" aria-label="Resumo do mês">
              <div className="metric metric-main"><span>Saldo a pagar</span><strong>{debts ? money(total(open)) : "—"}</strong><small>{debts ? open.length + " em aberto" : "Carregando…"}</small></div>
              <div className="metric"><span>Vencidas</span><strong>{debts ? money(total(overdue)) : "—"}</strong><small>{debts ? overdue.length + " contas" : ""}</small></div>
              <div className="metric"><span>Pago no mês</span><strong>{debts ? money(total(byMonth.filter(row => row.paid))) : "—"}</strong><small>{debts ? byMonth.filter(row => row.paid).length + " contas" : ""}</small></div>
            </section>
            <section className="panel"><div className="panel-head"><h2>Vencimentos em aberto</h2><button className="quiet" onClick={() => setTab("debts")}>Ver dívidas</button></div>{debtList(open.slice(0, 6), false)}</section>
          </> : <section className="panel"><div className="filters" aria-label="Filtrar dívidas">{[["all","Todas"],["open","Em aberto"],["late","Vencidas"],["paid","Pagas"]].map(([id,label]) => <button key={id} aria-pressed={id===filter} onClick={() => setFilter(id)}>{label}</button>)}</div>{debtList(visible, true)}</section>}
        </> : <>
          <div className="heading"><div><h1>Open Finance</h1><p>Saldos e extratos de contas autorizadas.</p></div>
            {banks?.ready && <button className="primary" onClick={() => void manageBank("connect")} disabled={bankBusy}><Plus size={18}/> Conectar banco</button>}</div>
          {bankError && <p className="error" role="alert">{bankError}</p>}
          {bankNote && <p role="status">{bankNote}</p>}
          {!banks && !bankError && <p>Consultando conexões…</p>}
          {banks && !banks.ready && <section className="panel empty-bank"><Landmark size={27}/><h2>Aguardando configuração da Pluggy</h2><p>A conexão bancária ficará disponível quando o provedor for ativado.</p></section>}
          {banks?.ready && !banks.items.length && <section className="panel empty-bank"><Landmark size={27}/><h2>Nenhum banco conectado</h2><p>Conecte um banco e confirme o compartilhamento dos dados por lá.</p></section>}
          {banks?.items.map(bank => <section className="panel bank" key={bank.id}>
            <div className="panel-head"><div><h2>{bank.name}</h2><p className="sync">{bank.synced && Number.isFinite(Date.parse(bank.synced)) ? "Sincronizado pelo provedor em " + syncedTime.format(new Date(bank.synced)) : "Sem sincronização confirmada"}</p></div><Landmark size={23}/></div>
            {bank.status && bank.status !== "UPDATED" && <p className="sync">{bank.status === "UPDATING" ? "Atualizando…" : "Conexão pendente ou indisponível. Verifique o consentimento."}</p>}
            {bank.accounts.map(account => <div className="linked" key={account.id}><div><strong>{account.name ?? "Conta bancária"}</strong><p>{Number.isFinite(account.balance) ? money(account.balance!, account.currencyCode) : "Saldo indisponível"}</p></div><button className="quiet" disabled={bankBusy} onClick={() => void manageBank("transactions", bank, account)}>Ver extrato</button></div>)}
            <div className="bank-actions">
              <button className="quiet" disabled={bankBusy || bank.status === "UPDATING"} onClick={() => void manageBank("refresh", bank)}><RefreshCw size={15}/> Atualizar</button>
              <button className="quiet" disabled={bankBusy} onClick={() => void manageBank("renew", bank)}>Renovar acesso</button>
              <button className="quiet" disabled={bankBusy} onClick={() => { if (confirm("Desconectar " + bank.name + " do Em Ordem?")) void manageBank("disconnect", bank); }}>Desconectar</button>
            </div>
          </section>)}
          <p className="footnote">O horário exibido é o da última sincronização. A disponibilidade dos novos dados depende do banco e do provedor.</p>
        </>}
      </main>
    </div>
    {form && <div className="overlay" onClick={() => { if (!loading) setForm(null); }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="debt-title" onClick={e => e.stopPropagation()}>
      <div className="panel-head"><h2 id="debt-title">{debts?.some(row => row.id === form.id) ? "Editar dívida" : "Nova dívida"}</h2><button aria-label="Fechar" className="icon-button" disabled={loading} onClick={() => setForm(null)}><X size={20}/></button></div>
      <form onSubmit={saveDebt}>
        <label>Nome da dívida<input autoFocus required maxLength={120} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Ex.: Internet"/></label>
        <div className="form-grid"><label>Valor em reais<input required inputMode="decimal" value={amountText} onChange={e => setAmountText(e.target.value)} placeholder="0,00"/></label>
          <label>Vencimento<input type="date" required min="2000-01-01" max="2099-12-31" value={form.due} onChange={e => setForm({ ...form, due: e.target.value })}/></label></div>
        <label className="check"><input type="checkbox" checked={form.paid} onChange={e => setForm({ ...form, paid: e.target.checked })}/> Já paguei</label>
        {error && <p className="error" role="alert">{error}</p>}
        <div className="form-actions">{debts?.some(row => row.id === form.id) && <button type="button" className="quiet late" disabled={loading} onClick={() => { if (confirm("Excluir esta dívida?")) void changeDebt("remove", form); }}>Excluir</button>}
          <button className="primary" disabled={loading}>{loading ? "Salvando…" : "Salvar dívida"}</button></div>
      </form>
    </section></div>}
    {statement && <div className="overlay" onClick={() => setStatement(null)}><section className="modal statement" role="dialog" aria-modal="true" aria-labelledby="statement-title" onClick={e => e.stopPropagation()}>
      <div className="panel-head"><h2 id="statement-title">Extrato · {statement.name}</h2><button className="icon-button" aria-label="Fechar" onClick={() => setStatement(null)}><X size={20}/></button></div>
      {statement.rows.length ? <ul className="debt-list">{statement.rows.map(row => <li key={row.id}>
        <div className="debt-info"><strong>{row.description}</strong><small>{dateText(row.date)}</small></div><strong>{Number.isFinite(row.amount) ? money(row.amount, row.currencyCode) : "—"}</strong></li>)}</ul> : <p>Nenhuma movimentação retornada.</p>}
    </section></div>}
  </div>;
}
