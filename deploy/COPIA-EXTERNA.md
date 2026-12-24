# Cópia de segurança do sistema

Todo dia, às 3h30, a VPS pede ao sistema uma cópia do banco e guarda 14 dias em `/var/backups/dors`.

**Por que é seguro guardar na VPS (auditoria F-01):** a VPS é aberta na internet e não pode ter senha que enxergue os dados de todos os clientes. Por isso ela não acessa o banco: recebe do sistema (`/api/cron/backup`) um arquivo **já cifrado** e não tem a chave que abre.

- **Chave que abre a cópia:** `entrega/chave-da-copia.pem` (fora do Git). **Sem ela, nenhuma cópia abre.** Guardar também no gerenciador de senhas da DOR$. Nunca na VPS, em chat ou em commit.
- **O que entra:** tudo do sistema (contatos, conversas, campanhas, manual, ajustes, acessos).
- **O que NÃO entra:** o banco do CRM do WhatsApp (`public`), o painel de administração (`backoffice`) e a sessão do WhatsApp.
- As senhas guardadas (caixas de e-mail, Google, WhatsApp) só voltam a funcionar com a mesma `SESSION_SECRET` da Vercel.

## Instalar
1. `deploy/backup.sh` → `/usr/local/bin/dors-backup` (755) e `deploy/backup.cron` → `/etc/cron.d/dors-backup` (644). Usa a chave do robô, `/etc/dors-robo.env`.
2. Rodar `sudo dors-backup` e conferir a linha `ok`. Registro: `/var/log/dors-backup.log`.
3. Às 9h, `dors-backup --conferir` olha se há cópia das últimas 26 horas. Se não houver, o sistema avisa a DOR$ por e-mail (conta Google conectada) e notificação.

## Restaurar
1. Trazer o arquivo da VPS e criar um banco vazio com as migrações (`npx prisma migrate deploy`).
2. `DATABASE_URL=<banco vazio> npx tsx scripts/restaurar-copia.ts <arquivo.dorsbk> entrega/chave-da-copia.pem`
   (com `DATABASE_SCHEMA=central`, se for no Supabase). Recusa banco que já tem dados.

## Trocar a chave
Gerar outro par, trocar `BACKUP_PUBLIC_KEY` em `src/lib/backup.ts` e publicar. As cópias antigas continuam abrindo só com a chave antiga.
