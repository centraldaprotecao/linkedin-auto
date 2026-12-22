// Listas de conversa mais leves, índice de mensagens e manual reaproveitado com desconto na IA.
// Usa uma IA de mentira (servidor local) e roda SÓ contra um banco local/de teste. Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<banco> npx tsx scripts/test-telas-ia-db.ts
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

type Part = { type: string; text: string; cache_control?: { type: string; ttl: string } };
type Body = { model: string; session_id?: string; messages: { role: string; content: string | Part[] }[]; tools: { function: { name: string } }[] };

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Este teste só roda em banco local (DATABASE_URL com localhost).");

  const seen: Body[] = [];
  let refuseCache = false;
  const ai = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const body = JSON.parse(raw) as Body;
      const tool = body.tools[0].function.name;
      if (tool !== "pick_sections") seen.push(body);
      res.setHeader("content-type", "application/json");
      if (refuseCache && Array.isArray(body.messages[0].content)) {
        res.statusCode = 400;
        return void res.end(JSON.stringify({ error: { message: "cache_control não aceito" } }));
      }
      const args = tool === "pick_sections" ? { ids: ["s1"] } : { analysis: "teste", action: "reply", message: "Claro, posso ajudar com isso. Qual é a sua cidade, por favor?" };
      res.end(JSON.stringify({ id: "x", object: "chat.completion", created: 0, model: body.model, usage: { prompt_tokens: 10, completion_tokens: 1, total_tokens: 11 }, choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "t", type: "function", function: { name: tool, arguments: JSON.stringify(args) } }] } }] }));
    });
  });
  await new Promise<void>((r) => ai.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${(ai.address() as AddressInfo).port}`;
  process.env.NOUS_API_KEY = "teste";
  process.env.NOUS_BASE_URL = `${origin}/openrouter.ai/v1`;

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { getConversationItems } = await import("../src/lib/conversations");
  const { getContactsPage } = await import("../src/lib/contactsList");
  const { instructionsFor } = await import("../src/lib/campaigns");
  const { decideResponse, KNOWLEDGE_SPLIT } = await import("../src/lib/agent");

  const client = await prismaSystem.client.create({ data: { name: `telas${Date.now()}` } });
  const other = await prismaSystem.client.create({ data: { name: `telas-outro${Date.now()}` } });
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
  const talk = async (firstName: string, model = "anthropic/claude-haiku-5.5") => {
    const settings = await prisma.settings.findFirstOrThrow();
    const lead = { firstName, lastName: null, jobTitle: `Cargo de ${firstName}`, personal: null, tags: [], campaignId: null };
    const history = [{ sender: "LEAD" as const, content: `Oi, aqui é ${firstName}. Como funciona?` }];
    const instructions = await instructionsFor(lead, settings, { task: "responder", history });
    return decideResponse({ instructions, lead, history }, { model });
  };
  const text = (c: string | Part[]) => (typeof c === "string" ? c : c.map((p) => p.text).join(""));

  try {
    await runAsClient(client.id, async () => {
      await prisma.settings.create({ data: { ownerName: "Corretor Teste" } });
      // De propósito, um trecho "sob demanda" no meio do núcleo.
      await prisma.knowledgeSection.createMany({ data: [
        { title: "Identidade", content: "NÚCLEO UM", mode: "ALWAYS", position: 0 },
        { title: "Produto", content: "FICHA DO PRODUTO", mode: "ON_DEMAND", position: 1 },
        { title: "Proibições", content: "NÚCLEO DOIS", mode: "ALWAYS", position: 2 },
        { title: "Rascunho", content: "NUNCA USAR", mode: "OFF", position: 3 },
      ] });
      const camp = await prisma.campaign.create({ data: { name: "Campanha A" } });
      const a = await prisma.lead.create({ data: { firstName: "Ana", status: "NEEDS_HUMAN", needsHumanReason: "Pediu preço", campaignId: camp.id } });
      await prisma.lead.create({ data: { firstName: "Bia", status: "WAITING_REPLY" } });
      await prisma.message.create({ data: { leadId: a.id, sender: "AGENT", channel: "EMAIL", content: "antiga", deliveredAt: new Date(1000) } });
      await prisma.message.create({ data: { leadId: a.id, sender: "LEAD", channel: "WHATSAPP", content: "x".repeat(5000), deliveredAt: new Date(2000) } });
    });
    await runAsClient(other.id, () => prisma.lead.create({ data: { firstName: "De outro cliente", status: "NEEDS_HUMAN" } }));

    await check("lista completa: última mensagem certa, prévia curta, sem contato de outro cliente", async () => {
      const items = await getConversationItems();
      assert.deepEqual(items.map((i) => i.firstName).sort(), ["Ana", "Bia"]);
      const ana = items.find((i) => i.firstName === "Ana")!;
      assert.deepEqual([ana.channel, ana.unanswered, ana.replied, ana.campaignName, ana.lastMessage!.content.length], ["WHATSAPP", true, true, "Campanha A", 200]);
    });

    await check("Hoje e campanha recebem só o que mostram", async () => {
      assert.deepEqual((await getConversationItems({ status: "NEEDS_HUMAN" })).map((i) => i.firstName), ["Ana"]);
      const camp = await prisma.campaign.findFirstOrThrow();
      assert.deepEqual((await getConversationItems({ campaignId: camp.id })).map((i) => i.firstName), ["Ana"]);
      assert.equal((await getContactsPage({ q: "Bia" })).items.length, 1);
    });

    await check("o índice de mensagens por contato existe", async () => {
      const rows = await prismaSystem.$queryRaw<{ indexname: string }[]>`SELECT indexname FROM pg_indexes WHERE tablename = 'Message' AND indexname = 'Message_leadId_deliveredAt_idx'`;
      assert.equal(rows.length, 1);
    });

    await check("IA: o começo do texto é idêntico para pessoas diferentes e vai marcado para reaproveitar", async () => {
      seen.length = 0;
      assert.equal((await talk("Ana")).action, "reply");
      assert.equal((await talk("Bruno")).action, "reply");
      const [a, b] = seen.map((s) => s.messages[0].content as Part[]);
      assert.equal(a.length, 2);
      assert.equal(a[0].text, b[0].text);
      assert.deepEqual(a[0].cache_control, { type: "ephemeral", ttl: "1h" });
      assert.equal(seen[0].session_id, seen[1].session_id);
      assert.ok(a[0].text.includes("NÚCLEO UM") && a[0].text.includes("NÚCLEO DOIS"));
      assert.ok(!a[0].text.includes("FICHA DO PRODUTO") && !a[0].text.includes("Ana"));
      assert.ok(a[1].text.startsWith(KNOWLEDGE_SPLIT) && a[1].text.includes("FICHA DO PRODUTO") && a[1].text.includes("Cargo de Ana") && a[1].text.includes("REGRAS FIXAS"));
      assert.ok(!text(a).includes("NUNCA USAR"));
      assert.ok(!seen[0].session_id!.includes("Ana"));
    });

    await check("IA: se o provedor recusar a marca, a mensagem sai sem ela, com o mesmo texto", async () => {
      refuseCache = true;
      seen.length = 0;
      assert.equal((await talk("Carla")).action, "reply");
      assert.equal(typeof seen.at(-1)!.messages[0].content, "string");
      assert.equal(seen.at(-1)!.session_id, undefined);
      assert.equal(text(seen[0].messages[0].content), text(seen.at(-1)!.messages[0].content));
      refuseCache = false;
    });

    await check("IA: outros modelos e outros provedores recebem o texto como antes", async () => {
      seen.length = 0;
      await talk("Davi", "openai/gpt-6.1-sol");
      process.env.NOUS_BASE_URL = `${origin}/v1`;
      await talk("Eva");
      assert.deepEqual(seen.map((s) => [typeof s.messages[0].content, s.session_id]), [["string", undefined], ["string", undefined]]);
    });
  } finally {
    await prismaSystem.client.deleteMany({ where: { id: { in: [client.id, other.id] } } }).catch(() => {});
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
