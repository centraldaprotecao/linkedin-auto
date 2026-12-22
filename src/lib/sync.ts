import type { Lead, MessageSender } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { markNeedsHuman } from "@/lib/handoff";
import { extractThreadMessages, getIdentity, PLACEHOLDER_IDENTITY_NAME, renameIdentity, threadUrl, type EdgesConversation, type EdgesThreadMessage } from "@/lib/edges";
import { syncLeadFromConversation } from "@/lib/leads";
import { captureContactsSafely } from "@/lib/contactCapture";

// Mensagem já normalizada, pronta pra comparar com o banco.
export interface SyncedMessage {
  messageId: string;
  content: string;
  deliveredAt: Date;
  fromLead: boolean;
  // Veio com arquivo (ex.: a apólice atual). A IA não abre anexos.
  hasAttachment?: boolean;
}

export interface ConversationSyncResult {
  lead: Lead;
  // Mensagens gravadas nesta rodada, em ordem.
  saved: SyncedMessage[];
  // A mensagem mais recente da conversa é nova e é do lead: o agente deve responder.
  shouldRespond: boolean;
  // Histórico completo indisponível; só a última mensagem foi considerada.
  usedFallback: boolean;
}

// Mensagem que nós mesmos enviamos (agente ou corretor pelo painel) já está no
// banco, mas o ID que a edges.run devolve no envio pode não ser igual ao do
// histórico. Mesmo conteúdo, perto do mesmo horário = é a mesma mensagem.
const SAME_MESSAGE_WINDOW_MS = 10 * 60 * 1000;

function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
}

// Descobre quem é o lead entre os remetentes da conversa. O ID de perfil do
// remetente é o critério confiável; o nome serve só pra aprender esse ID na
// primeira vez (e como último recurso, se o ID não vier).
export function classifySenders(
  messages: EdgesThreadMessage[],
  conv: Pick<EdgesConversation, "first_name" | "last_name">,
  knownLeadProfileId: string | null,
): { isFromLead: (m: EdgesThreadMessage) => boolean; leadProfileId: string | null } {
  const byName = (m: EdgesThreadMessage) => sameName(m.first_name, conv.first_name) && sameName(m.last_name, conv.last_name);

  let leadProfileId = knownLeadProfileId;
  if (!leadProfileId) {
    const ids = new Set(messages.filter(byName).map((m) => m.linkedin_profile_id).filter((id) => id != null));
    // Só aprende se não houver ambiguidade (ex.: corretor e lead com o mesmo nome).
    if (ids.size === 1) leadProfileId = String([...ids][0]);
  }

  const isFromLead = (m: EdgesThreadMessage) =>
    leadProfileId && m.linkedin_profile_id != null ? String(m.linkedin_profile_id) === leadProfileId : byName(m);

  return { isFromLead, leadProfileId };
}

export function toSyncedMessages(messages: EdgesThreadMessage[], isFromLead: (m: EdgesThreadMessage) => boolean): SyncedMessage[] {
  return [...messages]
    .sort((a, b) => new Date(a.delivered_at).getTime() - new Date(b.delivered_at).getTime() || a.position - b.position)
    .map((m) => ({
      messageId: m.message_id,
      content: m.content?.trim() || (m.attachments?.length ? "📎 Anexo" : ""),
      deliveredAt: new Date(m.delivered_at),
      fromLead: isFromLead(m),
      hasAttachment: Boolean(m.attachments?.length),
    }));
}

// Grava o que ainda não está no banco e devolve só o que foi gravado.
export async function saveNewMessages(lead: Lead, messages: SyncedMessage[]): Promise<SyncedMessage[]> {
  const existing = await prisma.message.findMany({
    where: { leadId: lead.id },
    select: { linkedinMessageId: true, content: true, sender: true, deliveredAt: true },
  });
  const knownIds = new Set(existing.map((m) => m.linkedinMessageId).filter(Boolean));
  const ours = existing.filter((m) => m.sender !== "LEAD");

  const saved: SyncedMessage[] = [];
  for (const m of messages) {
    if (knownIds.has(m.messageId)) continue;

    if (!m.fromLead) {
      const alreadyRecorded = ours.some(
        (o) =>
          o.content.trim() === m.content.trim() &&
          Math.abs(o.deliveredAt.getTime() - m.deliveredAt.getTime()) <= SAME_MESSAGE_WINDOW_MS,
      );
      if (alreadyRecorded) continue;
    }

    // Saída que não passou pelo painel foi o corretor escrevendo direto no LinkedIn.
    const sender: MessageSender = m.fromLead ? "LEAD" : "HUMAN";
    await prisma.message.create({
      data: {
        leadId: lead.id,
        sender,
        content: m.content,
        linkedinMessageId: m.messageId,
        deliveredAt: m.deliveredAt,
      },
    });
    knownIds.add(m.messageId);
    saved.push(m);
    if (m.fromLead) await captureContactsSafely(lead.id, m.content);
  }
  return saved;
}

// Ajustes mostra o nome da identidade no Edges; ela nasce "Cliente". A primeira mensagem do dono da conta numa
// conversa diz de quem é o LinkedIn conectado: renomeia uma vez (grátis) e não repete nesta instância.
const namedIdentities = new Set<string>();
async function nameIdentityAfterOwner(identityId: string, ownerName: string) {
  if (namedIdentities.has(identityId)) return;
  namedIdentities.add(identityId);
  try {
    const identity = await getIdentity(identityId);
    if (identity.name === PLACEHOLDER_IDENTITY_NAME) await renameIdentity(identityId, ownerName);
  } catch (err) {
    namedIdentities.delete(identityId);
    console.error("Não foi possível pôr o nome do dono na identidade do LinkedIn", err);
  }
}

