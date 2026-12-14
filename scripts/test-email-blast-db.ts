// Disparo de e-mail no banco: quem entra na lista, isolamento entre clientes, números do disparo
// e o filtro que tira o disparo do LinkedIn. Roda SÓ contra um banco local/de teste. Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<banco> npx tsx scripts/test-email-blast-db.ts
import assert from "node:assert/strict";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Este teste só roda em banco local (DATABASE_URL com localhost).");
  process.env.SESSION_SECRET ||= "x".repeat(32); // valor só do teste

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { blastAudienceWhere, listBlasts, knownTags } = await import("../src/lib/emailBlast");

  const tag = `blast${Date.now()}`;
  const A = await prismaSystem.client.create({ data: { name: `${tag}-A` } });
  const B = await prismaSystem.client.create({ data: { name: `${tag}-B` } });
  const as = <T>(c: { id: string }, fn: () => Promise<T>) => runAsClient(c.id, fn);
  const lead = (data: Record<string, unknown>) => prisma.lead.create({ data: { status: "NEW", tags: [tag], ...data } });

  try {
    const [ok, optedOut, noEmail, talked, bounced, queued] = await as(A, async () => [
      await lead({ firstName: "Ana", email: "ana@x.com" }),
      await lead({ firstName: "Bia", email: "bia@x.com", doNotContact: true }),
      await lead({ firstName: "Caio" }),
      await lead({ firstName: "Davi", email: "davi@x.com" }),
      await lead({ firstName: "Eva", email: "eva@x.com", emailBouncedAt: new Date() }),
      await lead({ firstName: "Fê", email: "fe@x.com", firstContactChannel: "WHATSAPP" }),
    ]);
    await as(A, () => prisma.message.create({ data: { leadId: talked.id, channel: "EMAIL", sender: "AGENT", content: "oi", deliveredAt: new Date() } }));
    const other = await as(B, () => lead({ firstName: "Gil", email: "gil@x.com" }));

    // Só entra quem tem e-mail que não voltou, nunca recebeu mensagem, não saiu e não espera outro primeiro contato.
    const where = blastAudienceWhere({ kind: "tag", tag })!;
    const eligible = await as(A, () => prisma.lead.findMany({ where, select: { id: true } }));
    assert.deepEqual(eligible.map((l) => l.id), [ok.id], "lista do disparo");
    assert.ok((await as(A, () => knownTags())).includes(tag), "etiquetas do cliente");
    assert.ok(!(await as(B, () => knownTags())).includes("outra"), "etiquetas de outro cliente não aparecem");

    // Criar o disparo (o mesmo que a ação faz, sem a sessão): só as pessoas do cliente A mudam.
    const campaign = await as(A, () => prisma.campaign.create({ data: { name: "Disparo teste", emailOnly: true } }));
    const moved = await as(A, () => prisma.lead.updateMany({ where, data: { campaignId: campaign.id, firstContactChannel: "EMAIL" } }));
    assert.equal(moved.count, 1, "uma pessoa entrou");
    const gil = await prismaSystem.lead.findUniqueOrThrow({ where: { id: other.id } });
    assert.equal(gil.campaignId, null, "cliente B intocado");
    assert.equal(gil.firstContactChannel, null, "cliente B intocado");

    // Números: 1 pessoa, 1 na fila, nada enviado. O cliente B não vê o disparo.
    const [row] = await as(A, () => listBlasts());
    assert.equal(row.id, campaign.id);
    assert.equal(row.people, 1);
    assert.equal(row.queued, 1);
    assert.equal(row.email.sent, 0);
    assert.equal((await as(B, () => listBlasts())).length, 0, "disparo de A não aparece para B");

    // Depois do primeiro e-mail sai da fila e conta como enviado.
    await as(A, () => prisma.message.create({ data: { leadId: ok.id, channel: "EMAIL", sender: "AGENT", content: "primeiro", deliveredAt: new Date() } }));
    await as(A, () => prisma.lead.update({ where: { id: ok.id }, data: { firstContactChannel: null, status: "WAITING_REPLY" } }));
    const [after] = await as(A, () => listBlasts());
    assert.equal(after.queued, 0);
    assert.equal(after.email.sent, 1);

    // O filtro do LinkedIn (sendOpenings): tira quem está num disparo e mantém quem não tem campanha.
    const linkedin = await as(A, () =>
      prisma.lead.findMany({ where: { tags: { has: tag }, NOT: [{ blockedChannels: { has: "LINKEDIN" } }, { campaign: { is: { emailOnly: true } } }] }, select: { id: true } }),
    );
    const ids = new Set(linkedin.map((l) => l.id));
    assert.ok(!ids.has(ok.id), "pessoa do disparo não recebe abertura no LinkedIn");
    for (const l of [optedOut, noEmail, talked, bounced, queued]) assert.ok(ids.has(l.id), "sem campanha continua no LinkedIn");

    console.log("ok: disparo de e-mail no banco");
  } finally {
    await prismaSystem.client.deleteMany({ where: { id: { in: [A.id, B.id] } } });
    await prismaSystem.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
