import type { ImapFlow } from "imapflow";
import type { Mailbox, WarmupPartner } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { open } from "@/lib/secretBox";
import { composeMail, errMessage, fromName, imapClient, smtpTransport, type PasswordConfig } from "@/lib/email";
import { effectiveLimit, startOfDaySP } from "@/lib/mailboxPolicy";
import { mailboxConfig, sentTodayByMailbox, withSendDays } from "@/lib/mailboxes";
import { pickPartner, shouldReply, warmupEmail, warmupQuota, warmupReply, WARMUP_GIVE_UP_MS, WARMUP_REPLY_AFTER_MS } from "@/lib/warmupPolicy";

// Aquecimento feito pelo sistema (regras em warmupPolicy.ts). Roda a cada rodada do robô, mesmo com a
// automação pausada (não fala com contatos). Uma caixa ou parceira com problema não para as outras.

export const WARMUP_FOLDER = "Aquecimento";

export function partnerConfig(p: WarmupPartner): PasswordConfig {
  return {
    address: p.address,
    password: open(p.passwordEnc),
    smtp: { host: p.smtpHost, port: p.smtpPort, secure: p.smtpSecure },
    imap: { host: p.imapHost, port: p.imapPort, secure: p.imapSecure },
  };
}

export interface WarmupRound {
  sent: number;
  found: number;
  inSpam: number;
  replied: number;
  tidied: number;
  errors: string[];
}

export async function runWarmup(now = new Date()): Promise<WarmupRound> {
  const round: WarmupRound = { sent: 0, found: 0, inSpam: 0, replied: 0, tidied: 0, errors: [] };
  const partners = await prisma.warmupPartner.findMany({ orderBy: { createdAt: "asc" } });
  if (partners.length === 0) return round;
  await sendWarmups(partners, now, round);
  for (const p of partners) await tendPartner(p, now, round);
  await tidyMailboxes(round);
  return round;
}

// 1. Cada caixa ativa manda o que falta do dia para as parceiras.
async function sendWarmups(partners: WarmupPartner[], now: Date, round: WarmupRound) {
  const today = startOfDaySP(now);
  const [boxes, real, warmByBox, warmByPartner] = await Promise.all([
    prisma.mailbox.findMany({ where: { status: "ACTIVE" } }).then((rows) => withSendDays(rows, now)),
    sentTodayByMailbox(now),
    prisma.warmupMessage.groupBy({ by: ["mailboxId"], where: { sentAt: { gte: today } }, _count: { _all: true } }),
    prisma.warmupMessage.groupBy({ by: ["partnerId"], where: { sentAt: { gte: today } }, _count: { _all: true } }),
  ]);
  const warmToday = new Map(warmByBox.map((r) => [r.mailboxId, r._count._all]));
  const received = new Map(warmByPartner.map((r) => [r.partnerId ?? "", r._count._all]));
  const defaultName = await fromName();
  for (const mb of boxes) {
    const quota = warmupQuota(effectiveLimit(mb), real.get(mb.id) ?? 0, warmToday.get(mb.id) ?? 0);
    // A caixa nunca manda para ela mesma.
    const targets = partners.filter((p) => p.address.toLowerCase() !== mb.address.toLowerCase());
    if (quota === 0 || targets.length === 0) continue;
    const transport = smtpTransport(mailboxConfig(mb));
    try {
      for (let i = 0; i < quota; i++) {
        const p = pickPartner(targets, received)!;
        const { subject, text } = warmupEmail();
        const info = await transport.sendMail(composeMail({ to: p.address, subject, text, simple: true }, mb.address, mb.displayName?.trim() || defaultName));
        await prisma.warmupMessage.create({ data: { mailboxId: mb.id, partnerId: p.id, subject, emailMessageId: info.messageId } });
        received.set(p.id, (received.get(p.id) ?? 0) + 1);
        round.sent++;
      }
    } catch (err) {
      round.errors.push(`${mb.address}: ${errMessage(err)}`);
    } finally {
      transport.close();
    }
  }
}

async function findByMessageId(client: ImapFlow, box: string, messageId: string): Promise<number | null> {
  const lock = await client.getMailboxLock(box);
  try {
    const uids = await client.search({ header: { "message-id": messageId } }, { uid: true });
    return uids && uids.length ? uids[0] : null;
  } finally {
    lock.release();
  }
}

