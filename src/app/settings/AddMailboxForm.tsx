"use client";

import { useActionState } from "react";
import { addMyMailbox } from "./actions";

// Conectar uma caixa de e-mail: só endereço e senha. Servidores só aparecem em "Opções avançadas".
export function AddMailboxForm() {
  const [state, action, pending] = useActionState(addMyMailbox, undefined);
  return (
    <form action={action} className="stack" style={{ gap: 10 }}>
      <h3 className="t-label">Conectar uma caixa de e-mail</h3>
      <label htmlFor="mb-address" className="label">E-mail</label>
      <input id="mb-address" name="address" type="email" className="field" required autoCapitalize="none" autoComplete="off" placeholder="voce@suaempresa.com.br" />
      <label htmlFor="mb-password" className="label">Senha desse e-mail</label>
      <input id="mb-password" name="password" type="password" className="field" required autoComplete="new-password" />
      <p className="hint">Use uma caixa só para a prospecção, separada da que você usa no dia a dia. No Gmail e no Outlook, crie uma &ldquo;senha de app&rdquo; nas configurações de segurança da conta.</p>
      <details>
        <summary className="hint">Opções avançadas (só se o sistema não reconhecer o seu e-mail)</summary>
        <div className="stack" style={{ gap: 8, marginTop: 8 }}>
          <input name="smtpHost" className="field" placeholder="Servidor de envio (SMTP), ex.: smtp.seudominio.com" aria-label="Servidor de envio" />
          <input name="smtpPort" className="field" inputMode="numeric" placeholder="Porta de envio (465)" aria-label="Porta de envio" />
          <input name="imapHost" className="field" placeholder="Servidor de leitura (IMAP), ex.: imap.seudominio.com" aria-label="Servidor de leitura" />
          <input name="imapPort" className="field" inputMode="numeric" placeholder="Porta de leitura (993)" aria-label="Porta de leitura" />
        </div>
      </details>
      {state?.error && <p className="note note-warn" role="alert">{state.error}</p>}
      {state?.ok && <p className="note" role="status">{state.ok}</p>}
      <button type="submit" className="btn-solid" disabled={pending}>{pending ? "Conferindo a caixa…" : "Conectar"}</button>
    </form>
  );
}
