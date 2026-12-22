import Link from "next/link";
import { elevenUsage, voiceNotice } from "@/lib/voice/usage";
import { prisma } from "@/lib/prisma";
import { clockTime, todayLabel } from "@/lib/format";
import { getConversationItems } from "@/lib/conversations";
import { loadApprovalItems } from "@/lib/approvalItems";
import { MobileHeader } from "@/components/MobileHeader";
import { Avatar } from "@/components/Avatar";
import { ChannelBadge, type ChannelKey } from "@/components/ChannelBadge";
import { IconAlert, IconArrowRight, IconChevronRight } from "@/components/Icons";
import { dailyReport } from "@/lib/dailyReport";
import { startOfLocalDay } from "@/lib/schedule";
import { deskcommConfigOf } from "@/lib/deskcomm";
import { emailEnabled } from "@/lib/email";
import { emailsSentToday, messagesSentToday, whatsappSentToday } from "@/lib/limits";
import { emailLeftToday } from "@/lib/mailboxes";
import { remainingDailyInviteQuota } from "@/lib/prospect";
import { ApprovalCard } from "./approvals/ApprovalCard";
import { AutomationBar } from "./AutomationBar";
import { linkedinDataCount } from "./settings/actions";
import { dealBoard } from "@/lib/dealStats";
import { getHotLeads } from "@/lib/hotLeads";
import { syncAlerts } from "@/lib/syncReport";
import { startOfDaySP } from "@/lib/mailboxPolicy";
import { TaskDoneButton } from "./TaskDoneButton";
import { daysUntil, renewalISO, renewalWhen, todayISO } from "@/lib/renewal";
import { formatBRL } from "@/lib/deal";

export const dynamic = "force-dynamic";

const TZ = "America/Sao_Paulo";

// Número do painel de partidas: um quadrinho por algarismo.
function Flaps({ value }: { value: number }) {
  return (
    <span className="flaps" aria-label={String(value)}>
      {String(value).split("").map((d, i) => (
        <span key={i} className="flap" aria-hidden="true">
          {d}
        </span>
      ))}
    </span>
  );
}

function fullName(c: { firstName: string | null; lastName: string | null }) {
  return [c.firstName, c.lastName].filter(Boolean).join(" ") || "Contato";
}

// Períodos do painel de números. Sem escolha, mostra a última semana.
const PERIODS = [
  { key: "hoje", label: "Hoje", note: "Hoje desde 0h" },
  { key: "7d", label: "7 dias", note: "Últimos 7 dias" },
  { key: "30d", label: "30 dias", note: "Últimos 30 dias" },
  { key: "tudo", label: "Tudo", note: "Desde o início" },
] as const;
type PeriodKey = (typeof PERIODS)[number]["key"];

function sinceOf(period: PeriodKey, now: Date): Date | null {
  if (period === "hoje") return startOfLocalDay(now);
  if (period === "tudo") return null;
  return new Date(now.getTime() - (period === "7d" ? 7 : 30) * 86_400_000);
}

// Números do painel no período. Oportunidades e reuniões marcadas vêm do histórico de etapas (LeadStageEvent):
// contam quando a coisa aconteceu, não quando a ficha foi mexida por último. "Já aconteceram" são as reuniões
// cuja data caiu no período e já passou.
async function boardNumbers(since: Date | null, now: Date) {
  const at = since ? { gte: since } : undefined;
  const outbound = { some: { sender: { in: ["AGENT" as const, "HUMAN" as const] }, createdAt: at } };
  const [contacted, replied, qualified, meetings, held, sent, invites] = await Promise.all([
    prisma.lead.count({ where: { messages: outbound } }),
    prisma.lead.count({ where: { AND: [{ messages: outbound }, { messages: { some: { sender: "LEAD", createdAt: at } } }] } }),
    prisma.lead.count({ where: { stageEvents: { some: { kind: "STATUS", toValue: { in: ["QUALIFIED", "MEETING_SCHEDULED"] }, createdAt: at } } } }),
    prisma.lead.count({ where: { stageEvents: { some: { kind: "MEETING", createdAt: at } } } }),
    prisma.lead.count({ where: { meetingAt: { ...(since ? { gte: since } : {}), lt: now } } }),
    prisma.message.count({ where: { sender: { in: ["AGENT", "HUMAN"] }, createdAt: at } }),
    prisma.lead.count({ where: { invitedAt: at ?? { not: null } } }),
  ]);
  return { contacted, replied, qualified, meetings, held, sent, invites };
}

