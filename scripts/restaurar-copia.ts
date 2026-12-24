// Abre uma cópia de segurança (.dorsbk) e carrega num banco VAZIO, já com as migrações aplicadas.
// Uso: DATABASE_URL=... [DATABASE_SCHEMA=central] npx tsx scripts/restaurar-copia.ts <arquivo.dorsbk> <chave-privada.pem>
// Serve para a cópia do sistema (central-*) e a do painel (painel-*, com DATABASE_SCHEMA=backoffice e as tabelas já criadas: basta abrir o painel uma vez).
// Recusa se o banco já tiver contatos, mensagens, campanhas ou acessos. Use o código da mesma época da cópia (mesmas tabelas). As senhas guardadas (caixas, Google, WhatsApp) só abrem com a mesma SESSION_SECRET de antes.
import fs from "node:fs";
import { Client } from "pg";

export async function restore(plain: string, url: string, schema = "public"): Promise<Record<string, number>> {
  const rows = new Map<string, string[]>();
  for (const line of plain.split("\n")) {
    const tab = line.indexOf("\t");
    const name = line.slice(0, tab);
    if (tab < 1 || name === "_prisma_migrations") continue;
    if (!rows.has(name)) rows.set(name, []);
    rows.get(name)!.push(line.slice(tab + 1));
  }
  const db = new Client({ connectionString: url });
  await db.connect();
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  const count: Record<string, number> = {};
  try {
    await db.query("BEGIN");
    const panel = rows.has("bo_admin");
    for (const t of panel ? ["bo_admin"] : ["Lead", "Message", "Campaign", "PanelUser"]) {
      if ((await db.query(`SELECT 1 FROM ${q(schema)}.${q(t)} LIMIT 1`)).rowCount) throw new Error("O banco de destino já tem dados. Use um banco vazio.");
    }
    // A migração cria o primeiro cliente e os ajustes dele: saem para dar lugar aos da cópia.
    if (!panel) await db.query(`DELETE FROM ${q(schema)}."Client"`);
    // Quem é apontado por outra tabela entra antes.
    const fks = await db.query<{ child: string; parent: string }>(
      `SELECT c.relname AS child, p.relname AS parent FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid WHERE k.contype = 'f' AND c.relnamespace = $1::regnamespace AND c.oid <> p.oid`,
      [q(schema)],
    );
    // Gatilhos desligados durante a carga: o banco anota sozinho a mudança de etapa do contato e duplicaria o histórico.
    const triggers = async (state: "DISABLE" | "ENABLE") => {
      for (const t of rows.keys()) await db.query(`ALTER TABLE ${q(schema)}.${q(t)} ${state} TRIGGER USER`);
    };
    await triggers("DISABLE");
    const pending = new Set(rows.keys());
    while (pending.size) {
      const next = [...pending].find((t) => !fks.rows.some((f) => f.child === t && pending.has(f.parent)));
      if (!next) throw new Error(`Tabelas em círculo: ${[...pending].join(", ")}`);
      const list = rows.get(next)!;
      const r = await db.query(`INSERT INTO ${q(schema)}.${q(next)} SELECT * FROM jsonb_populate_recordset(NULL::${q(schema)}.${q(next)}, $1::jsonb)`, [`[${list.join(",")}]`]);
      if (r.rowCount !== list.length) throw new Error(`${next}: entraram ${r.rowCount} de ${list.length}`);
      count[next] = list.length;
      pending.delete(next);
    }
    // Confere as ligações entre tabelas antes de religar (o banco não troca gatilho com conferência pendente).
    await db.query("SET CONSTRAINTS ALL IMMEDIATE");
    await triggers("ENABLE");
    // A numeração do registro de ações continua de onde parou.
    if (panel) await db.query(`SELECT setval(pg_get_serial_sequence($1, 'id'), (SELECT coalesce(max(id), 0) + 1 FROM ${q(schema)}.bo_audit), false)`, [`${q(schema)}.bo_audit`]);
    await db.query("COMMIT");
    return count;
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await db.end();
  }
}

async function main() {
  const [file, pem] = process.argv.slice(2);
  const url = process.env.DATABASE_URL;
  if (!file || !pem || !url) throw new Error("Uso: DATABASE_URL=... npx tsx scripts/restaurar-copia.ts <arquivo.dorsbk> <chave-privada.pem>");
  const { openBackup } = await import("../src/lib/backup");
  console.table(await restore(openBackup(fs.readFileSync(file), fs.readFileSync(pem, "utf8")).toString("utf8"), url, process.env.DATABASE_SCHEMA || "public"));
  process.exit(0);
}
if (process.argv[1]?.endsWith("restaurar-copia.ts")) main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
