# Cópias de segurança

Todo dia, às 3h30, a VPS guarda três cópias em `/var/backups/dors` e mantém 14 dias:

| Arquivo | O que é | Como chega |
|---|---|---|
| `central-AAAA-MM-DD.dorsbk` | Sistema: contatos, conversas, campanhas, manual, ajustes, acessos | O sistema entrega já cifrado (`/api/cron/backup`) |
| `painel-AAAA-MM-DD.dorsbk` | Painel de administração: administradores e registro de ações | O painel entrega já cifrado (`/api/backup`) |
| `crm-AAAA-MM-DD.cms` | CRM do WhatsApp: esquema `public` | A VPS lê com a conexão que o CRM já usa e cifra na hora |

**Por que é seguro guardar na VPS (auditoria F-01):** a VPS é aberta na internet e não pode ganhar senha que enxergue os dados do sistema. Ela recebe sistema e painel já cifrados. Do CRM usa só a conexão que o próprio CRM já tem ali. Em nenhum caso tem a chave que abre as cópias.

- **Chave que abre as três:** `entrega/chave-da-copia.pem` (fora do Git). **Sem ela, nenhuma cópia abre.** Nunca na VPS, em chat ou em commit.
- `deploy/copia-cert.pem` é a parte pública da mesma chave: só tranca, não abre.
- **O que NÃO entra:** a sessão do WhatsApp (reconectar pelo QR), os logins do CRM e os arquivos de mídia, que ficam no Supabase.
- As senhas guardadas (caixas de e-mail, Google, WhatsApp) só voltam a funcionar com a mesma `SESSION_SECRET` da Vercel. As do CRM, com as mesmas chaves do `.env` dele.

## Instalar
Publicar o sistema e o painel antes: sem isso a cópia do painel dá erro.
1. `deploy/backup.sh` → `/usr/local/bin/dors-backup` (755), `deploy/copia-cert.pem` → `/etc/dors-copia.pem` (644) e `deploy/backup.cron` → `/etc/cron.d/dors-backup` (644). Usa a chave do robô, `/etc/dors-robo.env`.
2. Rodar `sudo dors-backup` e conferir as três linhas `ok`. Registro: `/var/log/dors-backup.log`.
3. Às 9h, `dors-backup --conferir` olha se há as três cópias das últimas 26 horas. Se faltar alguma, o sistema avisa a DOR$ por e-mail (conta Google conectada) e notificação.

## Restaurar o sistema ou o painel
1. Trazer o arquivo da VPS e criar um banco vazio. Sistema: aplicar as migrações (`npx prisma migrate deploy`). Painel: abrir o painel uma vez, para criar as tabelas.
2. `DATABASE_URL=<banco vazio> npx tsx scripts/restaurar-copia.ts <arquivo.dorsbk> entrega/chave-da-copia.pem`
   No Supabase, com `DATABASE_SCHEMA=central` (sistema) ou `DATABASE_SCHEMA=backoffice` (painel). Recusa banco que já tem dados.

## Restaurar o CRM
1. Abrir: `openssl cms -decrypt -binary -inform DER -in crm-AAAA-MM-DD.cms -inkey entrega/chave-da-copia.pem -out crm.dump`
2. Num Supabase novo, com as extensões `vector`, `citext` e `pg_trgm` em `public`, `uuid-ossp` e `pgcrypto` em `extensions`, e o papel `deskcomm`: `pg_restore --no-owner -d <banco> crm.dump` (Postgres 17).
3. Apagar o `crm.dump`: ele está aberto, com dados de clientes.

## Trocar a chave
Gerar outro par e trocar nos três lugares: `src/lib/backup.ts`, `backoffice/src/app/api/backup/route.ts` e `deploy/copia-cert.pem` (reinstalar na VPS). Publicar. As cópias antigas continuam abrindo só com a chave antiga.
