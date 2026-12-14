"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { requireSession } from "@/lib/session";
import { ownsCampaign } from "@/lib/ownership";
import { fillTemplate } from "@/lib/cadence";
import { instructionsFor } from "@/lib/campaigns";
import { generateFirstContact } from "@/lib/agent";
import { blastAudienceWhere, type BlastSource } from "@/lib/emailBlast";
import { saveCadence } from "../campaigns/[id]/cadence/actions";

export interface BlastInput {
  name: string;
  offer: string;
  source: BlastSource;
  // null = o assistente escreve o primeiro e-mail de cada pessoa a partir da oferta.
  first: string | null;
  steps: { day: number; text: string }[];
}

export interface BlastPreview {
  error?: string;
  count: number;
  sample?: { name: string; email: string };
  subject?: string;
  first?: string;
  steps?: { day: number; text: string }[];
  // Faltou dado para algum campo ([EMPRESA] sem empresa, por exemplo): a IA completa no envio.
  needsAi?: boolean;
}

async function checkSource(source: BlastSource): Promise<BlastSource> {
  if (source.kind === "campaign" && !(await ownsCampaign(source.campaignId))) return { kind: "none" };
  if (source.kind === "tag" && !source.tag.trim()) return { kind: "none" };
  return source;
}

async function sampleOf(source: BlastSource) {
  const where = blastAudienceWhere(source);
  if (!where) return { count: 0, sample: null };
  const [count, sample] = await Promise.all([prisma.lead.count({ where }), prisma.lead.findFirst({ where, orderBy: { createdAt: "asc" } })]);
  return { count, sample };
}

// Quantas pessoas recebem e como fica o texto para a primeira delas.
export async function previewBlast(input: BlastInput): Promise<BlastPreview> {
  await requireSession();
  const { count, sample } = await sampleOf(await checkSource(input.source));
  if (!sample) return { count };
  const fill = (t: string) => fillTemplate(t, sample);
  const first = input.first?.trim() ? fill(input.first) : null;
  const steps = input.steps.filter((s) => s.text.trim()).map((s) => ({ day: s.day, ...fill(s.text) }));
  return {
    count,
    sample: { name: [sample.firstName, sample.lastName].filter(Boolean).join(" ") || "(sem nome)", email: sample.email ?? "" },
    subject: `Tudo bem, ${sample.firstName ?? ""}?`.replace(" ?", "?"),
    first: first?.text,
    steps: steps.map(({ day, text }) => ({ day, text })),
    needsAi: Boolean((first && !first.complete) || steps.some((s) => !s.complete)),
  };
}

// Exemplo do primeiro e-mail escrito pelo assistente para a primeira pessoa da lista (uma chamada de IA).
export async function sampleAiEmail(input: BlastInput): Promise<{ text?: string; error?: string }> {
  await requireSession();
  if (!input.offer.trim()) return { error: "Escreva a oferta primeiro: é dela que o assistente parte." };
  const { sample } = await sampleOf(await checkSource(input.source));
  if (!sample) return { error: "Escolha primeiro quem recebe: preciso de uma pessoa da lista para o exemplo." };
  try {
    const settings = await prisma.settings.findUniqueOrThrow({ where: { id: "singleton" } });
    const base = await instructionsFor({ ...sample, campaignId: null }, settings, { task: "primeira mensagem (e-mail) de prospecção para quem ainda não conhece o corretor" });
    const offer = `Campanha "${input.name.trim() || "disparo"}" — o que o corretor quer oferecer e como abordar:\n${input.offer.trim()}`;
    const text = await generateFirstContact([base, offer].filter(Boolean).join("\n\n"), sample, "EMAIL", { cold: true });
    return { text };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Não consegui gerar o exemplo agora." };
  }
}

// Cria o disparo: campanha só de e-mail + cadência por e-mail + as pessoas na fila do primeiro contato.
export async function createBlast(input: BlastInput): Promise<{ error?: string }> {
  await requireSession();
  const name = input.name.trim().slice(0, 60);
  const offer = input.offer.trim().slice(0, 4000);
  const first = input.first?.trim() ?? "";
  if (!name) return { error: "Dê um nome ao disparo." };
  if (input.first === null && !offer) return { error: "Escreva a oferta: o assistente escreve o primeiro e-mail a partir dela." };
  if (input.first !== null && !first) return { error: "Escreva o primeiro e-mail ou deixe o assistente escrever." };
  if (/https?:\/\/|www\./i.test(first)) return { error: "Tire o link do primeiro e-mail: e-mail com link no primeiro contato cai mais no spam. Use as retomadas para o link." };
  const where = blastAudienceWhere(await checkSource(input.source));

  const campaign = await prisma.campaign.create({ data: { name, instructions: offer || null, description: "Disparo de e-mail", emailOnly: true } });
  const saved = await saveCadence(
    campaign.id,
    first,
    input.steps.filter((s) => s.text.trim()).map((s) => ({ day: s.day, channel: "EMAIL" as const, text: s.text, notify: false })),
  );
  if (saved.error) {
    await prisma.campaign.delete({ where: { id: campaign.id } });
    return { error: saved.error };
  }
  if (where) await prisma.lead.updateMany({ where, data: { campaignId: campaign.id, firstContactChannel: "EMAIL" } });
  revalidatePath("/", "layout");
  // Sem lista escolhida: vai direto para a importação da planilha, com o disparo já marcado.
  redirect(where ? `/email?disparo=${campaign.id}` : `/contacts?aba=planilha&campaign=${campaign.id}`);
}
