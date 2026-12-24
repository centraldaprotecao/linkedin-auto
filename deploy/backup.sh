#!/usr/bin/env bash
# Cópia de segurança diária do banco do sistema. Instalado na VPS em /usr/local/bin/dors-backup; agendamento em /etc/cron.d/dors-backup.
# O arquivo já chega cifrado (src/lib/backup.ts): a VPS não tem senha do banco nem consegue abrir a cópia.
# Usa a mesma chave do robô (/etc/dors-robo.env). Guarda 14 dias em /var/backups/dors.
# Cobre só o esquema do sistema (contatos, conversas, campanhas, ajustes); NÃO cobre o CRM do WhatsApp nem o painel de administração.
# dors-backup --conferir: não copia; se não houver cópia das últimas 26 horas, pede ao sistema para avisar por e-mail e notificação.
# Desfazer: rm /etc/cron.d/dors-backup
set -uo pipefail
ENV_FILE=/etc/dors-robo.env
URL=https://app.dorsplanejamento.com.br/api/cron/backup
OUT=/var/backups/dors
umask 077
mkdir -p "$OUT"
FILE="$OUT/central-$(date +%F).dorsbk"
TMP="$(mktemp "$OUT/.baixando.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
fail() { echo "$(date -Is) ERRO: $1"; exit 1; }

[ -s "$ENV_FILE" ] || fail "sem a chave do robô"
if [ "${1:-}" = "--conferir" ]; then
  [ -n "$(find "$OUT" -name 'central-*.dorsbk' -mmin -1560)" ] && exit 0
  printf 'header = "Authorization: Bearer %s"\n' "$(cat "$ENV_FILE")" | curl -sS --fail -m 60 -K - -o /dev/null -X POST "$URL" || fail "sem cópia recente e o aviso não saiu"
  echo "$(date -Is) AVISO: sem cópia nas últimas 26 horas, aviso enviado"; exit 0
fi
# A chave vai pela entrada padrão, para não aparecer na lista de processos.
headers="$(printf 'header = "Authorization: Bearer %s"\n' "$(cat "$ENV_FILE")" | curl -sS --fail -m 150 -K - -o "$TMP" -D - "$URL")" || fail "o sistema não entregou a cópia"
want="$(printf '%s' "$headers" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-backup-bytes"{print $2}')"
size="$(stat -c %s "$TMP")"
[ -n "$want" ] && [ "$size" = "$want" ] || fail "cópia incompleta ($size de ${want:-?} bytes)"
[ "$(head -c 7 "$TMP")" = "DORSBK1" ] || fail "o arquivo não é uma cópia"
mv "$TMP" "$FILE"
# Só apaga as antigas depois de uma cópia nova certa.
find "$OUT" -name 'central-*.dorsbk' -mtime +14 -delete
echo "$(date -Is) ok $size bytes, $(ls "$OUT"/central-*.dorsbk | wc -l) cópias guardadas"
