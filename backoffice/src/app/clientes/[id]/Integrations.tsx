"use client";

import { useActionState } from "react";
import type { MailboxView, WarmupStatsView, WarmupView, WhatsappView } from "@/lib/sistema";
import { addMailboxAction, addWarmupPartnerAction, removeWarmupPartnerAction, removeWhatsappKeyAction, saveWhatsappKeyAction, setMailboxAction, testMailboxAction, type FormState } from "./actions";

function Feedback({ state }: { state: FormState }) {
  if (!state) return null;
  return (
    <>
      {state.error && <p className="notice err" role="alert">{state.error}</p>}
      {state.ok && <p className="notice ok" role="status">{state.ok}</p>}
    </>
  );
}

const LIVE: Record<string, { label: string; cls: string }> = {
  working: { label: "número conectado", cls: "ok" },
  down: { label: "número desconectado", cls: "bad" },
  "sem-chave": { label: "sem chave", cls: "warn" },
  unknown: { label: "não consegui consultar", cls: "warn" },
};

export function WhatsappPanel({ clientId, clientName, wa }: { clientId: string; clientName: string; wa: WhatsappView }) {
  const [state, action, pending] = useActionState(saveWhatsappKeyAction.bind(null, clientId, clientName), undefined);
  const live = LIVE[wa.live] ?? { label: wa.live, cls: "" };
  return (
    <div className="card">
      <h2>WhatsApp</h2>
      <p>
        {wa.hasKey ? <span className="badge ok">chave guardada</span> : <span className="badge warn">sem chave</span>} <span className={`badge ${live.cls}`}>{live.label}</span>
      </p>
      <p className="muted small">
        No CRM de WhatsApp (Deskcomm), crie a organização deste cliente e uma chave de acesso (permissões <b>mcp:read</b>, <b>mcp:write</b> e <b>role:manager</b>). Cole a chave aqui: o sistema testa e guarda cifrada. Depois o cliente lê o QR Code em Ajustes › WhatsApp.
      </p>
      <form action={action}>
        <label htmlFor="token">Chave do CRM (dsk_…)</label>
        <input id="token" name="token" type="password" autoComplete="off" required />
        <Feedback state={state} />
        <p style={{ marginTop: 12, display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button className="primary" type="submit" disabled={pending}>{pending ? "Testando…" : wa.hasKey ? "Trocar a chave" : "Guardar a chave"}</button>
        </p>
      </form>
      {wa.hasKey && (
        <form action={removeWhatsappKeyAction.bind(null, clientId, clientName)}>
          <button type="submit" className="linkbtn danger">Remover a chave</button>
        </form>
      )}
    </div>
  );
}

function MailboxRow({ clientId, clientName, m }: { clientId: string; clientName: string; m: MailboxView }) {
  const [state, action, pending] = useActionState(testMailboxAction.bind(null, clientId, m.id), undefined);
  const warming = m.status === "ACTIVE" && m.limitToday < m.dailyLimit;
  return (
    <tr>
      <td>
        <strong>{m.address}</strong>
        {m.displayName && <div className="muted small">{m.displayName}</div>}
        {m.lastError && <div className="small" style={{ color: "var(--bad)" }}>Erro: {m.lastError}</div>}
      </td>
      <td>
        {m.status === "ACTIVE" ? <span className="badge ok">ativa</span> : <span className="badge warn">pausada</span>} {warming && <span className="badge warn">aquecendo</span>}
        <div className="muted small">hoje até {m.limitToday} de {m.dailyLimit}</div>
      </td>
      <td>
        <div className="badges">
          <form action={action}>
            <button type="submit" className="linkbtn" disabled={pending}>Testar conexão</button>
          </form>
          <form action={setMailboxAction.bind(null, clientId, clientName, m.id, m.address, m.status === "ACTIVE" ? "pause" : "resume")}>
            <button type="submit" className="linkbtn">{m.status === "ACTIVE" ? "Pausar" : "Reativar"}</button>
          </form>
          <form action={setMailboxAction.bind(null, clientId, clientName, m.id, m.address, "retire")}>
            <button type="submit" className="linkbtn danger">Aposentar</button>
          </form>
        </div>
        <Feedback state={state} />
      </td>
    </tr>
  );
}

export function MailboxesPanel({ clientId, clientName, mailboxes, planLimit }: { clientId: string; clientName: string; mailboxes: MailboxView[]; planLimit: number | null | undefined }) {
  const [state, action, pending] = useActionState(addMailboxAction.bind(null, clientId, clientName), undefined);
  return (
    <div className="card">
      <h2>Caixas de e-mail de envio ({planLimit == null ? mailboxes.length : `${mailboxes.length} de ${planLimit}`})</h2>
      {mailboxes.length === 0 ? (
        <p className="muted">Nenhuma caixa ainda. Cadastre a primeira caixa abaixo.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Caixa</th><th>Situação</th><th>Ações</th></tr>
            </thead>
            <tbody>{mailboxes.map((m) => <MailboxRow key={m.id} clientId={clientId} clientName={clientName} m={m} />)}</tbody>
          </table>
        </div>
      )}
      <form action={action} style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: "1rem" }}>Cadastrar caixa</h2>
        <p className="muted small">Informe só o endereço e a senha: o sistema descobre os servidores sozinho e só guarda a caixa se conseguir enviar e ler. Gmail e Outlook pedem uma “senha de app”.</p>
        <div className="row">
          <div>
            <label htmlFor="mb-address">Endereço</label>
            <input id="mb-address" name="address" type="email" required autoCapitalize="none" />
          </div>
          <div>
            <label htmlFor="mb-password">Senha (ou senha de app)</label>
            <input id="mb-password" name="password" type="password" autoComplete="off" required />
          </div>
        </div>
        <details>
          <summary className="muted small">Opções avançadas (nome no “De:”, limite diário, servidores)</summary>
          <div className="row">
            <div>
              <label htmlFor="mb-name">Nome que aparece no “De:”</label>
              <input id="mb-name" name="displayName" maxLength={60} placeholder="Vazio: usa o nome do cliente" />
            </div>
            <div>
              <label htmlFor="mb-limit">E-mails por dia (depois do aquecimento)</label>
              <input id="mb-limit" name="dailyLimit" inputMode="numeric" placeholder="30" />
            </div>
          </div>
          <div className="row">
            <div>
              <label htmlFor="mb-smtp">Servidor de envio (SMTP)</label>
              <input id="mb-smtp" name="smtpHost" placeholder="Vazio: descoberto pelo endereço" />
            </div>
            <div>
              <label htmlFor="mb-smtpp">Porta de envio</label>
              <input id="mb-smtpp" name="smtpPort" inputMode="numeric" placeholder="465" />
            </div>
            <div>
              <label htmlFor="mb-imap">Servidor de leitura (IMAP)</label>
              <input id="mb-imap" name="imapHost" placeholder="Vazio: descoberto pelo endereço" />
            </div>
            <div>
              <label htmlFor="mb-imapp">Porta de leitura</label>
              <input id="mb-imapp" name="imapPort" inputMode="numeric" placeholder="993" />
            </div>
          </div>
        </details>
        <Feedback state={state} />
        <p style={{ marginTop: 12 }}>
          <button className="primary" type="submit" disabled={pending}>{pending ? "Conferindo a caixa…" : "Conferir e cadastrar"}</button>
        </p>
      </form>
    </div>
  );
}

