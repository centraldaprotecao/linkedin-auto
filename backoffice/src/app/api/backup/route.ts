import { constants, createCipheriv, publicEncrypt, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { q } from "@/lib/db";

// Cópia de segurança do painel (administradores e registro de ações), pedida pela VPS (deploy/backup.sh).
// Mesmo formato e mesma chave pública da cópia do sistema (src/lib/backup.ts, na raiz): sai daqui trancada e abre com scripts/restaurar-copia.ts.
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAy19kmpay1OX1Zs0mpLg3
jAv5HUCAWEhvGyNFxIvwdhtFODahDWOwYKQq8jC4fbZpsqCikCeVriF2zmdAlCOx
ZRfICkyEj0mIP8gbBeHEZ6n+aG2Hb0LwmWpMnndYghc1x1zMrkoa3CuYYY7sLjqj
h5qY033orCPLqigPW1Pbkcn/ZaSWfcBWiOO/nQh2AkXY9xRJvTzwEXlXuaadwfSd
cEg3qK7EyxzMMhViL8rk/1Ss1JtvxXUXuAAZMMeGB3gR0rPHTcTmPp2MjVhL2aS+
gMko1ZUQXW+RwepcFr3p214VBLphn3lIMCCO427CSinpcXJrwzwjJpeB8qTzJXHw
PxYNwo9NcikI6kRug1ng6J6xAGrfhnTuXSXvuzMX6NGyHaKjRN74V9yAIllNKcAK
z5Sw4rpMgei8LebQMUol0Pkfx2C8hSOFPzgO57JeG6dEUFfOdc3lw2W6ANbVbThD
Fwtq1diZ+Ca5Q4iWdnwWvg0uh2b6fXw6G1NidHgujbyJAgMBAAE=
-----END PUBLIC KEY-----`;

// O painel não tem a CRON_SECRET: pergunta ao sistema se a chave recebida vale.
async function allowed(authorization: string | null): Promise<boolean> {
  const base = process.env.SISTEMA_URL?.replace(/\/$/, "");
  if (!base || !authorization) return false;
  const res = await fetch(`${base}/api/cron/backup?conferir=1`, { headers: { authorization }, cache: "no-store", redirect: "manual", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  return res?.status === 204;
}

export async function GET(request: Request) {
  if (!(await allowed(request.headers.get("authorization")))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const lines: string[] = [];
  for (const t of ["bo_admin", "bo_audit"]) for (const { r } of await q<{ r: string }>(`SELECT to_jsonb(t)::text AS r FROM ${t} t`)) lines.push(`${t}\t${r}`);
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(gzipSync(lines.join("\n"))), cipher.final()]);
  const wrapped = publicEncrypt({ key: PUBLIC_KEY, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, key);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(wrapped.length);
  const file = Buffer.concat([Buffer.from("DORSBK1\n"), size, wrapped, iv, cipher.getAuthTag(), body]);
  return new Response(new Uint8Array(file), { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-backup-bytes": String(file.length) } });
}