// Das conversas listadas, só as que têm algo a gravar: mensagem que ainda não está no banco, conversa
// sem contato ligado a ela, ou nome/cargo que mudou. Duas consultas para a lista inteira, em vez de
// três ou mais por conversa; e o contato sem novidade não é regravado (a data de alteração dele volta
// a dizer quando algo mudou de verdade).
export async function conversationsToSync(convs: EdgesConversation[]): Promise<EdgesConversation[]> {
  if (convs.length === 0) return [];
  const [leads, messages] = await Promise.all([
    prisma.lead.findMany({
      where: { linkedinThreadId: { in: convs.map((c) => c.linkedin_thread_id) } },
      select: { linkedinThreadId: true, firstName: true, lastName: true, jobTitle: true },
    }),
    prisma.message.findMany({ where: { linkedinMessageId: { in: convs.map((c) => c.last_message.message_id) } }, select: { linkedinMessageId: true } }),
  ]);
  const byThread = new Map(leads.map((l) => [l.linkedinThreadId, l]));
  const known = new Set(messages.map((m) => m.linkedinMessageId));
  // Campo que não veio na listagem não conta como mudança (o update também o ignora).
  const same = (incoming: string | null | undefined, saved: string | null) => incoming === undefined || incoming === saved;
  return convs.filter((c) => {
    const lead = byThread.get(c.linkedin_thread_id);
    return !lead || !known.has(c.last_message.message_id) || !same(c.first_name, lead.firstName) || !same(c.last_name, lead.lastName) || !same(c.job_title, lead.jobTitle);
  });
}

// Sincroniza uma conversa: lead, histórico de mensagens e se o agente deve agir.
// O histórico completo só é buscado quando a última mensagem é nova — sem
// novidade, nenhuma chamada extra (e nenhum crédito extra) na edges.run.
export async function syncConversation(conv: EdgesConversation, identityId: string): Promise<ConversationSyncResult> {
  let lead = await syncLeadFromConversation(conv);

  const lastKnown = await prisma.message.findFirst({ where: { linkedinMessageId: conv.last_message.message_id } });
  if (lastKnown) return { lead, saved: [], shouldRespond: false, usedFallback: false };

  let messages: SyncedMessage[];
  let usedFallback = false;
  try {
    const history = await extractThreadMessages(identityId, threadUrl(conv));
    const { isFromLead, leadProfileId } = classifySenders(history, conv, lead.linkedinProfileId);
    if (leadProfileId && leadProfileId !== lead.linkedinProfileId) {
      lead = await prisma.lead.update({ where: { id: lead.id }, data: { linkedinProfileId: leadProfileId } });
    }
    messages = toSyncedMessages(history, isFromLead);
    const own = history.find((m) => !isFromLead(m) && m.first_name);
    if (own) await nameIdentityAfterOwner(identityId, `${own.first_name} ${own.last_name ?? ""}`.trim());
  } catch (err) {
    // Sem o histórico, cai no comportamento antigo (só a última mensagem) em vez
    // de deixar a conversa sem sincronizar.
    console.error("Histórico indisponível, usando só a última mensagem", conv.linkedin_thread_id, err);
    usedFallback = true;
    messages = [
      {
        messageId: conv.last_message.message_id,
        content: conv.last_message.content,
        deliveredAt: new Date(conv.last_message.delivered_at),
        fromLead: sameName(conv.last_message.first_name, conv.first_name),
      },
    ];
  }

  // A listagem pode ser mais recente que o histórico (mensagem chegou entre as
  // duas chamadas): garante que a última mensagem conhecida esteja incluída.
  if (!messages.some((m) => m.messageId === conv.last_message.message_id)) {
    messages.push({
      messageId: conv.last_message.message_id,
      content: conv.last_message.content,
      deliveredAt: new Date(conv.last_message.delivered_at),
      fromLead: sameName(conv.last_message.first_name, conv.first_name),
    });
  }

  const saved = await saveNewMessages(lead, messages);

  // O lead escreveu: a conversa é de verdade (inclusive se estava dado como
  // perdido e voltou) e a sequência de follow-up recomeça do zero.
  if (saved.some((m) => m.fromLead)) {
    const revived = lead.status === "INVITE_SENT" || lead.status === "WAITING_REPLY" || lead.status === "LOST";
    lead = await prisma.lead.update({
      where: { id: lead.id },
      data: { followUpsSent: 0, nextStep: null, nextStepAt: null, ...(revived ? { status: "CONVERSATION_OPEN" as const } : {}) },
    });
  }
  const latest = messages[messages.length - 1];
  // Anexo do lead: a IA não lê arquivo, e responder sem ver seria chute —
  // passa pro corretor. Baixar o anexo pela edges.run é ação paga (Standard).
  if (saved.some((m) => m.fromLead && m.hasAttachment)) {
    await markNeedsHuman(lead.id, "Enviou um anexo — abra a conversa no LinkedIn pra ver");
    lead = await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } });
    return { lead, saved, shouldRespond: false, usedFallback };
  }

  const shouldRespond = latest.fromLead && saved.some((m) => m.messageId === latest.messageId);

  return { lead, saved, shouldRespond, usedFallback };
}
