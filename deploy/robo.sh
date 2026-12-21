#!/usr/bin/env bash
# Chama o robô do sistema (/api/cron/poll). Instalado na VPS em /usr/local/bin/dors-robo; o agendamento fica em /etc/cron.d/dors-robo.
# A chave fica só em /etc/dors-robo.env (600). Gravar ou trocar: dors-robo --chave
# Desfazer: rm /etc/cron.d/dors-robo
set -uo pipefail
ENV_FILE=/etc/dors-robo.env
URL=https://app.dorsplanejamento.com.br/api/cron/poll

if [ "${1:-}" = "--chave" ]; then
  read -rsp "Cole a CRON_SECRET e aperte Enter (nada aparece na tela): " key; echo
  key="$(printf %s "$key" | tr -d '[:space:]"')"
  [ -n "$key" ] || { echo "Chave vazia, nada mudou."; exit 1; }
  (umask 077; printf %s "$key" > "$ENV_FILE")
  chmod 600 "$ENV_FILE"
fi

# Sem chave ainda: não faz nada.
[ -s "$ENV_FILE" ] || exit 0

# A chave vai pela entrada padrão, para não aparecer na lista de processos. Só o resultado vai para o registro.
code="$(printf 'header = "Authorization: Bearer %s"\n' "$(cat "$ENV_FILE")" | curl -sS -m 150 -K - -o /dev/null -w '%{http_code}' "$URL")"
case "$code" in
  200) echo "$(date -Is) ok" ;;
  401) echo "$(date -Is) ERRO 401: a chave não confere com a da Vercel"; exit 1 ;;
  *) echo "$(date -Is) ERRO $code"; exit 1 ;;
esac
