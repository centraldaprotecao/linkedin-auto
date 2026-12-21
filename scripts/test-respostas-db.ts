// Uma resposta só quando a pessoa manda várias mensagens seguidas, e IA travada não segura a rodada.
// Usa uma IA de mentira (servidor local) e roda SÓ contra um banco local/de teste. Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<banco> npx tsx scripts/test-respostas-db.ts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Este teste só roda em banco local (DATABASE_URL com localhost).");

  let hang = false;
  let calls = 0;
  const ai = createServer((req, res) => {
    req.resume();
    calls++;
    const n = calls;
    if (hang) return; // aceita e nunca responde
    setTimeout(() => {
      const args = JSON.stringify({ analysis: "teste", action: "reply", message: `Claro, posso ajudar com isso. Qual é a sua cidade, por favor? Opção ${"abcdefghijklmnop"[n]}.` });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: "teste", choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: "respond_to_lead", arguments: args } }] } }] }));
    }, 700);
  });
  await new Promise<void>((r) => ai.listen(0, "127.0.0.1", r));
  process.env.NOUS_API_KEY = "teste";
  process.env.NOUS_BASE_URL = `http://127.0.0.1:${(ai.address() as AddressInfo).port}/v1`;
  process.env.NOUS_TIMEOUT_MS = "2000";

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { handleIncomingMessage } = await import("../src/lib/respond");

  const client = await prismaSystem.client.create({ data: { name: `respostas${Date.now()}` } });
  let failed = false;
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await runAsClient(client.id, fn);
      console.log(`ok   ${name}`);
    } catch (err) {
      failed = true;
      console.log(`FAIL ${name}\n     ${err instanceof Error ? err.message : err}`);
    }
  };
  let seq = 0;
  const newLead = () => prisma.lead.create({ data: { firstName: "Ana", phone: `+55119000000${10 + seq++}`, status: "CONVERSATION_OPEN" } });
  const inbound = (leadId: string, id: string, at: number, sender: "LEAD" | "HUMAN" = "LEAD") =>
    prisma.message.create({ data: { leadId, sender, channel: "WHATSAPP", content: `mensagem ${id}`, whatsappMessageId: id, deliveredAt: new Date(at) } });
  const drafts = (leadId: string) => prisma.draft.count({ where: { leadId } });

  try {
    await runAsClient(client.id, async () => {
      await prisma.settings.create({ data: { ownerName: "Corretor Teste", approvalMode: true, automationPaused: false } });
    });

    await check("uma mensagem: uma resposta", async () => {
      const lead = await newLead();
      await inbound(lead.id, "s1", Date.now());
      await handleIncomingMessage(lead, null, { savedIds: new Set(["s1"]) });
      assert.equal(await drafts(lead.id), 1);
    });

    await check("três mensagens seguidas, cada uma num aviso: uma resposta", async () => {
      const lead = await newLead();
      const t = Date.now();
      const runs: Promise<void>[] = [];
      for (const [i, id] of ["m1", "m2", "m3"].entries()) {
        await inbound(lead.id, id, t + i * 1000);
        runs.push(handleIncomingMessage(lead, null, { savedIds: new Set([id]) }));
        await wait(200);
      }
      await Promise.all(runs);
      assert.equal(await drafts(lead.id), 1);
    });

    await check("duas gravadas antes de as duas leituras começarem: uma resposta", async () => {
      const lead = await newLead();
      const t = Date.now();
      await inbound(lead.id, "d1", t);
      await inbound(lead.id, "d2", t); // mesmo segundo
      await Promise.all(["d1", "d2"].map((id) => handleIncomingMessage(lead, null, { savedIds: new Set([id]) })));
      assert.equal(await drafts(lead.id), 1);
    });

    await check("o corretor respondeu enquanto a IA escrevia: nenhuma resposta", async () => {
      const lead = await newLead();
      await inbound(lead.id, "h1", Date.now());
      const run = handleIncomingMessage(lead, null, { savedIds: new Set(["h1"]) });
      await wait(300);
      await inbound(lead.id, "h2", Date.now() + 1000, "HUMAN");
      await run;
      assert.equal(await drafts(lead.id), 0);
    });

    await check("sem savedIds (e-mail, fila de pendentes): responde, mas desiste se a conversa andou", async () => {
      const a = await newLead();
      await inbound(a.id, "p1", Date.now());
      await handleIncomingMessage(a, null);
      assert.equal(await drafts(a.id), 1);
      const b = await newLead();
      await inbound(b.id, "p2", Date.now());
      const run = handleIncomingMessage(b, null);
      await wait(300);
      await inbound(b.id, "p3", Date.now() + 1000);
      await run;
      assert.equal(await drafts(b.id), 0);
    });

    await check("IA travada: desiste no tempo limite e passa para o corretor", async () => {
      hang = true;
      const lead = await newLead();
      await inbound(lead.id, "t1", Date.now());
      const start = Date.now();
      await handleIncomingMessage(lead, null, { savedIds: new Set(["t1"]) });
      assert.ok(Date.now() - start < 10_000, `levou ${Date.now() - start} ms`);
      assert.equal((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).status, "NEEDS_HUMAN");
    });
  } finally {
    await prismaSystem.client.delete({ where: { id: client.id } }).catch(() => {});
    ai.closeAllConnections();
    ai.close();
    await prismaSystem.$disconnect();
  }
  process.exit(failed ? 1 : 0);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
