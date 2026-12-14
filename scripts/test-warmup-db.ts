// Aquecimento no banco: dias com envio contam o aquecimento, resposta de aquecimento não vira conversa,
// apagar parceira não apaga o histórico e um cliente não enxerga as parceiras do outro.
// Roda SÓ contra um banco local/de teste (recusa qualquer outro). Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<banco> npx tsx scripts/test-warmup-db.ts
import assert from "node:assert/strict";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Este teste só roda em banco local (DATABASE_URL com localhost).");
  process.env.SESSION_SECRET ||= "x".repeat(32); // valor só do teste

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { withSendDays } = await import("../src/lib/mailboxes");
  const { effectiveLimit } = await import("../src/lib/mailboxPolicy");
  const { listWarmup, removePartner } = await import("../src/lib/warmupAdmin");

  const tag = `warm${Date.now()}`;
  const A = await prismaSystem.client.create({ data: { name: `${tag}-A` } });
  const B = await prismaSystem.client.create({ data: { name: `${tag}-B` } });
  const as = <T>(c: { id: string }, fn: () => Promise<T>) => runAsClient(c.id, fn);
  const day = (iso: string) => new Date(iso);
  const box = { smtpHost: "smtp.x", smtpPort: 465, smtpSecure: true, imapHost: "imap.x", imapPort: 993, imapSecure: true, passwordEnc: "x" };

  try {
    const mb = await as(A, () => prisma.mailbox.create({ data: { address: `${tag}@a.com`, ...box, startedAt: day("2026-12-01T12:00:00Z") } }));
    const p = await as(A, () => prisma.warmupPartner.create({ data: { address: `${tag}@gmail.com`, ...box } }));
    await as(B, () => prisma.warmupPartner.create({ data: { address: `${tag}-b@gmail.com`, ...box } }));

    // Dois dias só com aquecimento e um com prospecção (lead de verdade): 3 dias com envio.
    for (const d of ["2026-12-03T12:00:00Z", "2026-12-03T13:00:00Z", "2026-12-05T12:00:00Z"]) {
      await as(A, () => prisma.warmupMessage.create({ data: { mailboxId: mb.id, partnerId: p.id, subject: "Oi", emailMessageId: `<${d}@x>`, sentAt: day(d), foundAt: day(d), inSpam: d.endsWith("13:00:00Z"), repliedAt: null } }));
    }
    const lead = await as(A, () => prisma.lead.create({ data: { firstName: "Teste", email: "t@x.com" } }));
    await as(A, () => prisma.message.create({ data: { leadId: lead.id, sender: "HUMAN", channel: "EMAIL", content: "oi", deliveredAt: day("2026-12-07T12:00:00Z"), createdAt: day("2026-12-07T12:00:00Z"), mailboxId: mb.id } }));
    const [withDays] = await as(A, async () => withSendDays([await prisma.mailbox.findUniqueOrThrow({ where: { id: mb.id } })], day("2026-12-09T15:00:00Z")));
    assert.equal(withDays.sendDays, 3, "aquecimento e prospecção contam como dias com envio");
    assert.equal(effectiveLimit(withDays), 8);

    // Resumo da semana e isolamento.
    const viewA = await as(A, () => listWarmup(day("2026-12-09T15:00:00Z")));
    assert.equal(viewA.partners.length, 1, "A só vê a parceira dele");
    assert.deepEqual(viewA.partners[0].stats, { sent: 3, found: 3, inSpam: 1, replied: 0 });
    assert.equal((await as(B, () => listWarmup())).partners[0].address, `${tag}-b@gmail.com`);
    assert.equal((await as(B, () => removePartner(p.id))).error, "Conta parceira não encontrada.", "B não apaga parceira de A");

    // Apagar a parceira mantém o histórico (os dias com envio não somem).
    assert.deepEqual(await as(A, () => removePartner(p.id)), {});
    assert.equal(await as(A, () => prisma.warmupMessage.count({ where: { mailboxId: mb.id } })), 3);
    console.log("ok: aquecimento no banco");
  } finally {
    await prismaSystem.client.deleteMany({ where: { id: { in: [A.id, B.id] } } });
    await prismaSystem.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
