import { isValidBearer } from "@/lib/auth";
import { dumpDatabase, sealBackup } from "@/lib/backup";

export const maxDuration = 120;

// Cópia de segurança diária: a VPS chama com a CRON_SECRET (deploy/backup.sh) e guarda o arquivo, que sai daqui já cifrado.
export async function GET(request: Request) {
  if (!isValidBearer(request.headers.get("authorization"), process.env.CRON_SECRET)) return Response.json({ error: "unauthorized" }, { status: 401 });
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
