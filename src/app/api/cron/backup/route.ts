import { isValidBearer } from "@/lib/auth";
import { dumpDatabase, sealBackup } from "@/lib/backup";
import { emailConnection, sendEmail } from "@/lib/email";
import { prismaSystem } from "@/lib/prisma";
import { sendPush } from "@/lib/push";
import { runAsClient } from "@/lib/tenant";

export const maxDuration = 120;

// Cópia de segurança diária: a VPS chama com a CRON_SECRET (deploy/backup.sh) e guarda o arquivo, que sai daqui já cifrado.
export async function GET(request: Request) {
  if (!isValidBearer(request.headers.get("authorization"), process.env.CRON_SECRET)) return Response.json({ error: "unauthorized" }, { status: 401 });
  // O painel pergunta se a chave que recebeu vale (backoffice/src/app/api/backup).
  if (new URL(request.url).searchParams.has("conferir")) return new Response(null, { status: 204 });
  const file = sealBackup(await dumpDatabase());
  console.log(`[backup] cópia gerada, ${file.length} bytes`);
  // Em partes: resposta inteira de uma vez tem teto de 4,5 MB na Vercel.
  let at = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (at >= file.length) return c.close();
      c.enqueue(new Uint8Array(file.subarray(at, (at += 262_144))));
    },
  });
  return new Response(body, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-backup-bytes": String(file.length) } });
}

// A VPS chama às 9h quando não há cópia recente (dors-backup --conferir). Avisa a dona do sistema: o cliente mais antigo é a própria DOR$.
export async function POST(request: Request) {
  if (!isValidBearer(request.headers.get("authorization"), process.env.CRON_SECRET)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const owner = await prismaSystem.client.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (!owner) return Response.json({ error: "sem cliente para avisar" }, { status: 500 });
  const sent = await runAsClient(owner.id, async () => {
    const title = "Uma cópia de segurança não foi feita hoje";
    const push = await sendPush({ title, body: "O sistema segue funcionando. Avise o suporte técnico.", url: "/", tag: "backup" }).catch(() => 0);
    const conn = await emailConnection();
    if (conn) await sendEmail({ to: conn.address, subject: title, text: "Uma das cópias de segurança diárias (sistema, painel ou CRM do WhatsApp) não foi feita nas últimas 26 horas.\n\nO sistema segue funcionando e as cópias anteriores continuam guardadas. Encaminhe este aviso ao suporte técnico: o motivo está no servidor, em /var/log/dors-backup.log.\n\nEste aviso se repete todo dia às 9h até a cópia voltar." });
    return { push, email: Boolean(conn) };
  });
  // Ninguém recebeu: devolve erro para a VPS registrar.
  return Response.json(sent, { status: sent.push || sent.email ? 200 : 500 });
}
