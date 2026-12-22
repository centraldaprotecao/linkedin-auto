// A rodada do robô só mexe nas conversas do LinkedIn que têm novidade, e não perde nenhuma.
// Chama a rota real do robô, com um LinkedIn de mentira e o assistente pausado. Roda SÓ contra um banco local/de teste. Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<banco> npx tsx scripts/test-linkedin-novidades-db.ts
import assert from "node:assert/strict";
import type { EdgesConversation, EdgesThreadMessage } from "../src/lib/edges";

type Conv = { conv: EdgesConversation; history: EdgesThreadMessage[] };

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (!/@(localhost|127\.0\.0\.1)[:/]/.test(url)) throw new Error("Este teste só roda em banco local (DATABASE_URL com localhost).");
  process.env.CRON_SECRET = "chave-de-teste";
  process.env.EDGES_API_KEY = "teste";
  delete process.env.APP_URL;

  // LinkedIn de mentira: a listagem e o histórico de cada conversa. Qualquer outro endereço é erro.
  const inbox = new Map<string, Conv>();
  let historyCalls: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (u.endsWith("/linkedin-extract-conversations/run/live")) return Response.json([...inbox.values()].map((c) => c.conv));
    if (u.endsWith("/linkedin-extract-messages/run/live")) {
      const thread = /thread\/([^/]+)/.exec(body.input.linkedin_thread_url)![1];
      historyCalls.push(thread);
      return Response.json(inbox.get(thread)!.history);
    }
    if (u.endsWith("/linkedin-extract-connections/run/live")) return Response.json([]);
    if (u.includes("/identities/")) return Response.json({ uid: "id-teste", name: "Corretor Teste", integrations: [] });
    throw new Error(`chamada inesperada no teste: ${u}`);
  }) as typeof fetch;

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { GET } = await import("../src/app/api/cron/poll/route");

  const client = await prismaSystem.client.create({ data: { name: `novidades${Date.now()}` } });
  const p = client.id.slice(-6);
  let clock = Date.now() - 60 * 60_000;
  const say = (thread: string, who: "lead" | "nos", content: string) => {
    const c = inbox.get(thread)!;
    const at = new Date((clock += 1000)).toISOString();
    const id = `${p}-${thread}-${c.history.length}`;
    const [first_name, last_name, profile] = who === "lead" ? [c.conv.first_name, c.conv.last_name, 900 + thread.charCodeAt(1)] : ["Corretor", "Teste", 1];
    c.history.push({ linkedin_thread_id: thread, position: c.history.length, delivered_at: at, first_name, last_name, linkedin_profile_id: profile, content, message_id: id });
    c.conv = { ...c.conv, last_activity_at: at, last_message: { content, delivered_at: at, message_id: id, first_name } };
  };
  const open = (thread: string, first: string) =>
    inbox.set(thread, {
      conv: { linkedin_thread_id: thread, linkedin_profile_url: `https://www.linkedin.com/in/${thread}-${p}`, first_name: first, last_name: "Silva", job_title: "Gerente", unread_count: 0, last_activity_at: "", last_message: { content: "", delivered_at: "", message_id: "", first_name: "" } },
      history: [],
    });
  type Round = { checkedConversations: number; updatedLeads: number; newIncomingMessages: number; failed: number; error?: string };
  const round = async (): Promise<Round> => {
    historyCalls = [];
    const res = await GET(new Request(`http://localhost/api/cron/poll?client=${client.id}`, { headers: { authorization: "Bearer chave-de-teste" } }));
    const r = ((await res.json()) as { results: Record<string, Round> }).results[client.id];
    assert.equal(r.error, undefined);
    return r;
  };
  const lead = (thread: string) => runAsClient(client.id, () => prisma.lead.findFirstOrThrow({ where: { linkedinThreadId: thread }, include: { messages: { orderBy: { deliveredAt: "asc" } } } }));

  let failed = false;
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (err) {
      failed = true;
      console.log(`FAIL ${name}\n     ${err instanceof Error ? err.message : err}`);
    }
  };

  try {
    await runAsClient(client.id, () => prisma.settings.create({ data: { ownerName: "Corretor Teste", automationPaused: true, linkedinIdentityId: "id-teste" } }));
    for (const [t, n] of [["ta", "Ana"], ["tb", "Bia"], ["tc", "Caio"]]) {
      open(t, n);
      say(t, "lead", "Oi");
      say(t, "nos", `Olá, ${n}`);
    }

    await check("primeira rodada: grava todas, com o histórico completo", async () => {
      const r = await round();
      assert.deepEqual([r.checkedConversations, r.updatedLeads, r.failed], [3, 3, 0]);
      assert.equal((await lead("ta")).messages.length, 2);
    });

    await check("sem novidade: não busca histórico nem regrava ninguém", async () => {
      const before = (await lead("ta")).updatedAt.getTime();
      const r = await round();
      assert.deepEqual([r.checkedConversations, r.updatedLeads, r.failed], [3, 0, 0]);
      assert.deepEqual(historyCalls, []);
      assert.equal((await lead("ta")).updatedAt.getTime(), before);
    });

    await check("duas mensagens novas do contato: só a conversa dele, e as duas são gravadas", async () => {
      say("tb", "lead", "Tenho interesse");
      say("tb", "lead", "Pode me explicar?");
      const r = await round();
      assert.deepEqual([r.updatedLeads, r.newIncomingMessages], [1, 2]);
      assert.deepEqual(historyCalls, ["tb"]);
      const l = await lead("tb");
      assert.equal(l.messages.length, 4);
      assert.equal(l.status, "NEEDS_HUMAN"); // pausado: passa para o corretor
    });

    await check("o corretor escreveu direto no LinkedIn: a mensagem é gravada", async () => {
      say("tc", "nos", "Conseguiu ver?");
      assert.equal((await round()).updatedLeads, 1);
      assert.equal((await lead("tc")).messages.at(-1)!.sender, "HUMAN");
    });

    await check("mudou só o cargo: a ficha é atualizada", async () => {
      inbox.get("ta")!.conv.job_title = "Diretora";
      assert.equal((await round()).updatedLeads, 1);
      assert.equal((await lead("ta")).jobTitle, "Diretora");
      assert.equal((await round()).updatedLeads, 0);
    });

    await check("mensagem que saiu pelo painel antes de a conversa existir: a conversa é ligada ao contato", async () => {
      open("td", "Davi");
      say("td", "nos", "Obrigado por conectar");
      const c = inbox.get("td")!.conv;
      await runAsClient(client.id, async () => {
        const l = await prisma.lead.create({ data: { firstName: "Davi", linkedinProfileUrl: c.linkedin_profile_url, status: "INVITE_SENT" } });
        await prisma.message.create({ data: { leadId: l.id, sender: "AGENT", content: c.last_message.content, linkedinMessageId: c.last_message.message_id, deliveredAt: new Date(c.last_message.delivered_at) } });
      });
      assert.equal((await round()).updatedLeads, 1);
      const l = await lead("td");
      assert.deepEqual([l.status, l.linkedinConnected, l.messages.length], ["WAITING_REPLY", true, 1]);
      assert.equal((await round()).updatedLeads, 0);
    });

    await check("uma conversa com defeito na listagem não impede a leitura das outras", async () => {
      open("te", "Eva");
      delete (inbox.get("te")!.conv as Partial<EdgesConversation>).last_message;
      say("ta", "lead", "Voltei");
      const r = await round();
      assert.deepEqual([r.failed, r.newIncomingMessages], [1, 1]);
      assert.equal((await lead("ta")).messages.at(-1)!.content, "Voltei");
    });
  } finally {
    await prismaSystem.client.delete({ where: { id: client.id } }).catch(() => {});
    await prismaSystem.$disconnect();
  }
  process.exit(failed ? 1 : 0);
}
main().catch((err) => {
  console.error(err);
  process.exit(1);
});