// Tela Hoje: o que precisa de você (aprovar, responder, consertar), o painel de números e como o dia está indo.
export default async function TodayPage({ searchParams }: PageProps<"/">) {
  const now = new Date();
  const raw = (await searchParams).periodo;
  const period = PERIODS.find((p) => p.key === raw) ?? PERIODS[1];
  const renewalWhere = { doNotContact: false, renewalAt: { gte: new Date(startOfDaySP(now).getTime() - 30 * 86_400_000), lt: new Date(startOfDaySP(now).getTime() + 61 * 86_400_000) } };
  const [settings, waitingYou, peopleCount, drafts, report, nums, nextMeeting, emailOn, invitesLeft, liSent, emSent, waSent, deals, hot, dueTasks, renewals, renewalsTotal] = await Promise.all([
    prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } }),
    getConversationItems({ status: "NEEDS_HUMAN" }),
    prisma.lead.count(),
    loadApprovalItems({ status: "PENDING" }),
    dailyReport(),
    boardNumbers(sinceOf(period.key, now), now),
    prisma.lead.findFirst({ where: { meetingAt: { gte: now } }, orderBy: { meetingAt: "asc" }, select: { id: true, firstName: true, lastName: true, jobTitle: true, meetingAt: true, meetingLink: true } }),
    emailEnabled(),
    remainingDailyInviteQuota(),
    messagesSentToday(),
    emailsSentToday(),
    whatsappSentToday(),
    dealBoard(sinceOf(period.key, now)),
    getHotLeads(3, now),
    // Lembretes que vencem hoje ou já venceram (os sem data só aparecem na ficha).
    prisma.leadTask.findMany({
      where: { doneAt: null, dueAt: { lt: new Date(startOfDaySP(now).getTime() + 86_400_000) } },
      orderBy: { dueAt: "asc" },
      take: 10,
      include: { lead: { select: { id: true, firstName: true, lastName: true, avatarUrl: true } } },
    }),
    // Renovações da carteira: vencidas há até 30 dias e as dos próximos 60.
    prisma.lead.findMany({
      where: renewalWhere,
      orderBy: { renewalAt: "asc" },
      take: 8,
      select: { id: true, firstName: true, lastName: true, avatarUrl: true, renewalAt: true, renewalNote: true },
    }),
    prisma.lead.count({ where: renewalWhere }),
  ]);

  const linkedinOk = Boolean(settings.linkedinIdentityId) && !settings.linkedinNeedsReconnect;
  // O assistente pode rodar só com WhatsApp: o botão de ligar não pode depender do LinkedIn.
  const whatsappOk = Boolean(deskcommConfigOf(settings));
  // Qualquer canal serve para começar: o e-mail funciona sozinho, sem LinkedIn nem WhatsApp.
  const channelOk = linkedinOk || whatsappOk || emailOn;
  const [leftover, emailLeft, voiceUse] = await Promise.all([settings.linkedinIdentityId ? 0 : linkedinDataCount(), emailOn ? emailLeftToday(settings) : 0, elevenUsage()]);
  const voiceAlert = voiceNotice(voiceUse, settings.assistantName?.trim() ? `a ${settings.assistantName.trim()}` : "a assistente");
  const sentToday = report.sent.LINKEDIN + report.sent.EMAIL + report.sent.WHATSAPP;

  const steps = [
    { done: Boolean(settings.ownerName?.trim()), label: "Cadastrar o seu nome (o assistente se apresenta com ele)", href: "/settings" },
    { done: channelOk, label: "Conectar um canal (LinkedIn, WhatsApp ou e-mail)", href: "/settings#canais" },
    { done: Boolean(settings.targetAudience?.trim()), label: "Dizer quem você quer alcançar", href: "/assistente#alcance" },
    { done: peopleCount > 0, label: "Adicionar as primeiras pessoas", href: "/contacts" },
  ];
  const pending = steps.filter((s) => !s.done);

  // Quem espera há mais tempo vem primeiro: uma oportunidade antiga não pode sumir no meio das novas.
  const needYou = waitingYou.sort((a, b) => a.whenTs - b.whenTs);
  const waitTag = (ts: number) => {
    const hours = (now.getTime() - ts) / 3_600_000;
    return hours >= 24 ? { label: "Esperando há dias", cls: "tg-stop" } : hours >= 4 ? { label: "Esperando", cls: "tg-you" } : null;
  };
  const alerts = [
    settings.linkedinNeedsReconnect && { key: "li", title: "Seu LinkedIn saiu do ar", sub: whatsappOk || emailOn ? "o assistente segue pelos outros canais" : "o assistente parou de abordar", href: "/settings#linkedin", cta: "Reconectar", tag: "Parado" },
    leftover > 0 && { key: "old", title: `${leftover} ${leftover > 1 ? "conversas" : "conversa"} de um LinkedIn desconectado`, sub: "você decide se guarda ou apaga", href: "/settings#linkedin", cta: "Ver", tag: "Aviso" },
    ...syncAlerts(settings.syncReport, now, settings.lastRobotRunAt)
      // O LinkedIn desconectado já tem aviso próprio acima.
      .filter((s) => !(s.key === "sync-linkedin" && settings.linkedinNeedsReconnect))
      .map((s) => ({ ...s, href: "/settings#canais", cta: "Ver", tag: "Aviso" })),
    voiceAlert && { key: "voice", title: voiceAlert.title, sub: voiceAlert.sub, href: "/assistente#voz", cta: "Ver", tag: voiceAlert.level === "acabou" ? "Parado" : "Aviso" },
  ].filter((a): a is { key: string; title: string; sub: string; href: string; cta: string; tag: string } => Boolean(a));
  const waiting = alerts.length + needYou.length + dueTasks.length + drafts.length;

  const capacity = [
    linkedinOk && { key: "LINKEDIN" as ChannelKey, label: "Convites", used: settings.dailyInviteLimit - invitesLeft, limit: settings.dailyInviteLimit },
    linkedinOk && { key: "LINKEDIN" as ChannelKey, label: "LinkedIn", used: liSent, limit: settings.dailyMessageLimit },
    emailOn && { key: "EMAIL" as ChannelKey, label: "E-mail", used: emSent, limit: emSent + emailLeft },
    whatsappOk && { key: "WHATSAPP" as ChannelKey, label: "WhatsApp", used: waSent, limit: settings.dailyWhatsappLimit },
  ].filter((c): c is { key: ChannelKey; label: string; used: number; limit: number } => Boolean(c));

  const rate = nums.contacted ? Math.min(100, Math.round((nums.replied / nums.contacted) * 100)) : 0;
  const board = [
    { label: "Contatados", value: nums.contacted, note: <><b>+{nums.invites}</b> convites</> },
    { label: "Responderam", value: nums.replied, note: <><b>{rate}%</b> de resposta</> },
    { label: "Oportunidades", value: nums.qualified, note: "mostraram interesse", hot: true },
    { label: "Reuniões", value: nums.meetings, note: <><b>{nums.held}</b> já aconteceram</> },
    { label: "Mensagens", value: nums.sent, note: "enviadas" },
  ];

  const meetDay = nextMeeting?.meetingAt;

  return (
    <main className="page page-wide" style={{ "--c": "var(--a-hoje)" } as React.CSSProperties}>
      <MobileHeader />

      <header className="area-head">
        <div className="grow">
          <h1 className="area-title">
            <i className="area-sq" aria-hidden="true" />
            Hoje
          </h1>
          <p className="area-sub">{todayLabel()}. O que precisa de você e como estão os números.</p>
        </div>
        <AutomationBar
          paused={settings.automationPaused}
          connected={channelOk}
          hasName={Boolean(settings.ownerName?.trim())}
          today={`${sentToday} mensage${sentToday !== 1 ? "ns enviadas" : "m enviada"} hoje`}
        />
      </header>

      {pending.length > 0 && (
        <details className="setup">
          <summary>
            <span className="setup-bar" aria-hidden="true">
              <i style={{ width: `${((steps.length - pending.length) / steps.length) * 100}%` }} />
            </span>
            Para começar: {pending.length === 1 ? "falta 1 passo" : `faltam ${pending.length} passos`}
            <IconChevronRight size={16} />
          </summary>
          <ol className="checklist">
            {steps.map((s) => (
              <li key={s.label} className={s.done ? "ok" : undefined}>
                <Link href={s.href}>{s.label}</Link>
              </li>
            ))}
          </ol>
        </details>
      )}

      <section className="board" aria-label="Números">
        {board.map((b) => (
          <div key={b.label} className={`board-col${b.hot ? " hot" : ""}`}>
            <span className="board-lbl">{b.label}</span>
            <Flaps value={b.value} />
            <span className="board-note">{b.note}</span>
          </div>
        ))}
        <div className="board-foot">
          <nav className="board-periods" aria-label="Período dos números">
            {PERIODS.map((p) => (
              <Link key={p.key} href={p.key === "7d" ? "/" : `/?periodo=${p.key}`} aria-current={p.key === period.key ? "true" : undefined} scroll={false}>
                {p.label}
              </Link>
            ))}
          </nav>
          <span>
            {period.note} · atualizado às {clockTime(now)}
          </span>
        </div>
      </section>

      <div className="split">
        <section aria-labelledby="h-wait">
          <h2 className="h2" id="h-wait">
            Aguardando você {waiting > 0 && <span className="count">{waiting}</span>}
          </h2>
          {waiting === 0 ? (
            <p className="done-note">Nada esperando por você agora. O assistente segue trabalhando.</p>
          ) : (
            <div className="queue">
              {alerts.map((a) => (
                <article key={a.key} className="q">
                  <span className="q-ico stop" aria-hidden="true">
                    <IconAlert size={20} />
                  </span>
                  <div className="q-body">
                    <p className="q-title">
                      {a.title} <span>· {a.sub}</span>
                    </p>
                    <div className="q-act">
                      <Link href={a.href} className="btn-solid">
                        {a.cta}
                      </Link>
                    </div>
                    <p className="q-meta">
                      <span className={`tg ${a.tag === "Parado" ? "tg-stop" : "tg-you"}`}>{a.tag}</span>
                    </p>
                  </div>
                </article>
              ))}
              {needYou.map((c) => (
                <article key={c.id} className="q">
                  <Avatar firstName={c.firstName} lastName={c.lastName} photoUrl={c.avatarUrl} channel={c.channel} size={44} />
                  <div className="q-body">
                    <p className="q-title">
                      {fullName(c)} <span>· {c.needsHumanReason ?? "o assistente passou a conversa para você"}</span>
                    </p>
                    <div className="q-act">
                      <Link href={`/leads/${c.id}`} className="btn-solid">
                        Abrir conversa
                      </Link>
                    </div>
                    <p className="q-meta">
                      <span className="tg tg-blue">Sua vez</span>
                      {waitTag(c.whenTs) && <span className={`tg ${waitTag(c.whenTs)!.cls}`}>{waitTag(c.whenTs)!.label}</span>}
                      {c.when}
                      {c.assigneeName && <> · com {c.assigneeName}</>}
                    </p>
                  </div>
                </article>
              ))}
              {dueTasks.map((t) => {
                const days = Math.floor((startOfDaySP(now).getTime() - startOfDaySP(t.dueAt!).getTime()) / 86_400_000);
                return (
                  <article key={t.id} className="q">
                    <Avatar firstName={t.lead.firstName} lastName={t.lead.lastName} photoUrl={t.lead.avatarUrl} size={44} />
                    <div className="q-body">
                      <p className="q-title">
                        {t.title} <span>· {fullName(t.lead)}</span>
                      </p>
                      <div className="q-act">
                        <Link href={`/leads/${t.lead.id}`} className="btn-solid">
                          Abrir conversa
                        </Link>
                        <TaskDoneButton taskId={t.id} />
                      </div>
                      <p className="q-meta">
                        <span className={`tg ${days > 0 ? "tg-stop" : "tg-you"}`}>Lembrete</span>
                        {days > 0 ? `atrasado há ${days} ${days === 1 ? "dia" : "dias"}` : "para hoje"}
                      </p>
                    </div>
                  </article>
                );
              })}
              {drafts.map((d) => (
                <ApprovalCard key={d.id} item={d} />
              ))}
            </div>
          )}

          {report.timeline.length > 0 && (
            <details className="log">
              <summary>
                <IconChevronRight size={16} />O que o assistente fez hoje ({report.timeline.length})
              </summary>
              <ol className="timeline">
                {report.timeline.slice(0, 30).map((t, i) => (
                  <li key={`${t.kind}-${t.leadId}-${i}`}>
                    <time>{clockTime(t.at)}</time>
                    <Link href={t.kind === "invite" && t.name.endsWith("pessoas") ? "/campaigns" : `/leads/${t.leadId}`}>
                      <b>{t.name}</b> {t.text}
                    </Link>
                  </li>
                ))}
              </ol>
            </details>
          )}
        </section>

        <aside className="side-col" aria-label="Resumo do dia">
          <section className="panel">
            <h2 className="panel-h">Próxima reunião</h2>
            {nextMeeting && meetDay ? (
              <Link href={`/leads/${nextMeeting.id}`} className="meet">
                <span className="cal-day" aria-hidden="true">
                  <b>{meetDay.toLocaleDateString("pt-BR", { weekday: "short", timeZone: TZ }).replace(".", "")}</b>
                  <span>{meetDay.toLocaleDateString("pt-BR", { day: "numeric", timeZone: TZ })}</span>
                </span>
                <span>
                  <b>{fullName(nextMeeting)}</b> · {clockTime(meetDay)}
                  {nextMeeting.jobTitle && <small>{nextMeeting.jobTitle}</small>}
                </span>
              </Link>
            ) : (
              <p className="muted small">Nenhuma reunião marcada.</p>
            )}
          </section>

          {(deals.total.proposals > 0 || deals.total.won > 0 || deals.total.lost > 0) && (
            <section className="panel">
              <h2 className="panel-h">Resultado das reuniões</h2>
              <p className="small">
                <b>{deals.total.proposals}</b> {deals.total.proposals === 1 ? "proposta" : "propostas"} · <b>{deals.total.won}</b> {deals.total.won === 1 ? "venda" : "vendas"}
                {deals.total.wonCents > 0 && <> ({formatBRL(deals.total.wonCents)})</>} · <b>{deals.total.lost}</b> {deals.total.lost === 1 ? "perdida" : "perdidas"}
              </p>
              {deals.byCampaign.length > 1 && (
                <ul className="hot">
                  {deals.byCampaign.slice(0, 5).map((r) => (
                    <li key={r.campaign}>
                      <span className="grow">
                        {r.campaign}
                        <small>
                          {r.proposals} {r.proposals === 1 ? "proposta" : "propostas"} · {r.won} {r.won === 1 ? "venda" : "vendas"}
                          {r.wonCents > 0 && ` · ${formatBRL(r.wonCents)}`}
                        </small>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}

          {renewals.length > 0 && (
            <section className="panel">
              <h2 className="panel-h">Renovações{renewalsTotal > renewals.length ? ` (${renewalsTotal})` : ""}</h2>
              <ul className="hot">
                {renewals.map((c) => {
                  const days = daysUntil(renewalISO(c.renewalAt!), todayISO(now));
                  return (
                    <li key={c.id}>
                      <Link href={`/leads/${c.id}`}>
                        <Avatar firstName={c.firstName} lastName={c.lastName} photoUrl={c.avatarUrl} size={32} />
                        <span className="grow">
                          {fullName(c)}
                          <small>
                            {renewalWhen(days)}
                            {c.renewalNote && ` · ${c.renewalNote}`}
                          </small>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
              {renewalsTotal > renewals.length && <p className="muted small">Mostrando as 8 mais próximas.</p>}
            </section>
          )}

          {hot.length > 0 && (
            <section className="panel">
              <h2 className="panel-h">Mais quentes</h2>
              <ul className="hot">
                {hot.map((c) => (
                  <li key={c.id}>
                    <Link href={`/leads/${c.id}`}>
                      <Avatar firstName={c.firstName} lastName={c.lastName} photoUrl={c.avatarUrl} size={32} />
                      <span className="grow">
                        {fullName(c)}
                        <small>{c.signals.slice(0, 3).map((s) => s.label).join(" · ")}</small>
                        {c.signals.find((s) => s.quote && s.key !== "decider") && <small>&ldquo;{c.signals.find((s) => s.quote && s.key !== "decider")!.quote}&rdquo;</small>}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {capacity.length > 0 && (
            <section className="panel">
              <h2 className="panel-h">Quanto ainda cabe hoje</h2>
              {capacity.map((c) => (
                <div key={c.label} className="cap-row">
                  <span className="row" style={{ gap: 6 }}>
                    <ChannelBadge channel={c.key} size={16} />
                    {c.label}
                  </span>
                  <span className={`tape${c.used >= c.limit ? " full" : ""}`} aria-hidden="true">
                    <i style={{ width: `${c.limit ? Math.min(100, (c.used / c.limit) * 100) : 0}%` }} />
                  </span>
                  <small>
                    {c.used}/{c.limit}
                  </small>
                </div>
              ))}
              <Link href="/contacts" className="link-arrow">
                Adicionar pessoas <IconArrowRight size={16} />
              </Link>
            </section>
          )}

          <p className="cap-note">
            <Link href="/assistente#aprovacao">{settings.approvalMode ? "Aprovação ligada: nada sai sem o seu OK." : "Aprovação desligada."} Ajustar</Link>
          </p>
        </aside>
      </div>
    </main>
  );
}
