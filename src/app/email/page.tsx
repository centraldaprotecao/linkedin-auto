import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { listMailboxes } from "@/lib/mailboxAdmin";
import { sentTodayByMailbox } from "@/lib/mailboxes";
import { rampDays } from "@/lib/mailboxPolicy";
import { listWarmup } from "@/lib/warmupAdmin";
import { emailHealth } from "@/lib/emailHealth";
import { listBlasts } from "@/lib/emailBlast";
import { CAMPAIGN_STATUS_LABEL } from "@/lib/campaignStats";
import { MobileHeader } from "@/components/MobileHeader";
import { EmailHealthList } from "../settings/EmailHealthList";
import { AddMailboxForm } from "../settings/AddMailboxForm";
import { EmailChannelOptions } from "../channels/EmailChannelOptions";

export const dynamic = "force-dynamic";

const BOX_STATUS = { ACTIVE: "Ativa", PAUSED: "Pausada", RETIRED: "Aposentada" } as const;

// Área E-mail: disparos de prospecção, as caixas que enviam (limite de hoje e aquecimento) e o resultado de cada disparo.
export default async function EmailPage({ searchParams }: PageProps<"/email">) {
  const created = (await searchParams).disparo;
  const [settings, boxes, sentToday, warmup, health, blasts] = await Promise.all([
    prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } }),
    listMailboxes(),
    sentTodayByMailbox(),
    listWarmup(),
    emailHealth(),
    listBlasts(),
  ]);
  const active = boxes.filter((b) => b.status === "ACTIVE");
  const fresh = typeof created === "string" ? blasts.find((b) => b.id === created) : undefined;

  return (
    <main className="page page-wide" style={{ "--c": "var(--a-mail)" } as React.CSSProperties}>
      <MobileHeader />
      <header className="area-head">
        <div className="grow">
          <h1 className="area-title">
            <i className="area-sq" aria-hidden="true" />
            E-mail
          </h1>
          <p className="area-sub">Disparos de prospecção por e-mail, as caixas que enviam e o resultado de cada disparo.</p>
        </div>
        {active.length > 0 && (
          <Link href="/email/novo" className="btn-solid">
            Novo disparo
          </Link>
        )}
      </header>

      <div className="stack" style={{ gap: 8, marginBottom: 16 }}>
        {fresh && (
          <p className="note note-ok" role="status">
            Disparo &ldquo;{fresh.name}&rdquo; criado com {fresh.people} {fresh.people === 1 ? "pessoa" : "pessoas"} na fila.
            {fresh.people === 0 && (
              <>
                {" "}
                <Link href={`/contacts?aba=planilha&campaign=${fresh.id}`}>Importe a planilha</Link> para colocar pessoas nele.
              </>
            )}
          </p>
        )}
        {active.length === 0 && <p className="note note-warn">Nenhuma caixa de envio ativa: conecte uma abaixo para poder disparar.</p>}
        {settings.automationPaused && <p className="note note-warn">O assistente está pausado: nenhum e-mail sai até você ligar o assistente na tela Hoje.</p>}
        {settings.approvalMode && (
          <p className="note">
            Aprovação ligada: cada e-mail espera o seu OK em <Link href="/approvals">Aprovações</Link> antes de sair.
          </p>
        )}
      </div>

      <section aria-labelledby="h-disparos" style={{ marginBottom: 28 }}>
        <h2 className="h2" id="h-disparos">
          Disparos
        </h2>
        {blasts.length === 0 ? (
          <p className="empty">Nenhum disparo ainda. Cada disparo é uma lista de pessoas que recebe um primeiro e-mail e, sem resposta, as retomadas que você definir.</p>
        ) : (
          <div className="table-wrap">
            <table className="tbl" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th>Disparo</th>
                  <th>Pessoas</th>
                  <th>Na fila</th>
                  <th>Enviados</th>
                  <th>Abriram</th>
                  <th>Responderam</th>
                  <th>Pediram para sair</th>
                </tr>
              </thead>
              <tbody>
                {blasts.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <Link href={`/campaigns/${b.id}`} className="tbl-person">
                        <span className="n">{b.name}</span>
                        <small>
                          {CAMPAIGN_STATUS_LABEL[b.status]} · desde {b.since}
                        </small>
                      </Link>
                    </td>
                    <td>{b.people}</td>
                    <td>{b.queued}</td>
                    <td>{b.email.sent}</td>
                    <td>{b.email.opened}</td>
                    <td>{b.email.replied}</td>
                    <td>{b.email.optedOut}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {blasts.length > 0 && (
          <p className="small muted" style={{ marginTop: 8 }}>
            Conta pessoas, uma vez cada. O primeiro e-mail sai sem rastreio (só texto, para não cair no spam); a abertura é medida a partir da primeira retomada. Quem responde aparece em Conversas.
          </p>
        )}
      </section>

      <section aria-labelledby="h-caixas">
        <h2 className="h2" id="h-caixas">
          Caixas de envio
        </h2>
        {boxes.length > 0 && (
          <div className="table-wrap">
            <table className="tbl" style={{ minWidth: 640 }}>
              <thead>
                <tr>
                  <th>Caixa</th>
                  <th>Hoje</th>
                  <th>Limite diário</th>
                  <th>Aquecimento (7 dias)</th>
                </tr>
              </thead>
              <tbody>
                {boxes.map((b) => {
                  const w = warmup.mailboxes.find((m) => m.id === b.id)?.stats;
                  const daysLeft = Math.max(0, rampDays(b.dailyLimit) - b.sendDays);
                  return (
                    <tr key={b.id}>
                      <td>
                        <span className="tbl-person">
                          <span className="n">{b.address}</span>
                          <small>
                            {BOX_STATUS[b.status]}
                            {b.lastError ? " · com problema de conexão" : ""}
                          </small>
                        </span>
                      </td>
                      <td>
                        {sentToday.get(b.id) ?? 0} de {b.limitToday}
                      </td>
                      <td>{daysLeft > 0 ? `${b.limitToday} hoje; chega a ${b.dailyLimit} em ${daysLeft} ${daysLeft === 1 ? "dia" : "dias"} com envio` : `${b.dailyLimit} por dia`}</td>
                      <td>
                        {warmup.partners.length === 0
                          ? "Sem contas parceiras"
                          : w && w.sent > 0
                            ? `${w.sent} enviados · ${w.inSpam} caíram no spam (o sistema tirou) · ${w.replied} respondidos`
                            : "Ainda sem envios"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="stack" style={{ gap: 16, marginTop: 16 }}>
          <p className="hint">
            O limite de cada caixa começa em 5 e-mails por dia e sobe 1 a cada dia em que ela envia. O aquecimento manda alguns e-mails curtos por dia para contas parceiras, que tiram do spam e respondem, para os provedores confiarem na caixa.
          </p>
          <EmailHealthList boxes={health} />
          {active.length > 0 && <EmailChannelOptions enabled={settings.emailChannelEnabled} dailyLimit={settings.dailyEmailLimit} fallbackDays={settings.emailInviteFallbackDays} />}
          <AddMailboxForm />
        </div>
      </section>
    </main>
  );
}
