// Regras do aquecimento feito pelo sistema, sem banco e sem rede (os testes também usam).
//
// Todo dia cada caixa de envio ativa manda alguns e-mails curtos para as contas parceiras. As parceiras
// tiram do spam, marcam como lido e com estrela e respondem parte deles: é isso que dá reputação ao domínio.
// O aquecimento completa o que a prospecção não mandou no dia, até um teto pequeno (poucos destinatários
// recebendo muitos e-mails iguais do mesmo remetente pareceria robô).

export const WARMUP_MAX_PER_DAY = 8;
// Metade dos e-mails recebe resposta da parceira.
export const WARMUP_REPLY_SHARE = 0.5;
// A parceira só responde depois de um tempo (resposta no mesmo minuto parece robô).
export const WARMUP_REPLY_AFTER_MS = 60 * 60 * 1000;
// E-mail não achado na parceira depois disso é dado como perdido (não procura mais).
export const WARMUP_GIVE_UP_MS = 3 * 24 * 60 * 60 * 1000;

// Quantos e-mails de aquecimento a caixa ainda manda hoje: completa o limite do dia, até o teto.
export function warmupQuota(limitToday: number, realSentToday: number, warmupSentToday: number): number {
  return Math.max(0, Math.min(WARMUP_MAX_PER_DAY, limitToday) - realSentToday - warmupSentToday);
}

// Parceira que recebe o próximo e-mail: a que menos recebeu hoje (espalha entre todas).
export function pickPartner<T extends { id: string }>(partners: T[], receivedToday: Map<string, number>): T | null {
  return [...partners].sort((a, b) => (receivedToday.get(a.id) ?? 0) - (receivedToday.get(b.id) ?? 0))[0] ?? null;
}

// Decide pela identidade do e-mail (sempre a mesma resposta para o mesmo e-mail), cerca de metade responde.
export function shouldReply(id: string): boolean {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return (h % 1000) / 1000 < WARMUP_REPLY_SHARE;
}

const SUBJECTS = [
  "Uma dúvida rápida",
  "Sobre a semana que vem",
  "Retorno do que conversamos",
  "Combinado de ontem",
  "Atualização rápida",
  "Agenda da próxima semana",
  "Pergunta sobre o documento",
  "Lembrete",
  "Tudo certo por aí?",
  "Próximos passos",
  "Material que comentei",
  "Horário para conversar",
];
const OPENINGS = ["Oi, tudo bem?", "Olá, tudo certo?", "Bom dia!", "Oi!", "Olá!", "Boa tarde, tudo bem?"];
const MIDDLES = [
  "Passando para confirmar se ficou tudo certo com o que combinamos.",
  "Queria saber se você conseguiu ver aquele assunto da última conversa.",
  "Consegue me dizer qual horário fica melhor para você nesta semana?",
  "Separei as informações que você pediu e já posso te passar quando quiser.",
  "Só para lembrar do nosso combinado para os próximos dias.",
  "Fiquei de te dar um retorno e não queria deixar passar.",
  "Vi sua mensagem e achei que valia continuar a conversa por aqui.",
  "Estou organizando a agenda e queria encaixar nossa conversa.",
  "Pode me confirmar se o melhor contato continua sendo este?",
  "Tenho uma dúvida pequena e acho que você consegue me ajudar.",
];
const CLOSINGS = ["Obrigado!", "Abraço!", "Fico no aguardo.", "Valeu!", "Até mais!", "Um abraço."];
const REPLIES = [
  "Oi! Tudo certo por aqui, obrigado por lembrar.",
  "Olá! Vi sim, pode seguir. Abraço!",
  "Recebi, obrigado. Te respondo com calma amanhã.",
  "Oi, tudo bem! Pode ser na quinta à tarde?",
  "Perfeito, obrigado pelo retorno.",
  "Combinado! Qualquer coisa te aviso.",
  "Oi! Sim, o contato continua este mesmo.",
  "Obrigado pela mensagem, fico no aguardo então.",
  "Legal, pode mandar quando puder.",
  "Tudo ótimo! Falamos na semana que vem.",
];

const pick = <T>(list: T[], rnd: () => number): T => list[Math.floor(rnd() * list.length) % list.length];

// Texto do e-mail de aquecimento: frases curtas combinadas, sem link e sem imagem (só texto).
export function warmupEmail(rnd: () => number = Math.random): { subject: string; text: string } {
  return { subject: pick(SUBJECTS, rnd), text: `${pick(OPENINGS, rnd)}\n\n${pick(MIDDLES, rnd)}\n\n${pick(CLOSINGS, rnd)}` };
}

export function warmupReply(rnd: () => number = Math.random): string {
  return pick(REPLIES, rnd);
}

// Resumo por caixa para a tela: quantos foram, quantos chegaram, quantos caíram no spam e quantos foram respondidos.
export interface WarmupStats {
  sent: number;
  found: number;
  inSpam: number;
  replied: number;
}
export function warmupStats(rows: { foundAt: Date | null; inSpam: boolean | null; repliedAt: Date | null }[]): WarmupStats {
  return {
    sent: rows.length,
    found: rows.filter((r) => r.foundAt).length,
    inSpam: rows.filter((r) => r.inSpam).length,
    replied: rows.filter((r) => r.repliedAt).length,
  };
}
