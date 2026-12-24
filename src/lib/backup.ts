import { constants, createCipheriv, createDecipheriv, privateDecrypt, publicEncrypt, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { prismaSystem } from "@/lib/prisma";

// Cópia de segurança do banco do sistema, já trancada quando sai daqui: quem guarda o arquivo (a VPS) não consegue abrir.
// Abre só com a chave privada, que não está no sistema, no repositório nem na VPS (scripts/restaurar-copia.ts).
// Assim a VPS não precisa de senha do banco (auditoria F-01).
export const BACKUP_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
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

const MAGIC = Buffer.from("DORSBK1\n");
const rsa = (key: string) => ({ key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" });

// Uma linha por registro: nome da tabela, tab, registro em JSON.
// ponytail: monta tudo na memória; se o banco passar de umas centenas de MB, trocar por leitura em partes.
export async function dumpDatabase(): Promise<Buffer> {
  const schema = process.env.DATABASE_SCHEMA || "public";
  const lines = await prismaSystem.$transaction(
    async (tx) => {
      const tables = await tx.$queryRaw<{ name: string }[]>`SELECT table_name::text AS name FROM information_schema.tables WHERE table_schema = ${schema} AND table_type = 'BASE TABLE' ORDER BY 1`;
      const out: string[] = [];
      for (const { name } of tables) {
        const id = [schema, name].map((s) => `"${s.replace(/"/g, '""')}"`).join(".");
        const rows = await tx.$queryRawUnsafe<{ r: string }[]>(`SELECT to_jsonb(t)::text AS r FROM ${id} t`);
        for (const { r } of rows) out.push(`${name}\t${r}`);
      }
      return out;
    },
    { isolationLevel: "RepeatableRead", timeout: 100_000, maxWait: 10_000 },
  );
  return Buffer.from(lines.join("\n"));
}

// Arquivo: marca, chave do dia trancada (com o tamanho na frente), iv, selo e o conteúdo compactado e cifrado.
export function sealBackup(plain: Buffer, publicKey = BACKUP_PUBLIC_KEY): Buffer {
  const key = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const body = Buffer.concat([cipher.update(gzipSync(plain)), cipher.final()]);
  const wrapped = publicEncrypt(rsa(publicKey), key);
  const size = Buffer.alloc(2);
  size.writeUInt16BE(wrapped.length);
  return Buffer.concat([MAGIC, size, wrapped, iv, cipher.getAuthTag(), body]);
}

export function openBackup(file: Buffer, privateKey: string): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Este arquivo não é uma cópia de segurança do sistema.");
  let at = MAGIC.length;
  const take = (n: number) => file.subarray(at, (at += n));
  const key = privateDecrypt(rsa(privateKey), take(take(2).readUInt16BE()));
  const decipher = createDecipheriv("aes-256-gcm", key, take(12));
  decipher.setAuthTag(take(16));
  return gunzipSync(Buffer.concat([decipher.update(file.subarray(at)), decipher.final()]));
}
