#!/usr/bin/env bash
# Cópias de segurança diárias. Instalado na VPS em /usr/local/bin/dors-backup; agendamento em /etc/cron.d/dors-backup.
# Três arquivos por dia, 14 dias guardados em /var/backups/dors, todos cifrados: a VPS não tem a chave que abre (deploy/COPIA-EXTERNA.md).
#   central-*.dorsbk  sistema (contatos, conversas, campanhas, ajustes): chega cifrado do sistema
#   painel-*.dorsbk   painel (administradores e registro de ações): chega cifrado do painel
#   crm-*.cms         CRM do WhatsApp: lido com a conexão que o próprio CRM já usa e cifrado aqui antes de tocar o disco
# Usa a mesma chave do robô (/etc/dors-robo.env) e o certificado público /etc/dors-copia.pem.
# dors-backup --conferir: não copia; se faltar alguma cópia das últimas 26 horas, pede ao sistema para avisar por e-mail e notificação.
# Desfazer: rm /etc/cron.d/dors-backup
set -uo pipefail
ENV_FILE=/etc/dors-robo.env
CERT=/etc/dors-copia.pem
CRM_ENV=/home/deploy/deskcommcrm/.env
URL=https://app.dorsplanejamento.com.br/api/cron/backup
URL_PAINEL=https://painel.dorsplanejamento.com.br/api/backup
OUT=/var/backups/dors
umask 077
mkdir -p "$OUT"
TMP="$(mktemp "$OUT/.baixando.XXXXXX")"
trap 'rm -f "$TMP"' EXIT
erros=0
fail() { echo "$(date -Is) ERRO $1: $2"; erros=1; return 1; }
# A chave vai pela entrada padrão, para não aparecer na lista de processos.
chama() { printf 'header = "Authorization: Bearer %s"\n' "$(cat "$ENV_FILE")" | curl -sS --fail -K - "$@"; }
# Só apaga as antigas depois de uma cópia nova certa.
guarda() {
  local size; size="$(stat -c %s "$TMP")"
  mv "$TMP" "$OUT/$1-$(date +%F).$2" && find "$OUT" -name "$1-*.$2" -mtime +14 -delete
  echo "$(date -Is) ok $1 $size bytes, $(ls "$OUT/$1"-*."$2" | wc -l) cópias guardadas"
}

[ -s "$ENV_FILE" ] || { fail geral "sem a chave do robô"; exit 1; }

if [ "${1:-}" = "--conferir" ]; then
  falta=""
  for n in central painel crm; do [ -n "$(find "$OUT" -name "$n-*" -mmin -1560)" ] || falta="$falta $n"; done
  [ -z "$falta" ] && exit 0
  chama -m 60 -o /dev/null -X POST "$URL" || { fail aviso "sem cópia recente de:$falta, e o aviso não saiu"; exit 1; }
  echo "$(date -Is) AVISO: sem cópia recente de:$falta; aviso enviado"; exit 0
fi

baixa() {
  local headers want size
  headers="$(chama -m 150 -o "$TMP" -D - "$2")" || { fail "$1" "a cópia não foi entregue"; return 1; }
  want="$(printf '%s' "$headers" | tr -d '\r' | awk -F': ' 'tolower($1)=="x-backup-bytes"{print $2}')"
  size="$(stat -c %s "$TMP")"
  [ -n "$want" ] && [ "$size" = "$want" ] || { fail "$1" "cópia incompleta ($size de ${want:-?} bytes)"; return 1; }
  [ "$(head -c 7 "$TMP")" = "DORSBK1" ] || { fail "$1" "o arquivo não é uma cópia"; return 1; }
  guarda "$1" dorsbk
}

crm() {
  local url; url="$(sed -n 's/^SUPABASE_DB_URL=//p' "$CRM_ENV" | head -1 | tr -d "\"'\r" | sed 's/[[:space:]]*$//')"
  [ -n "$url" ] && [ -s "$CERT" ] || { fail crm "sem a conexão do CRM ou sem o certificado"; return 1; }
  docker run --rm --env-file <(printf 'U=%s\n' "$url") postgres:17-alpine sh -c 'exec pg_dump "$U" --schema=public --format=custom --no-owner' \
    | openssl cms -encrypt -binary -stream -outform DER -aes-256-gcm -recip "$CERT" -keyopt rsa_padding_mode:oaep -keyopt rsa_oaep_md:sha256 -out "$TMP" \
    || { fail crm "a leitura do banco do CRM falhou"; return 1; }
  guarda crm cms
}

baixa central "$URL"
baixa painel "$URL_PAINEL"
crm
exit "$erros"
