// Cópia de segurança de ponta a ponta: a rota exige a chave, o arquivo sai cifrado, só abre com a chave privada certa
// e, restaurado num banco vazio, fica igual ao original. Roda SÓ em bancos locais/de teste (os dois com as migrações). Uso:
//   DATABASE_URL=postgresql://postgres@localhost:<porta>/<a> RESTORE_URL=postgresql://postgres@localhost:<porta>/<vazio> npx tsx scripts/test-backup-db.ts
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  const target = process.env.RESTORE_URL ?? "";
  for (const u of [url, target]) if (!/@(localhost|127\.0\.0\.1)[:/]/.test(u)) throw new Error("Este teste só roda em bancos locais (DATABASE_URL e RESTORE_URL com localhost).");
  assert.notEqual(url, target);
  process.env.SESSION_SECRET ||= "x".repeat(32);
  process.env.CRON_SECRET = "chave-de-teste";

  const { prisma, prismaSystem } = await import("../src/lib/prisma");
  const { runAsClient } = await import("../src/lib/tenant");
  const { dumpDatabase, openBackup, sealBackup } = await import("../src/lib/backup");
  const { restore } = await import("./restaurar-copia");
  const { GET } = await import("../src/app/api/cron/backup/route");

  const client = await prismaSystem.client.create({ data: { name: `copia${Date.now()}` } });
  await runAsClient(client.id, async () => {
    const lead = await prisma.lead.create({ data: { linkedinProfileUrl: `https://www.linkedin.com/in/c${Date.now()}`, firstName: "Zé \"Ação\"\t\n'; --" } });
    await prisma.message.create({ data: { leadId: lead.id, sender: "LEAD", channel: "WHATSAPP", content: "linha 1\nlinha 2\té 😀 \\ fim", deliveredAt: new Date("2026-12-23T12:34:56.789Z") } });
    await prisma.material.create({ data: { title: "PDF", kind: "FILE", token: `t${Date.now()}`, data: Buffer.from([0, 255, 10, 9, 92]) } });
  });

  const plain = await dumpDatabase();
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  const file = sealBackup(plain, publicKey);
  assert.ok(!file.includes("linha 1"), "o arquivo não pode ter texto legível");
  assert.ok(openBackup(file, privateKey).equals(plain));
  const other = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
  assert.throws(() => openBackup(file, other.privateKey), "outra chave não abre");
  const broken = Buffer.from(file);
  broken[broken.length - 1] ^= 1;
  assert.throws(() => openBackup(broken, privateKey), "arquivo alterado não abre");

  const call = (auth?: string) => GET(new Request("http://localhost/api/cron/backup", { headers: auth ? { authorization: auth } : {} }));
  assert.equal((await call()).status, 401);
  assert.equal((await call("Bearer errada")).status, 401);
  const res = await call("Bearer chave-de-teste");
  assert.equal(res.status, 200);
  const got = Buffer.from(await res.arrayBuffer());
  assert.equal(got.length, Number(res.headers.get("x-backup-bytes")));
  assert.equal(got.subarray(0, 8).toString(), "DORSBK1\n");
  assert.throws(() => openBackup(got, privateKey), "a rota usa a chave pública de verdade");

  await restore(plain.toString("utf8"), target);
  await assert.rejects(() => restore(plain.toString("utf8"), target), /já tem dados/);
  const { Client } = await import("pg");
  const db = new Client({ connectionString: target });
  await db.connect();
  const rows = new Map<string, string[]>();
  for (const line of plain.toString("utf8").split("\n")) {
    const [t, ...r] = line.split("\t");
    if (t !== "_prisma_migrations") rows.set(t, [...(rows.get(t) ?? []), r.join("\t")]);
  }
  for (const [t, list] of rows) {
    const back = (await db.query<{ r: string }>(`SELECT to_jsonb(t)::text AS r FROM "${t}" t`)).rows.map((x) => x.r);
    assert.deepEqual(back.sort(), list.sort(), `tabela ${t}`);
  }
  await db.end();
  console.log(`ok: cópia cifrada, restaurada e igual (${rows.size} tabelas)`);
  process.exit(0);
}
main().catch((e) => { console.error(e); process.exit(1); });
