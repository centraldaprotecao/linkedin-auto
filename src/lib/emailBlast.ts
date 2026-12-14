import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { channelNumbers, type ChannelNumbers } from "@/lib/campaignStats";

// Disparo de e-mail (área E-mail): por baixo é uma campanha só de e-mail (Campaign.emailOnly),
// com a cadência de texto fixo e o primeiro contato por e-mail do motor de campanhas.

export type BlastSource = { kind: "tag"; tag: string } | { kind: "campaign"; campaignId: string } | { kind: "none" };

// Quem pode entrar num disparo: tem e-mail que não voltou, nunca recebeu mensagem, não pediu
// para sair, não está esperando outro primeiro contato e não está em conversa com outra IA.
export function blastAudienceWhere(source: BlastSource): Prisma.LeadWhereInput | null {
  if (source.kind === "none") return null;
  const base: Prisma.LeadWhereInput = {
    status: "NEW",
    email: { not: null },
    emailBouncedAt: null,
    doNotContact: false,
    otherAiActive: false,
    firstContactChannel: null,
    messages: { none: {} },
    NOT: { blockedChannels: { has: "EMAIL" } },
  };
  return source.kind === "tag" ? { ...base, tags: { has: source.tag } } : { ...base, campaignId: source.campaignId };
}

// Etiquetas em uso, para escolher quem recebe (a consulta já vem filtrada pelo cliente da sessão).
export async function knownTags(): Promise<string[]> {
  const rows = await prisma.lead.findMany({ where: { tags: { isEmpty: false } }, select: { tags: true } });
  return [...new Set(rows.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b, "pt-BR"));
}

export interface BlastRow {
  id: string;
  name: string;
  status: "ACTIVE" | "PAUSED" | "FINISHED";
  since: string;
  people: number;
  queued: number;
  email: ChannelNumbers["email"];
}

// Disparos com os números de cada um: quantas pessoas, quantas ainda na fila e o que aconteceu por e-mail.
export async function listBlasts(): Promise<BlastRow[]> {
  const campaigns = await prisma.campaign.findMany({
    where: { emailOnly: true },
    orderBy: { createdAt: "desc" },
    include: {
      leads: {
        select: {
          linkedinConnected: true,
          invitedAt: true,
          phone: true,
          doNotContact: true,
          firstContactChannel: true,
          messages: { select: { sender: true, channel: true, openCount: true } },
        },
      },
    },
  });
  return campaigns.map((c) => ({
    id: c.id,
    name: c.name,
    status: c.status,
    since: c.createdAt.toLocaleDateString("pt-BR", { day: "numeric", month: "short", timeZone: "America/Sao_Paulo" }),
    people: c.leads.length,
    queued: c.leads.filter((l) => l.firstContactChannel === "EMAIL" && l.messages.length === 0 && !l.doNotContact).length,
    email: channelNumbers(c.leads).email,
  }));
}
