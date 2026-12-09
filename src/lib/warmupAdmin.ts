import { prisma } from "@/lib/prisma";
import { parseEmail } from "@/lib/contactFields";
import { seal } from "@/lib/secretBox";
import { testServers } from "@/lib/email";
import { detectServers, friendlyMailboxError } from "@/lib/mailProvider";
import { warmupStats, type WarmupStats } from "@/lib/warmupPolicy";

// Contas parceiras do aquecimento de UM cliente, para o backoffice (sem a senha).

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export interface WarmupView {
  partners: { id: string; address: string; lastCheckedAt: Date | null; lastError: string | null; stats: WarmupStats }[];
  mailboxes: { id: string; address: string; stats: WarmupStats }[];
}

export async function listWarmup(now = new Date()): Promise<WarmupView> {
  const since = new Date(now.getTime() - WEEK_MS);
  const [partners, boxes, rows] = await Promise.all([
    prisma.warmupPartner.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.mailbox.findMany({ where: { status: { not: "RETIRED" } }, orderBy: { createdAt: "asc" }, select: { id: true, address: true } }),
    prisma.warmupMessage.findMany({ where: { sentAt: { gte: since } }, select: { mailboxId: true, partnerId: true, foundAt: true, inSpam: true, repliedAt: true } }),
  ]);
  return {
    partners: partners.map((p) => ({ id: p.id, address: p.address, lastCheckedAt: p.lastCheckedAt, lastError: p.lastError, stats: warmupStats(rows.filter((r) => r.partnerId === p.id)) })),
    mailboxes: boxes.map((b) => ({ id: b.id, address: b.address, stats: warmupStats(rows.filter((r) => r.mailboxId === b.id)) })),
  };
}

// Cadastra uma conta parceira. Só guarda se conseguir enviar e ler com a senha informada.
export async function addPartner(data: { address?: string; password?: string }): Promise<{ error?: string }> {
  const e = parseEmail(String(data.address ?? ""));
  if ("error" in e) return { error: e.error };
  if (!e.email) return { error: "Informe o endereço da conta parceira." };
  if (!data.password) return { error: "Informe a senha de app da conta." };
  if (await prisma.mailbox.findFirst({ where: { address: e.email }, select: { id: true } })) return { error: "Esse endereço é uma caixa de envio deste cliente: a parceira precisa ser outra conta." };
  if (await prisma.warmupPartner.findFirst({ where: { address: e.email }, select: { id: true } })) return { error: "Essa conta parceira já está cadastrada." };
  const s = await detectServers(e.email);
  if (!s) return { error: "Não reconheci o provedor desse e-mail. Use uma conta Google (Gmail ou Google Workspace)." };
  const cfg = { address: e.email, password: data.password, smtp: { host: s.smtpHost, port: s.smtpPort, secure: s.smtpPort === 465 }, imap: { host: s.imapHost, port: s.imapPort, secure: s.imapPort === 993 } };
  const problem = await testServers(cfg);
  if (problem) return { error: friendlyMailboxError(problem, s) };
  await prisma.warmupPartner.create({
    data: { address: e.email, smtpHost: s.smtpHost, smtpPort: s.smtpPort, smtpSecure: cfg.smtp.secure, imapHost: s.imapHost, imapPort: s.imapPort, imapSecure: cfg.imap.secure, passwordEnc: seal(data.password) },
  });
  return {};
}

export async function removePartner(id: string): Promise<{ error?: string }> {
  const r = await prisma.warmupPartner.deleteMany({ where: { id } });
  return r.count ? {} : { error: "Conta parceira não encontrada." };
}