// 2. Na parceira: acha o e-mail, tira do spam, marca como lido e com estrela; depois responde parte deles.
async function tendPartner(p: WarmupPartner, now: Date, round: WarmupRound) {
  const since = new Date(now.getTime() - WARMUP_GIVE_UP_MS);
  const [pending, answered] = await Promise.all([
    prisma.warmupMessage.findMany({ where: { partnerId: p.id, foundAt: null, sentAt: { gte: since } } }),
    prisma.warmupMessage.findMany({
      where: { partnerId: p.id, repliedAt: null, foundAt: { not: null, lte: new Date(now.getTime() - WARMUP_REPLY_AFTER_MS) }, sentAt: { gte: since } },
      include: { mailbox: { select: { address: true } } },
    }),
  ]);
  const toReply = answered.filter((m) => shouldReply(m.id));
  if (pending.length === 0 && toReply.length === 0) return;
  const cfg = partnerConfig(p);
  const client = imapClient(cfg);
  try {
    if (pending.length) {
      await client.connect();
      const junk = (await client.list()).find((b) => b.specialUse === "\\Junk")?.path;
      for (const m of pending) {
        let spam = false;
        let uid = await findByMessageId(client, "INBOX", m.emailMessageId);
        if (!uid && junk) {
          const inJunk = await findByMessageId(client, junk, m.emailMessageId);
          if (inJunk) {
            const lock = await client.getMailboxLock(junk);
            try {
              await client.messageMove(String(inJunk), "INBOX", { uid: true });
            } finally {
              lock.release();
            }
            spam = true;
            uid = await findByMessageId(client, "INBOX", m.emailMessageId);
          }
        }
        if (!uid) continue; // ainda não chegou: tenta na próxima rodada
        const lock = await client.getMailboxLock("INBOX");
        try {
          await client.messageFlagsAdd(String(uid), ["\\Seen", "\\Flagged"], { uid: true });
        } finally {
          lock.release();
        }
        await prisma.warmupMessage.update({ where: { id: m.id }, data: { foundAt: now, inSpam: spam } });
        round.found++;
        if (spam) round.inSpam++;
      }
    }
    if (toReply.length) {
      const transport = smtpTransport(cfg);
      try {
        for (const m of toReply) {
          await transport.sendMail({ from: p.address, to: m.mailbox.address, subject: `Re: ${m.subject}`, text: warmupReply(), inReplyTo: m.emailMessageId, references: [m.emailMessageId] });
          await prisma.warmupMessage.update({ where: { id: m.id }, data: { repliedAt: now } });
          round.replied++;
        }
      } finally {
        transport.close();
      }
    }
    await prisma.warmupPartner.update({ where: { id: p.id }, data: { lastCheckedAt: now, lastError: null } });
  } catch (err) {
    round.errors.push(`${p.address}: ${errMessage(err)}`);
    await prisma.warmupPartner.update({ where: { id: p.id }, data: { lastCheckedAt: now, lastError: errMessage(err).slice(0, 300), lastErrorAt: now } });
  } finally {
    await client.logout().catch(() => {});
  }
}

// 3. Na caixa de envio: as respostas das parceiras vão para a pasta "Aquecimento" (a caixa de entrada da
// empresa fica limpa). Só move resposta a e-mail de aquecimento, nunca outro e-mail da mesma pessoa.
async function tidyMailboxes(round: WarmupRound) {
  const boxes = await prisma.mailbox.findMany({ where: { status: { not: "RETIRED" } } });
  for (const mb of boxes) {
    const ours = await prisma.warmupMessage.findMany({ where: { mailboxId: mb.id, repliedAt: { not: null } }, select: { emailMessageId: true }, orderBy: { repliedAt: "desc" }, take: 500 });
    if (ours.length === 0) continue;
    const ids = new Set(ours.map((m) => m.emailMessageId));
    const client = imapClient(mailboxConfig(mb as Mailbox));
    try {
      await client.connect();
      const lock = await client.getMailboxLock("INBOX");
      try {
        const uids: string[] = [];
        for await (const msg of client.fetch({ subject: "Re:" }, { uid: true, envelope: true }, { uid: true })) {
          if (msg.envelope?.inReplyTo && ids.has(msg.envelope.inReplyTo)) uids.push(String(msg.uid));
        }
        if (uids.length) {
          await client.mailboxCreate(WARMUP_FOLDER).catch(() => {}); // já existe
          await client.messageFlagsAdd(uids.join(","), ["\\Seen"], { uid: true });
          await client.messageMove(uids.join(","), WARMUP_FOLDER, { uid: true });
          round.tidied += uids.length;
        }
      } finally {
        lock.release();
      }
    } catch (err) {
      round.errors.push(`${mb.address} (pasta Aquecimento): ${errMessage(err)}`);
    } finally {
      await client.logout().catch(() => {});
    }
  }
}