// Resumo de 7 dias: quantos foram, quantos chegaram, quantos caíram no spam e quantos foram respondidos.
function WarmupNumbers({ s }: { s: WarmupStatsView }) {
  if (s.sent === 0) return <span className="muted small">nada nos últimos 7 dias</span>;
  const spamPct = s.found ? Math.round((s.inSpam / s.found) * 100) : 0;
  return (
    <span className="small">
      {s.sent} enviados · {s.found} chegaram · <span className={spamPct > 10 ? "badge bad" : spamPct > 0 ? "badge warn" : "badge ok"}>{s.inSpam} no spam ({spamPct}%)</span> · {s.replied} respondidos
    </span>
  );
}

export function WarmupPanel({ clientId, clientName, warmup }: { clientId: string; clientName: string; warmup: WarmupView }) {
  const [state, action, pending] = useActionState(addWarmupPartnerAction.bind(null, clientId, clientName), undefined);
  return (
    <div className="card">
      <h2>Aquecimento das caixas de e-mail</h2>
      <p className="muted small">
        Todo dia cada caixa de envio manda alguns e-mails curtos (até 8) para as contas parceiras. O sistema entra nas parceiras, tira do spam, marca como lido e com estrela e responde
        parte deles. As respostas vão para a pasta “Aquecimento” da caixa de envio. Os números abaixo são dos últimos 7 dias; “no spam” mostra quantos caíram no spam antes de o sistema tirar.
      </p>
      {warmup.mailboxes.length > 0 && (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Caixa de envio</th><th>Aquecimento (7 dias)</th></tr>
            </thead>
            <tbody>
              {warmup.mailboxes.map((m) => (
                <tr key={m.id}>
                  <td><strong>{m.address}</strong></td>
                  <td><WarmupNumbers s={m.stats} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 style={{ fontSize: "1rem", marginTop: 16 }}>Contas parceiras ({warmup.partners.length})</h2>
      {warmup.partners.length === 0 ? (
        <p className="muted">Nenhuma conta parceira: sem elas o aquecimento não roda.</p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr><th>Conta</th><th>Recebeu (7 dias)</th><th>Ações</th></tr>
            </thead>
            <tbody>
              {warmup.partners.map((p) => (
                <tr key={p.id}>
                  <td>
                    <strong>{p.address}</strong>
                    {p.lastError && <div className="small" style={{ color: "var(--bad)" }}>Erro: {p.lastError}</div>}
                  </td>
                  <td><WarmupNumbers s={p.stats} /></td>
                  <td>
                    <form action={removeWarmupPartnerAction.bind(null, clientId, clientName, p.id, p.address)}>
                      <button type="submit" className="linkbtn danger">Remover</button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form action={action} style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: "1rem" }}>Cadastrar conta parceira</h2>
        <p className="muted small">Use uma conta Google (Gmail ou Google Workspace) que não seja caixa de envio. O Google pede uma “senha de app”: Conta Google › Segurança › Verificação em duas etapas › Senhas de app.</p>
        <div className="row">
          <div>
            <label htmlFor="wp-address">Endereço</label>
            <input id="wp-address" name="address" type="email" required autoCapitalize="none" />
          </div>
          <div>
            <label htmlFor="wp-password">Senha de app</label>
            <input id="wp-password" name="password" type="password" autoComplete="off" required />
          </div>
        </div>
        <Feedback state={state} />
        <p style={{ marginTop: 12 }}>
          <button className="primary" type="submit" disabled={pending}>{pending ? "Conferindo a conta…" : "Conferir e cadastrar"}</button>
        </p>
      </form>
    </div>
  );
}
