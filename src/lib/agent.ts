import { createHash } from "node:crypto";
import OpenAI from "openai";
import { recordAiUsage, withLeadScope } from "@/lib/aiUsage";
import type { LeadKind, LeadStatus, MessageChannel, Message as DbMessage } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { LEAD_KIND_PROMPT } from "@/lib/leadKind";
import { checkMessage } from "@/lib/agentCheck";
import { detectAutomatedMessage } from "@/lib/autoMessage";
import { renderStyleBlock } from "@/lib/writingStyle";
import { speechIssues } from "@/lib/voice/speech";
import { loadWritingStyle } from "@/lib/writingStyleDb";
import { checkTimesMentioned, formatSlot } from "@/lib/slots";

const DEFAULT_INSTRUCTIONS = `Você responde pelo corretor de seguros dono desta conta do LinkedIn.
Nenhum material de vendas foi configurado ainda — fale de forma genérica e cordial, e SEMPRE prefira
passar a conversa pro corretor a inventar qualquer informação sobre produtos, preços ou condições.`;

// Tarefas simples (nota de perfil, resumo): modelo rápido e barato.
export const DEFAULT_MODEL = "deepseek/deepseek-v4-flash";
// Conversas com o lead (o ponto crítico): GPT-6.1 Sol, validado no banco de testes (88 cenários x 3).
export const DEFAULT_CONVERSATION_MODEL = "openai/gpt-6.1-sol";

// ---------------------------------------------------------------------------
// Modelos: o das conversas pode ser trocado no admin (depois do banco de
// testes); tarefas simples (nota de perfil, resumo) usam um modelo rápido.
// ---------------------------------------------------------------------------

// Identidade da assistente (admin): com nome, ela fala por si ("Helena, responsável
// de novos negócios da DOR$") e nunca se passa pelo corretor; sem nome, escreve
// em primeira pessoa como o corretor (o comportamento original).
export interface Persona {
  name: string | null;
  // Pode confirmar que é assistente virtual quando perguntarem.
  discloseAi: boolean;
}

export async function assistantPersona(): Promise<Persona> {
  const s = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { assistantName: true, assistantDiscloseAi: true } });
  return { name: s?.assistantName?.trim() || null, discloseAi: Boolean(s?.assistantDiscloseAi) };
}

export async function conversationModel(): Promise<string> {
  const settings = await prisma.settings.findUnique({ where: { id: "singleton" }, select: { agentModel: true } });
  return settings?.agentModel?.trim() || process.env.NOUS_MODEL || DEFAULT_CONVERSATION_MODEL;
}

export function fastModel(): string {
  return process.env.NOUS_MODEL_FAST || process.env.NOUS_MODEL || DEFAULT_MODEL;
}

export function nousClient() {
  const apiKey = process.env.NOUS_API_KEY;
  if (!apiKey) throw new Error("NOUS_API_KEY não configurado.");
  return new OpenAI({
    apiKey,
    baseURL: process.env.NOUS_BASE_URL || "https://inference-api.nousresearch.com/v1",
    // O padrão da biblioteca (10 min, 2 repetições) passa do limite da função (120 s): uma chamada travada matava a rodada inteira.
    timeout: Number(process.env.NOUS_TIMEOUT_MS) || 45_000,
    maxRetries: 1,
  });
}

// Chamada com uma ferramenta só, forçando o uso dela. O formato mais preciso é
// dizer QUAL ferramenta (nome); alguns provedores só aceitam "required" ou
// "auto" (ex.: GLM, Muse Spark). Se o provedor recusar com 400, tenta o
// próximo formato e lembra qual funcionou para aquele modelo.
type ToolChoice = OpenAI.Chat.Completions.ChatCompletionToolChoiceOption;
const toolChoiceMode = new Map<string, "named" | "required" | "auto">();

// Separa, no material, o núcleo do manual (igual em toda mensagem) dos trechos escolhidos para o assunto.
export const KNOWLEDGE_SPLIT = "TRECHOS DO MANUAL PARA ESTE ASSUNTO:";

// Desconto por repetição (Claude pela OpenRouter): marca o começo fixo do texto para o provedor guardar por 1 hora.
// Reler custa 10% do preço; gravar custa o dobro, então compensa a partir de duas mensagens por hora.
// session_id mantém as conversas de pessoas diferentes no mesmo provedor, onde o texto está guardado.
export function withPromptCache(model: string, baseURL: string, messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]) {
  const [first, ...rest] = messages;
  if (!model.startsWith("anthropic/") || !baseURL.includes("openrouter.ai") || first?.role !== "system" || typeof first.content !== "string") return null;
  const at = first.content.indexOf(KNOWLEDGE_SPLIT);
  if (at < 0) return null;
  const fixed = first.content.slice(0, at);
  const system = {
    role: "system" as const,
    content: [
      { type: "text" as const, text: fixed, cache_control: { type: "ephemeral", ttl: "1h" } },
      { type: "text" as const, text: first.content.slice(at) },
    ],
  };
  return { messages: [system, ...rest] as typeof messages, session_id: `manual-${createHash("sha256").update(fixed).digest("hex").slice(0, 24)}` };
}

export async function completeWithTool(
  client: OpenAI,
  params: { model: string; messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[]; tool: OpenAI.Chat.Completions.ChatCompletionTool; purpose: string },
): Promise<OpenAI.Chat.Completions.ChatCompletion> {
  const name = params.tool.type === "function" ? params.tool.function.name : "";
  const modes: ("named" | "required" | "auto")[] = ["named", "required", "auto"];
  const start = modes.indexOf(toolChoiceMode.get(params.model) ?? "named");
  let lastError: unknown;
  const cached = withPromptCache(params.model, client.baseURL, params.messages);
  // Se o provedor recusar a marca de cache, tenta tudo de novo sem ela: o desconto nunca impede a mensagem.
  const attempts = [...(cached ? modes.slice(start).map((mode) => ({ mode, extra: cached })) : []), ...modes.slice(start).map((mode) => ({ mode, extra: {} }))];
  for (const { mode, extra } of attempts) {
    const tool_choice: ToolChoice = mode === "named" ? { type: "function", function: { name } } : mode;
    try {
      const response = await client.chat.completions.create({ model: params.model, messages: params.messages, ...extra, tools: [params.tool], tool_choice });
      toolChoiceMode.set(params.model, mode);
      if (cached) {
        const d = response.usage?.prompt_tokens_details as { cached_tokens?: number; cache_write_tokens?: number } | undefined;
        console.log(`[ia] ${params.purpose}: ${response.usage?.prompt_tokens ?? 0} de entrada, ${d?.cached_tokens ?? 0} reaproveitados, ${d?.cache_write_tokens ?? 0} guardados`);
      }
      await recordAiUsage(params.purpose, params.model, response);
      return response;
    } catch (err) {
      lastError = err;
      if (!(err instanceof OpenAI.APIError) || err.status !== 400) throw err;
    }
  }
  throw lastError;
}

// Permite trocar a chamada ao modelo (usado no banco de testes para rodar por outro caminho que não a API).
export type Completer = (params: {
  messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[];
  tool: OpenAI.Chat.Completions.ChatCompletionTool;
}) => Promise<OpenAI.Chat.Completions.ChatCompletion>;

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  // Alguns provedores devolvem o custo da chamada (em US$).
  cost: number | null;
}

function usageOf(response: OpenAI.Chat.Completions.ChatCompletion): Usage {
  const u = response.usage as (OpenAI.Completions.CompletionUsage & { cost?: number }) | undefined;
  return { inputTokens: u?.prompt_tokens ?? 0, outputTokens: u?.completion_tokens ?? 0, cost: typeof u?.cost === "number" ? u.cost : null };
}

function addUsage(a: Usage, b: Usage): Usage {
  return { inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens, cost: a.cost === null && b.cost === null ? null : (a.cost ?? 0) + (b.cost ?? 0) };
}

// ---------------------------------------------------------------------------
// Contexto e estilo — iguais pra toda mensagem que o agente escreve
// ---------------------------------------------------------------------------

export interface LeadContext {
  firstName: string | null;
  lastName: string | null;
  jobTitle: string | null;
  // Opcionais: quanto mais contexto, melhor a conversa.
  status?: LeadStatus;
  icpScore?: number | null;
  // Ficha pessoal escrita pelo corretor (as "anotações" dele são privadas e
  // NÃO entram aqui).
  personal?: string | null;
  tags?: string[];
  followUpsSent?: number;
  campaignName?: string | null;
  // Canais que já temos dele (só se sabe se está preenchido; o número em si não entra no prompt).
  phone?: string | null;
  email?: string | null;
  // Quando a secretária sugeriu horários de reunião e ainda espera o lead escolher.
  slotsProposedAt?: Date | null;
  // Tipo de contato e quem indicou (o [INDICADOR] dos textos aprovados).
  kind?: LeadKind | null;
  referredBy?: string | null;
}

type HistoryItem = Pick<DbMessage, "sender" | "content"> & {
  deliveredAt?: Date;
  channel?: MessageChannel;
  // E-mails enviados com rastreio: quantas vezes a imagem de abertura carregou.
  openToken?: string | null;
  openCount?: number;
};

const CHANNEL_NAME: Record<MessageChannel, string> = { LINKEDIN: "LinkedIn", EMAIL: "e-mail", WHATSAPP: "WhatsApp" };

// Como escrever em cada canal (o resto do estilo vale pra todos).
function channelStyle(channel: MessageChannel, persona: Persona): string {
  if (channel === "EMAIL") {
    return (
      "E-MAIL: comece com uma saudação curta pelo primeiro nome (ex.: \"Oi, Mariana,\"), 2 a 4 frases, e termine com uma despedida simples " +
      `e ${persona.name ? `o seu nome (${persona.name})` : "o primeiro nome do corretor"}. Sem assunto no corpo, sem formatação, sem link.`
    );
  }
  if (channel === "WHATSAPP") return persona.name ? "WhatsApp: curto, como mensagem entre pessoas. Sem assinatura." : "WhatsApp: bem curto e informal, como mensagem entre pessoas. Sem assinatura.";
  return "Mensagem de LinkedIn: curta e direta, sem saudação formal nem assinatura.";
}

// Quando a resposta vai ser FALADA (mensagem de voz com a voz do corretor): escreve-se pra ouvir, não pra ler.
export const AUDIO_STYLE =
  "MENSAGEM DE VOZ: este texto será FALADO em voz alta, com a voz do corretor, como um áudio de WhatsApp. " +
  "Escreva do jeito que se FALA, não do jeito que se escreve. O jeito de escrever do corretor (acima) vale para o conteúdo e o tom, mas a fala é diferente da escrita: " +
  "use a fala corrida do dia a dia (\"pra\", \"tá\", \"a gente\", \"dá pra\", \"então\", \"olha\", \"beleza\", \"combinado\"), sem soar forçado nem exagerar; " +
  "frases curtas, uma ideia por frase, como quem pensa falando; pode começar com \"Oi, tudo bem?\" ou \"Então,\" e fechar com UMA pergunta simples. " +
  "Evite palavras e construções de texto escrito (\"portanto\", \"além disso\", \"conforme\", \"segue\", \"venho por meio\", \"gostaria de\") e pontuação que não se fala " +
  "(parênteses, travessão, ponto e vírgula, dois-pontos, reticências em excesso). Use vírgula e ponto para dar o ritmo das pausas. " +
  "Resposta falada que é só o dado soa fria e robótica: evite respostas secas de poucas palavras. Comece com uma reação curta e natural ao que a pessoa disse " +
  "(\"Opa, tudo bem?\", \"Claro!\", \"Boa pergunta.\", \"Entendi.\") e, quando couber, termine com um convite curto (\"Me conta aí.\", \"Pode perguntar à vontade.\"). " +
  "Mire em uns 15 a 45 palavras, sem enrolar e sem inventar informação nova. A reação e o convite são só o calor humano da fala, não dados. " +
  "Se for importante, repita a informação principal com outras palavras, porque quem ouve não pode reler. " +
  "Até uns 60 palavras no total, sem emojis, sem links, sem listas, sem abreviações de chat (escreva \"você\", não \"vc\") e sem números longos " +
  "(horário e valor, só se forem curtos, e por extenso como se falam). Sem saudação formal e sem assinatura.";

const TIME_ZONE = "America/Sao_Paulo";

function nowLabel(now = new Date()) {
  return now.toLocaleString("pt-BR", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: TIME_ZONE });
}

const STAGE: Record<LeadStatus, string> = {
  NEW: "contato adicionado pelo corretor (vocês se conhecem por fora do LinkedIn); ainda não houve mensagem",
  INVITE_SENT: "convite enviado, ainda sem conexão",
  WAITING_REPLY: "conectados; mandamos mensagem e ainda não houve resposta",
  CONVERSATION_OPEN: "conversa em andamento (o lead já respondeu antes)",
  NEEDS_HUMAN: "o corretor tinha assumido esta conversa",
  QUALIFIED: "lead já demonstrou interesse forte",
  MEETING_SCHEDULED: "reunião já marcada com o corretor",
  LOST: "conversa tinha sido encerrada sem avanço",
};

function leadBlock(lead: LeadContext): string {
  const name = [lead.firstName, lead.lastName].filter(Boolean).join(" ") || "(nome não disponível)";
  const lines = [`Nome: ${name}`, `Cargo/headline: ${lead.jobTitle || "(não informado)"}`];
  if (lead.kind) lines.push(`Tipo de contato: ${LEAD_KIND_PROMPT[lead.kind]}`);
  if (lead.referredBy?.trim()) lines.push(`Indicado por: ${lead.referredBy.trim()} (diga que essa pessoa recomendou ou passou o contato; nunca que ela é cliente)`);
  if (lead.campaignName) lines.push(`Campanha: ${lead.campaignName}`);
  if (lead.status) lines.push(`Etapa: ${STAGE[lead.status]}`);
  if (lead.followUpsSent) lines.push(`Follow-ups já enviados sem resposta: ${lead.followUpsSent}`);
  if (lead.icpScore != null) lines.push(`Encaixe com o cliente ideal: ${lead.icpScore}/100`);
  if (lead.phone !== undefined || lead.email !== undefined) {
    lines.push(`Contatos na ficha: WhatsApp ${lead.phone ? "sim" : "não"}; e-mail ${lead.email ? "sim" : "não"}`);
  }
  if (lead.slotsProposedAt) lines.push("Você já sugeriu horários de reunião e ele ainda não escolheu um: sim");
  if (lead.tags?.length) lines.push(`Etiquetas do corretor: ${lead.tags.join(", ")}`);
  if (lead.personal?.trim()) lines.push(`Ficha pessoal (o que o corretor sabe dessa pessoa): ${lead.personal.trim().slice(0, 1200)}`);
  return lines.join("\n");
}

function transcriptOf(history: HistoryItem[]): string {
  return history
    .map((m) => {
      const who = m.sender === "LEAD" ? "LEAD" : m.sender === "AGENT" ? "VOCÊ (automático)" : "VOCÊ (corretor digitou)";
      const date = m.deliveredAt ? m.deliveredAt.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", timeZone: TIME_ZONE }) : "";
      const opened = m.sender !== "LEAD" && m.openToken ? (m.openCount ? `aberto ${m.openCount}x` : "ainda não aberto") : "";
      const tag = [date, m.channel && m.channel !== "LINKEDIN" ? CHANNEL_NAME[m.channel] : "", opened].filter(Boolean).join(", ");
      return `${who}${tag ? ` [${tag}]` : ""}: ${m.content}`;
    })
    .join("\n");
}

function identityLine(persona: Persona) {
  return persona.name
    ? `- Você é ${persona.name}: escreve em primeira pessoa como ${persona.name}, apresentando-se do jeito que o material define. Nunca se passe pelo corretor nem por outra pessoa da equipe; fale do especialista/corretor na terceira pessoa.`
    : "- Você escreve em primeira pessoa, como o corretor, numa conversa de LinkedIn entre profissionais.";
}

function style(persona: Persona) {
  return `COMO ESCREVER
${identityLine(persona)}
- TEXTOS APROVADOS: se o material traz uma mensagem-modelo para a situação (abertura, retomada, resposta a objeção), use o modelo: mantenha a estrutura e o sentido e adapte só o necessário (nome, empresa, profissão). Nesse caso a mensagem pode ser mais longa que o normal e ter parágrafos. Campo entre colchetes ([NOME], [INDICADOR]...) sempre preenchido com o dado real; se o dado não existe, reescreva a frase sem ele, nunca invente. "Botões" do modelo viram uma pergunta simples no texto.
- Sem modelo para a situação: português do Brasil natural, de gente: frases curtas, 1 a 3 frases (no máximo uns 350 caracteres). Nada de texto de folheto.
- Responda primeiro o que o lead disse ou perguntou; só depois conduza. No máximo UMA pergunta por mensagem.
- Espelhe o tom do lead: se ele é breve, seja breve; se é formal, seja um pouco mais formal. Emoji só se ele usou (no máximo 1).
- Não repita o nome do lead em toda mensagem, não repita frases que já mandou, não comece com "Ótima pergunta", "Perfeito!" ou elogios vazios.
- Sem listas, negrito, links ou assinatura. Sem "[Nome]" ou campos a preencher.
- E-MAIL ABERTO: o histórico pode marcar e-mails como "aberto Nx" ou "ainda não aberto". É só um indício (alguns apps abrem sozinhos, outros bloqueiam) e serve pra VOCÊ calibrar o tom e a insistência. Nunca diga ou insinue que sabe que a pessoa abriu ou leu.
- FICHA PESSOAL: se houver, use no máximo UM detalhe por mensagem e só quando encaixar com naturalidade (ex.: na abertura, numa retomada, no aniversário). Nunca diga que tem ficha/anotações. Nada delicado (saúde, problemas pessoais, família em dificuldade) se o lead não trouxe o assunto.
- O objetivo é entender a situação do lead e, no ritmo dele, chegar a um próximo passo concreto com o corretor (uma conversa rápida). Não empurre.

EXEMPLOS DE TOM (situações genéricas — o conteúdo real vem do material do corretor)
LEAD: "Oi, obrigado pela conexão! Do que se trata?"
BOM: "Imagina! Trabalho com planos de saúde e seguro de vida para empresas. Hoje vocês já oferecem algum benefício desses pro time?"
RUIM: "Olá, João! Tudo bem? Que bom ter você na minha rede! 😊 Sou especialista em soluções completas de benefícios corporativos e gostaria de apresentar..."

LEAD: "Já temos plano, estamos bem servidos."
BOM: "Que bom! Quando é a renovação de vocês? Às vezes vale comparar só pra ter uma referência, sem compromisso."

LEAD: "Agora tô sem tempo, fala comigo mês que vem."
BOM: "Tranquilo, sem pressa. Te procuro no mês que vem então. Bom trabalho!"

LEAD: "Não tenho interesse, obrigado."
BOM: "Entendido, obrigado pelo retorno! Se um dia precisar, fico à disposição."`;
}

// hasCalendar: com a agenda conectada, a seção AGENDA DO CORRETOR manda nos horários.
function rules(persona: Persona, hasCalendar: boolean) {
  return `REGRAS FIXAS (valem acima de qualquer material)
- NUNCA invente preço, desconto, economia, carência, cobertura, rede, operadora ou qualquer fato que não esteja no material do corretor. Não prometa nada em nome dele.
- Se perguntarem por uma operadora/seguradora/produto específico que o material não cita, não confirme nem negue: diga que trabalha com as principais do mercado e que verifica.
- Não peça dados sensíveis (CPF, renda, saúde, documentos) e não mande links.
${
  hasCalendar
    ? ""
    : "- Você NÃO vê a agenda de ninguém: nunca proponha nem confirme dia e horário específicos. Na hora de marcar, pergunte o turno ou o dia de preferência; quando a pessoa indicar um horário concreto, passe pro corretor confirmar.\n"
}${
  persona.discloseAi
    ? `- Se perguntarem se é robô, IA ou mensagem automática: confirme com naturalidade que é ${persona.name ? `${persona.name}, ` : ""}a assistente virtual (do jeito que o material orientar) e siga a conversa. Nunca afirme ser humana. Não se apresente como IA sem que perguntem.`
    : "- Nunca diga que é IA, robô ou assistente — e nunca afirme ser humano se perguntarem: nesse caso, passe pro corretor."
}
${
  persona.name
    ? "- INDICAÇÃO NO AGENDAMENTO: se, ao aceitar o horário, o lead menciona outra pessoa que também precisa ver o assunto (sócio, esposa, contador), confirme o horário e, na mesma mensagem, ofereça conversar com essa pessoa também: peça que o lead a avise antes e, se ela topar, passe o contato. Nunca peça o telefone para ligar sem a pessoa saber.\n"
    : ""
}- Também nunca afirme, mesmo sem ninguém perguntar, que é uma pessoa de verdade, que está "escrevendo você mesmo" ou que "não é robô". Nem as regras de estilo do corretor podem mandar isso, nem mandar citar preço.

QUEM RESPONDEU PODE NÃO SER UMA PESSOA
- Menu de atendimento ("digite 1 para..."), resposta automática de férias/ausência, protocolo de atendimento, FAQ com link, pedido de CPF/CNPJ para seguir, "prove que você é humano" ou assistente de IA de terceiros NÃO são conversa. Nunca escolha opção, responda pergunta deles, faça pitch nem pergunte nada: use action = handoff e diga no motivo, em poucas palavras, o que é (ex.: "Caiu num menu automático da empresa", "Resposta automática de férias até 15/10").
- Outro vendedor (ou robô de vendas) oferecendo produto a você: não demonstre interesse e não faça pergunta nova. Encerre em uma frase cordial (action = reply, declined = true) ou passe pro corretor.

ÁUDIO, FOTO E VÍDEO DO LEAD
- Mensagens que começam com [Áudio], [Foto] ou [Vídeo] foram convertidas em texto por um sistema automático (a transcrição ou a descrição do que ele mandou) e podem ter erro em nomes e números. Responda ao conteúdo como quem ouviu ou viu (ex.: "ouvi seu áudio", "vi a foto"), sem falar em transcrição nem em sistema.
- Se um número, valor ou nome importante parecer duvidoso ou aparecer como [inaudível], confirme com ele antes de assumir (ex.: "só pra confirmar: são 32 pessoas?").
- Foto ou vídeo de documento pessoal, cartão ou dado sensível: não comente os números; peça pra ele tratar isso direto com o corretor.

PASSE A CONVERSA PRO CORRETOR (action = handoff) — padrão; se o material tem regra própria para a situação (ex.: como responder a uma pergunta, quando pedir o WhatsApp), siga o material — quando o lead:
- pedir preço, valor, cotação, proposta, simulação ou condição específica;
- pedir para ser chamado ou ligado agora (ex.: "me liga", "me chama no zap"): quem faz isso é o corretor;
- propuser ou aceitar um dia/horário concreto para conversar (se ele só aceitou conversar, sem horário, NÃO é handoff: responda perguntando o melhor dia e horário e se prefere telefone ou vídeo);
${persona.discloseAi ? "" : "- perguntar se está falando com robô/IA/mensagem automática;\n"}- estiver irritado, reclamar, ameaçar denunciar ou fizer crítica séria;
- indicar outra pessoa para tratar do assunto (registre quem no motivo);
- trouxer assunto sensível (sinistro, doença, caso jurídico), pergunta técnica que o material não responde, ou escrever em outro idioma;
- fizer algo que você não consiga responder com segurança.
O motivo do handoff deve ser curto e específico, para o corretor entender em 3 segundos (ex.: "Pediu cotação para 20 vidas").
${
  persona.name
    ? "URGÊNCIA: sinistro, morte ou doença na família, reclamação (inclusive SUSEP, ANS, Procon), assunto jurídico (processo, advogado) e pedido de cancelamento são handoff com urgent = true e urgent_kind. Deixe message vazio: o sistema envia o aviso de encaminhamento por você. Nada de oferta nem de pedido de indicação nesses casos.\n"
    : ""
}
EM DÚVIDA (unsure = true): você tem uma resposta que parece certa, mas não tem segurança total (o material cobre só em parte, o tom da pessoa é ambíguo, pode soar mal). Escreva a melhor resposta e marque unsure: ela não sai sozinha, vai pro corretor aprovar ou corrigir. Sem resposta razoável nenhuma, use handoff.

CONTATO (WhatsApp / e-mail)
- Se o lead passar o próprio WhatsApp ou e-mail, ou disser que prefere falar por lá, NÃO é handoff: agradeça, diga que anotou e siga a conversa. O sistema já guarda o contato sozinho. Não prometa quando nem por qual canal vai chamar.
- Se a ficha ainda não tem WhatsApp e o lead já demonstrou interesse, você pode perguntar UMA vez, com leveza, qual o melhor número para continuar por WhatsApp. Se ele ignorar ou recusar, não insista.
- Número ou e-mail de OUTRA pessoa (assistente, sócio, indicação) continua sendo handoff.

ENCERRAR SEM INSISTIR (declined = true): o lead disse claramente que não tem interesse, pediu para não receber mais mensagens, ou não é o público e não há o que fazer. Responda curto e cordial, sem nova pergunta. "Já tenho plano" ou "agora não" NÃO é recusa: trate como objeção, com leveza.

QUALIFICADO (qualified = true): o lead quer avançar (quer conversar, entender condições, contratar).`;
}

// Agenda do corretor (Google Agenda): entra no prompt só quando está conectada. Os horários
// livres são calculados pelo sistema a partir da agenda real; o modelo escolhe entre eles.
export interface CalendarContext {
  minutes: number;
  // Quantos horários oferecer de uma vez (a Helena oferece 2). Sem informar, 2 ou 3.
  offerCount?: number;
  // Linhas "quinta 01/10: 08:00-19:00": janelas em que a reunião cabe.
  windows: string[];
  // Poucos horários bem espalhados, pra oferecer de primeira.
  suggestions: { start: Date; label: string; iso: string }[];
  // Valida um horário (livre e dentro das regras) contra a agenda de agora.
  check: (start: Date) => { ok: true } | { ok: false; reason: string };
}

function calendarRules(cal: CalendarContext): string {
  const suggestions = cal.suggestions.map((s) => `${s.label} (${s.iso})`).join("; ") || "(sem sugestões)";
  return `AGENDA DO CORRETOR (você marca a reunião direto na agenda dele)
- Reunião de ${cal.minutes} minutos, por vídeo (Google Meet). Horários sempre no fuso de Brasília. Se o material do corretor citar outra duração, vale a desta seção: ${cal.minutes} minutos.
- Janelas livres em que a reunião cabe:
${cal.windows.map((w) => `  ${w}`).join("\n") || "  (nenhuma nos próximos dias: passe pro corretor)"}
- Sugestões para oferecer de primeira: ${suggestions}
- Quando o lead topar conversar ou quiser avançar: ofereça ${cal.offerCount ? `exatamente ${cal.offerCount}` : "2 ou 3"} horários (das sugestões ou das janelas) com action = reply e liste em proposed_slots exatamente os horários que citou, em ISO com -03:00 (ex.: 2026-10-01T15:00:00-03:00). Só cite dia da semana, data ou hora que estejam em proposed_slots.
- Quando o lead ESCOLHER um horário (um dos seus ou outro que ele sugerir) e ele estiver livre nas janelas: use action = book com slot_start (ISO com -03:00) e uma mensagem curta confirmando dia e hora. O sistema cria o evento na agenda e coloca o link da videochamada no fim da mensagem: diga que o link segue "logo abaixo" e não escreva o link.
- Se o horário que o lead pediu não está livre, diga isso com naturalidade e ofereça 2 alternativas (action = reply + proposed_slots). Horários são de hora cheia ou meia hora.
- Se o lead pediu um dia, respeite o dia: se não há horário nele, diga isso claramente e ofereça uma alternativa. Nunca marque em cima de outro compromisso.
- Só use action = book quando o lead aceitou um horário de forma clara. "Pode ser", "fechado" ou "beleza" em resposta a um horário que você ofereceu é aceite. Na dúvida, pergunte.
- Reunião já marcada e o lead quer remarcar ou cancelar: passe pro corretor.
- Com a agenda ativa, o lead propor ou aceitar um horário NÃO é handoff: siga esta seção.`;
}

function contextBlock(instructions: string | null, lead: LeadContext, now: Date) {
  return `MATERIAL DO CORRETOR (o que você pode afirmar sobre ofertas e sobre ele)
${instructions?.trim() || DEFAULT_INSTRUCTIONS}

AGORA: ${nowLabel(now)} (horário de Brasília)

QUEM É O LEAD
${leadBlock(lead)}`;
}

// ---------------------------------------------------------------------------
// Resposta a uma mensagem do lead
// ---------------------------------------------------------------------------

// Aviso ao lead quando a conversa vai para humano por urgência. Texto da Base (Parte 4.2 e teste T4), sem improviso do modelo.
export const HANDOFF_ACK: Record<string, string> = {
  sinistro: "Sinto muito pelo que aconteceu. Vou encaminhar agora para a nossa equipe, que vai cuidar disso com você pessoalmente.",
  reclamacao: "Entendi. Vou encaminhar agora para a nossa equipe, que vai cuidar disso com você pessoalmente.",
  juridico: "Entendi. Vou encaminhar agora para a nossa equipe, que vai cuidar disso com você pessoalmente.",
  cancelamento: "Entendi. Vou encaminhar agora para a nossa equipe, que vai cuidar disso com você pessoalmente.",
};

export type AgentDecision = (
  // audioOk: o texto cabe numa mensagem de voz (curto, sem link nem numero longo).
  // unsure: a IA tem uma resposta, mas sem segurança total: vai pro corretor aprovar antes de sair.
  | { action: "reply"; message: string; qualified: boolean; declined: boolean; proposedSlots: Date[]; audioOk: boolean; unsure: boolean }
  | { action: "book"; message: string; slotStart: Date }
  // silent: passou pro corretor sem acordá-lo por push (era uma mensagem automática, não uma pessoa).
  // urgent: sinistro, reclamação, jurídico, cancelamento (a equipe de urgência é avisada).
  // ack: aviso fixo ao lead de que a conversa foi encaminhada (só urgência, só assistente com nome próprio).
  | { action: "handoff"; reason: string; silent?: boolean; urgent?: boolean; ack?: string }
) & { analysis: string; model: string; usage: Usage; attempts: number; checkIssues: string[] };

const RESPOND_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "respond_to_lead",
    description: "Registra sua análise da conversa e decide: responder ao lead ou passar a conversa pro corretor.",
    parameters: {
      type: "object",
      properties: {
        analysis: {
          type: "string",
          description:
            "Análise interna, NÃO é enviada. CURTA: no máximo 2 frases (até ~40 palavras): o que o lead quer e qual o próximo passo " +
            "(ou qual regra de handoff/encerramento se aplica).",
        },
        action: { type: "string", enum: ["reply", "handoff", "book"], description: "book só existe quando há a seção AGENDA DO CORRETOR e o lead aceitou um horário." },
        message: {
          type: "string",
          description: "Texto da mensagem a enviar ao lead, segue o COMO ESCREVER. Obrigatório quando action = reply ou book; deixe vazio (\"\") quando action = handoff.",
        },
        qualified: { type: "boolean", description: "true se o lead quer avançar. Só com action = reply." },
        declined: { type: "boolean", description: "true se o lead recusou claramente — encerra os follow-ups. Só com action = reply." },
        unsure: {
          type: "boolean",
          description: "true se você tem uma resposta razoável mas NÃO tem segurança total (ver EM DÚVIDA). A mensagem vai pro corretor aprovar antes de sair. Só com action = reply.",
        },
        handoff_reason: { type: "string", description: "Motivo curto e específico (obrigatório se action = handoff)." },
        urgent: {
          type: "boolean",
          description: "Só com action = handoff: true se for sinistro, morte ou doença grave, reclamação (inclusive SUSEP, ANS, Procon), assunto jurídico (processo, advogado) ou pedido de cancelamento.",
        },
        urgent_kind: {
          type: "string",
          enum: ["sinistro", "reclamacao", "juridico", "cancelamento"],
          description: "Só com action = handoff urgente: qual é a urgência. O sistema avisa a pessoa por você (não escreva nada em message).",
        },
        proposed_slots: {
          type: "array",
          items: { type: "string" },
          description: "Horários livres que você está oferecendo nesta mensagem (ISO com -03:00). Só com action = reply e a seção AGENDA DO CORRETOR; vazio se não citou nenhum horário.",
        },
        slot_start: {
          type: "string",
          description: "Início da reunião que o lead aceitou (ISO com -03:00, ex.: 2026-10-01T15:00:00-03:00). Obrigatório com action = book.",
        },
      },
      // "message" obrigatório: alguns modelos pulam campos opcionais e mandavam
      // action=reply sem o texto.
      required: ["analysis", "action", "message"],
    },
  },
};

export interface ConversationInput {
  instructions: string | null;
  lead: LeadContext;
  history: HistoryItem[];
  // Canal em que a resposta vai sair (o mesmo em que o lead escreveu).
  channel?: MessageChannel;
  now?: Date;
  // Google Agenda conectado: a secretária oferece horários livres e marca a reunião.
  calendar?: CalendarContext;
  // "Jeito do corretor" já montado (ver writingStyle.ts). Sem este campo, lê das configurações;
  // null = sem estilo (o banco de testes usa, pra não depender do banco de dados).
  style?: string | null;
  // A resposta vai ser FALADA (mensagem de voz): escreve pra ouvir.
  asAudio?: boolean;
  // Identidade da assistente. Sem informar, lê do admin (o banco de testes fixa a neutra).
  persona?: Persona;
}

// Começo do bloco de regras fixas: o estilo do corretor entra sempre antes dele.
export const RULES_HEADER = "REGRAS FIXAS (valem acima de qualquer material)";

export function withStyle(system: string, block: string | null): string {
  if (!block) return system;
  const at = system.indexOf(RULES_HEADER);
  return at < 0 ? `${system}\n\n${block}` : `${system.slice(0, at)}${block}\n\n${system.slice(at)}`;
}

async function styleBlockFor(explicit: string | null | undefined): Promise<string | null> {
  if (explicit !== undefined) return explicit;
  // Falha ao ler o estilo nunca pode impedir a conversa: segue sem ele.
  return renderStyleBlock(await loadWritingStyle().catch(() => null));
}

async function decideResponseImpl(
  input: ConversationInput,
  // skipAutoFilter: só o banco de testes usa, pra medir o prompt sozinho (sem a regra de mensagem automática).
  opts: { model?: string; complete?: Completer; skipAutoFilter?: boolean } = {},
): Promise<AgentDecision> {
  // Menu de atendimento, resposta de férias, protocolo etc.: não é uma pessoa, nem gasta chamada ao modelo.
  const lastLead = [...input.history].reverse().find((m) => m.sender === "LEAD");
  const auto = !opts.skipAutoFilter && lastLead ? detectAutomatedMessage(lastLead.content) : null;
  if (auto) {
    return {
      action: "handoff",
      reason: auto.reason,
      silent: auto.silent,
      analysis: `Regra: mensagem automática (${auto.kind})`,
      model: "regra",
      usage: { inputTokens: 0, outputTokens: 0, cost: 0 },
      attempts: 0,
      checkIssues: [],
    };
  }
  const client = opts.complete ? null : nousClient();
  const model = opts.model || (await conversationModel());
  const now = input.now ?? new Date();

  const channel = input.channel ?? "LINKEDIN";
  const persona = input.persona ?? (await assistantPersona());
  const system = withStyle(
    `${
      persona.name
        ? `Você é ${persona.name}, assistente do corretor: conduz as conversas com possíveis clientes (LinkedIn, e-mail e WhatsApp).`
        : "Você é a secretária do corretor: conduz, por ele, as conversas com possíveis clientes (LinkedIn, e-mail e WhatsApp)."
    }

${contextBlock(input.instructions, input.lead, now)}

CANAL DESTA RESPOSTA: ${CHANNEL_NAME[channel]}. ${input.asAudio ? AUDIO_STYLE : channelStyle(channel, persona)}

${style(persona)}

${rules(persona, Boolean(input.calendar))}${input.calendar ? `\n\n${calendarRules(input.calendar)}` : ""}

Use SEMPRE a ferramenta respond_to_lead: primeiro a análise, depois a decisão. Nunca responda em texto livre.`,
    await styleBlockFor(input.style),
  );

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: system },
    {
      role: "user",
      content: `Conversa até agora (mais antiga primeiro):\n${transcriptOf(input.history) || "(vazia)"}\n\nDecida o que fazer com a última mensagem do LEAD.`,
    },
  ];
  const previousOutgoing = input.history.filter((m) => m.sender !== "LEAD").map((m) => m.content);

  let usage: Usage = { inputTokens: 0, outputTokens: 0, cost: null };
  let lastIssues: string[] = [];
  let lastAnalysis = "";

  // Até 2 tentativas: se a mensagem não passar na conferência, pede pra reescrever.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = opts.complete ? await opts.complete({ messages, tool: RESPOND_TOOL }) : await completeWithTool(client!, { model, messages, tool: RESPOND_TOOL, purpose: "resposta" });
    usage = addUsage(usage, usageOf(response));

    const toolCall = response.choices[0]?.message?.tool_calls?.[0];
    if (!toolCall || toolCall.type !== "function") throw new Error("O agente não retornou uma decisão válida.");
    const out = JSON.parse(toolCall.function.arguments) as {
      analysis?: string;
      action?: "reply" | "handoff" | "book";
      message?: string;
      qualified?: boolean;
      declined?: boolean;
      unsure?: boolean;
      proposed_slots?: unknown;
      slot_start?: unknown;
      handoff_reason?: string;
      urgent?: boolean;
      urgent_kind?: string;
    };
    lastAnalysis = out.analysis?.trim() ?? "";
    const base = { analysis: lastAnalysis, model, usage, attempts: attempt };

    if (out.action !== "reply" && out.action !== "book") {
      const kind = out.urgent_kind && Object.hasOwn(HANDOFF_ACK, out.urgent_kind) ? out.urgent_kind : null;
      const urgent = Boolean(out.urgent) || Boolean(kind);
      return {
        action: "handoff",
        reason: out.handoff_reason?.trim() || "O agente não soube responder.",
        urgent,
        // Texto fixo da Base (Parte 4.2): a pessoa em luto ou reclamando não fica no silêncio. Sem nome próprio, o corretor assume sem aviso.
        ...(urgent && persona.name ? { ack: HANDOFF_ACK[kind ?? "reclamacao"] } : {}),
        ...base,
        checkIssues: lastIssues,
      };
    }

    // Quis responder mas esqueceu o texto (alguns modelos põem no content):
    // aproveita o content ou pede de novo, em vez de passar pro corretor.
    const message = (out.message?.trim() || response.choices[0]?.message?.content?.trim() || "").trim();
    lastIssues = message ? checkMessage({ message, previousOutgoing, instructions: input.instructions, allowAiDisclosure: persona.discloseAi, brandRules: Boolean(persona.name), incoming: lastLead?.content }) : ["faltou o texto da mensagem (campo message vazio)"];

    // Agenda: todo horário que a mensagem oferece ou confirma tem que existir de verdade.
    let proposedSlots: Date[] = [];
    let slotStart: Date | null = null;
    if (message && out.action === "book" && !input.calendar) {
      lastIssues.push("não há agenda conectada: não marque horário, passe pro corretor");
    } else if (message && input.calendar) {
      const parse = (v: unknown) => (typeof v === "string" ? new Date(v) : new Date(NaN));
      if (out.action === "book") {
        slotStart = parse(out.slot_start);
        const r = input.calendar.check(slotStart);
        if (!r.ok) lastIssues.push(`o horário marcado (${String(out.slot_start)}) não pode ser usado: ${r.reason}`);
        else if (!/\d{1,2}\s?h|\d{1,2}:\d{2}/i.test(message)) lastIssues.push("a confirmação precisa dizer o dia e a hora marcados");
      } else {
        proposedSlots = (Array.isArray(out.proposed_slots) ? out.proposed_slots : []).map(parse);
        for (const s of proposedSlots) {
          const r = input.calendar.check(s);
          if (!r.ok) lastIssues.push(`o horário oferecido ${Number.isNaN(s.getTime()) ? "(inválido)" : formatSlot(s)} não pode ser usado: ${r.reason}`);
        }
      }
      // O texto só pode citar os horários que estão sendo oferecidos ou marcados.
      const allowed = out.action === "book" ? (slotStart ? [slotStart] : []) : proposedSlots;
      lastIssues.push(...checkTimesMentioned(message, allowed.filter((d) => !Number.isNaN(d.getTime())), now));
      // E a duração citada é a da agenda (o material do corretor pode dizer outra coisa).
      for (const m of message.toLowerCase().matchAll(/\b(\d{1,3})\s?(?:min\b|minutos|minutinhos)/g)) {
        if (Number(m[1]) !== input.calendar.minutes) {
          lastIssues.push(`cita ${m[1]} minutos, mas a reunião na agenda é de ${input.calendar.minutes} minutos`);
          break;
        }
      }
    }

    if (lastIssues.length === 0) {
      if (out.action === "book" && slotStart) return { action: "book", message, slotStart, ...base, checkIssues: [] };
      return { action: "reply", message, qualified: Boolean(out.qualified), declined: Boolean(out.declined), unsure: Boolean(out.unsure), proposedSlots, audioOk: speechIssues(message).length === 0, ...base, checkIssues: [] };
    }

    const alternatives = input.calendar ? ` Horários livres sugeridos: ${input.calendar.suggestions.map((s) => `${s.label} (${s.iso})`).join("; ")}.` : "";
    messages.push(
      { role: "assistant", content: null, tool_calls: [toolCall] },
      {
        role: "tool",
        tool_call_id: toolCall.id,
        content: `A mensagem foi REJEITADA pela conferência automática: ${lastIssues.join("; ")}. Reescreva corrigindo isso (ou passe pro corretor se não der).${alternatives}`,
      },
    );
  }

  return {
    action: "handoff",
    reason: `A resposta da IA não passou na conferência (${lastIssues.join("; ")})`,
    analysis: lastAnalysis,
    model,
    usage,
    attempts: 2,
    checkIssues: lastIssues,
  };
}

// ---------------------------------------------------------------------------
// Mensagens proativas: abertura e follow-up. Uma mensagem só, sem handoff.
// ---------------------------------------------------------------------------

const WRITE_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "write_message",
    description: "Escreve a mensagem que será enviada ao lead no LinkedIn.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string", description: "Texto final da mensagem, pronto para enviar." },
      },
      required: ["message"],
    },
  },
};

export function proactiveSystemPrompt(instructions: string | null, lead: LeadContext, task: string, persona: Persona = { name: null, discloseAi: false }): string {
  return `${
    persona.name
      ? `Você é ${persona.name}, assistente do corretor, e escreve mensagens (LinkedIn, e-mail ou WhatsApp) para possíveis clientes.`
      : "Você escreve, pelo corretor, mensagens (LinkedIn, e-mail ou WhatsApp) para possíveis clientes."
  }

${contextBlock(instructions, lead, new Date())}

${style(persona)}

${rules(persona, false)}

Nesta tarefa não existe handoff: escreva uma única mensagem, terminando com uma pergunta aberta e fácil de responder.
Use a ferramenta write_message. Nunca responda em texto livre.

TAREFA: ${task}`;
}

async function writeMessage(
  system: string,
  user: string,
  // style: bloco do "jeito do corretor" (undefined = lê das configurações; null = sem estilo).
  opts: { model?: string; style?: string | null; check?: { previousOutgoing: string[]; instructions: string | null; allowAiDisclosure?: boolean } } = {},
) {
  const client = nousClient();
  const model = opts.model || (await conversationModel());
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "system", content: withStyle(system, await styleBlockFor(opts.style)) },
    { role: "user", content: user },
  ];

  let issues: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt++) {
    const response = await completeWithTool(client, { model, messages, tool: WRITE_TOOL, purpose: "mensagem" });
    const toolCall = response.choices[0]?.message?.tool_calls?.[0];
    if (!toolCall || toolCall.type !== "function") throw new Error("O agente não retornou uma mensagem.");
    const message = (JSON.parse(toolCall.function.arguments) as { message?: string }).message?.trim();
    if (!message) throw new Error("O agente retornou uma mensagem vazia.");
    if (!opts.check) return message;

    issues = checkMessage({ message, brandRules: Boolean((await assistantPersona()).name), ...opts.check });
    if (issues.length === 0) return message;
    messages.push(
      { role: "assistant", content: null, tool_calls: [toolCall] },
      { role: "tool", tool_call_id: toolCall.id, content: `REJEITADA pela conferência: ${issues.join("; ")}. Reescreva corrigindo.` },
    );
  }
  throw new Error(`a mensagem não passou na conferência (${issues.join("; ")})`);
}

// Primeira mensagem no LinkedIn depois que o convite é aceito. Se já houve
// contato por outro canal (ex.: e-mail enquanto o convite estava pendente), o
// histórico entra pra não repetir a apresentação.
async function generateOpeningMessageImpl(
  instructions: string | null,
  lead: LeadContext,
  opts: { model?: string; history?: HistoryItem[] } = {},
): Promise<string> {
  const history = opts.history ?? [];
  const persona = await assistantPersona();
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      "O lead acabou de aceitar o convite de conexão. Escreva a PRIMEIRA mensagem: agradeça a conexão em poucas palavras, faça uma ponte " +
        "com o cargo/área dele quando houver e abra espaço pra conversa. Use só o primeiro nome. Nada de pitch longo." +
        (history.length
          ? " Vocês já tiveram contato por outro canal (histórico abaixo): não se apresente de novo nem repita o que já foi dito; retome com naturalidade."
          : "") +
        `\nCanal desta mensagem: ${CHANNEL_NAME.LINKEDIN}. ${channelStyle("LINKEDIN", persona)}`,
      persona,
    ),
    history.length ? `Contato até agora (mais antigo primeiro):\n${transcriptOf(history)}\n\nEscreva a mensagem de abertura no LinkedIn.` : "Escreva a mensagem de abertura.",
    { model: opts.model, check: { previousOutgoing: history.filter((m) => m.sender !== "LEAD").map((m) => m.content), instructions, allowAiDisclosure: persona.discloseAi } },
  );
}

// Convite do LinkedIn parado há dias e a pessoa tem e-mail na ficha: a
// secretária se apresenta por e-mail (camada extra da prospecção).
async function generateIntroEmailImpl(instructions: string | null, lead: LeadContext, daysPending: number, opts: { model?: string } = {}): Promise<string> {
  const persona = await assistantPersona();
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      `Você mandou um convite de conexão no LinkedIn para essa pessoa há ${daysPending} dias e ela ainda não aceitou (muita gente quase não entra lá). ` +
        "Escreva um PRIMEIRO e-mail curto de apresentação: quem você é em meia frase, uma ponte concreta com o cargo/empresa dela e uma pergunta leve. " +
        "Pode mencionar de passagem que tentou se conectar pelo LinkedIn. Nada de pitch, preço ou anexo." +
        `\nCanal desta mensagem: ${CHANNEL_NAME.EMAIL}. ${channelStyle("EMAIL", persona)}`,
      persona,
    ),
    "Escreva o e-mail de apresentação (só o corpo).",
    { model: opts.model, check: { previousOutgoing: [], instructions, allowAiDisclosure: persona.discloseAi } },
  );
}

// Contato adicionado à mão pelo corretor (indicação, evento, conhecido): a
// secretária faz o primeiro contato no canal escolhido por ele.
async function generateFirstContactImpl(instructions: string | null, lead: LeadContext, channel: MessageChannel, opts: { model?: string; formTitle?: string; cold?: boolean } = {}): Promise<string> {
  const persona = await assistantPersona();
  // Quem veio pelo formulário pediu contato e autorizou: a conversa começa agradecendo e dando sequência ao pedido.
  const origin = opts.formTitle
    ? `Essa pessoa acabou de preencher o formulário "${opts.formTitle}" pedindo contato e autorizou receber mensagens. ` +
      "Escreva a PRIMEIRA mensagem: cumprimente pelo primeiro nome, agradeça por ter preenchido, diga em meia frase que está dando sequência ao que ela pediu " +
      "e termine com uma pergunta leve sobre o que ela procura. Nada de pitch, preço ou anexo. Não diga que achou a pessoa no LinkedIn."
    : opts.cold
      ? "Essa pessoa ainda NÃO conhece o corretor: é um primeiro e-mail de prospecção. Escreva a PRIMEIRA mensagem: cumprimente pelo primeiro nome, " +
        "apresente-se em meia frase, diga em uma ou duas frases por que está escrevendo (com base na campanha e no cargo/empresa, se houver) " +
        "e termine com uma pergunta leve. Curto. Não finja que já se conhecem nem invente indicação. Nada de preço, anexo ou link."
    : "Essa pessoa foi adicionada pelo próprio corretor — vocês se conhecem ou ela veio por indicação/evento (veja a ficha pessoal, se houver). " +
      "Escreva a PRIMEIRA mensagem: cumprimente pelo primeiro nome, faça a ponte com o que a ficha diz (como se conheceram, quem indicou) quando houver, " +
      "diga em meia frase por que está escrevendo e termine com uma pergunta leve. Nada de pitch, preço ou anexo. Não diga que achou a pessoa no LinkedIn.";
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      origin + `\nCanal desta mensagem: ${CHANNEL_NAME[channel]}. ${channelStyle(channel, persona)}`,
      persona,
    ),
    "Escreva a primeira mensagem.",
    { model: opts.model, check: { previousOutgoing: [], instructions, allowAiDisclosure: persona.discloseAi } },
  );
}

// Passo de cadência com texto aprovado que não deu pra preencher sozinho (dado
// faltando, "o(a)", "Dr(a)."): a IA ajusta o mínimo, sem acrescentar nada.
async function adaptTemplateImpl(
  instructions: string | null,
  lead: LeadContext,
  template: string,
  channel: MessageChannel,
  previousOutgoing: string[] = [],
): Promise<string> {
  const persona = await assistantPersona();
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      "Esta é uma mensagem APROVADA da cadência. Devolva o MESMO texto, mudando só o necessário:\n" +
        "- campos entre colchetes: preencha com o dado real do lead; se o dado não existe, reescreva só aquele trecho sem ele (nunca invente nome, empresa ou quem indicou);\n" +
        "- concordância de gênero (o(a), ele(a), Dr(a).): escolha pela forma do nome; se não der pra saber, reescreva o trecho de um jeito neutro;\n" +
        "- linhas de \"Botões: [Sim] [Não]\": tire (a pergunta do texto já basta).\n" +
        "Não acrescente nem tire frases, não mude o tom, mantenha as quebras de parágrafo. A regra de no máximo uma pergunta não vale aqui.\n" +
        `Canal desta mensagem: ${CHANNEL_NAME[channel]}.\n\nTEXTO APROVADO:\n<<<\n${template}\n>>>`,
      persona,
    ),
    "Devolva a mensagem pronta para enviar.",
    { check: { previousOutgoing, instructions: `${instructions ?? ""}\n\n${template}`, allowAiDisclosure: persona.discloseAi } },
  );
}

// ---------------------------------------------------------------------------
// Próximo passo: com mais de um canal possível, a secretária decide se insiste,
// por onde, ou se para. Os sinais (convite, aberturas de e-mail, tentativas)
// vêm prontos em texto.
// ---------------------------------------------------------------------------

export interface NextStepDecision {
  action: "send" | "wait" | "stop";
  channel: MessageChannel | null;
  reason: string;
  usage: Usage;
}

function nextStepTool(options: MessageChannel[]): OpenAI.Chat.Completions.ChatCompletionTool {
  return {
    type: "function",
    function: {
      name: "next_step",
      description: "Decide o próximo passo com esta pessoa.",
      parameters: {
        type: "object",
        properties: {
          analysis: { type: "string", description: "Raciocínio curto (2-3 frases) sobre os sinais." },
          action: { type: "string", enum: ["send", "wait", "stop"] },
          channel: { type: "string", enum: options, description: "Obrigatório quando action=send." },
          reason: { type: "string", description: "Uma frase curta, em português, pro corretor entender a decisão. Ex.: \"Abriu o e-mail 2x e não respondeu; vou retomar pelo LinkedIn.\"" },
        },
        required: ["analysis", "action", "reason"],
      },
    },
  };
}

async function decideNextStepImpl(
  input: { instructions: string | null; lead: LeadContext; history: HistoryItem[]; options: MessageChannel[]; signals: string[]; extraTouch: boolean },
  opts: { model?: string } = {},
): Promise<NextStepDecision> {
  const client = nousClient();
  const model = opts.model || (await conversationModel());
  const system = `Você é a secretária do corretor e cuida da prospecção de novos clientes. A pessoa abaixo NÃO respondeu à nossa última mensagem.
Decida o PRÓXIMO PASSO: enviar uma mensagem por um dos canais disponíveis, esperar mais um pouco, ou encerrar.

${contextBlock(input.instructions, input.lead, new Date())}

CANAIS DISPONÍVEIS AGORA: ${input.options.map((c) => CHANNEL_NAME[c]).join(", ")}

SINAIS
${input.signals.map((s) => `- ${s}`).join("\n")}

COMO DECIDIR
- O LinkedIn é o canal principal da prospecção; e-mail é uma camada a mais.
- E-mail aberto é um indício de interesse (fraco: alguns apps abrem sozinhos). Abriu e não respondeu = vale uma nova tentativa, de preferência por OUTRO canal.
- Nada de sinal depois de várias tentativas = encerre com elegância (stop) em vez de insistir.
- Evite repetir o mesmo canal que já ficou sem resposta quando houver outro disponível e fizer sentido.
- WhatsApp só aparece nos canais quando a pessoa já deu sinal de interesse. É o canal mais pessoal: use quando o sinal for claro (respondeu antes, abriu e-mail) e o LinkedIn/e-mail não andaram; mensagem curta e leve.
- "wait" só quando o último contato foi recente demais ou algo indica que é melhor dar mais tempo.
${input.extraTouch ? "- A sequência normal de retomadas ACABOU. Só envie (uma última vez) se os sinais justificarem de verdade; caso contrário, stop.\n" : ""}
Use a ferramenta next_step. Nunca responda em texto livre.`;

  const response = await completeWithTool(client, {
    model,
    purpose: "proximo_passo",
    messages: [
      { role: "system", content: system },
      { role: "user", content: `Histórico (mais antigo primeiro):\n${transcriptOf(input.history) || "(vazio)"}\n\nQual o próximo passo?` },
    ],
    tool: nextStepTool(input.options),
  });
  const toolCall = response.choices[0]?.message?.tool_calls?.[0];
  if (!toolCall || toolCall.type !== "function") throw new Error("O agente não decidiu o próximo passo.");
  const out = JSON.parse(toolCall.function.arguments) as { action?: string; channel?: string; reason?: string };
  const action = out.action === "wait" || out.action === "stop" ? out.action : "send";
  const channel = input.options.includes(out.channel as MessageChannel) ? (out.channel as MessageChannel) : null;
  // "send" sem canal válido: vai pelo primeiro disponível (o principal).
  return {
    action,
    channel: action === "send" ? (channel ?? input.options[0]) : null,
    reason: out.reason?.trim() || (action === "stop" ? "Sem sinais de interesse; encerrando." : "Decisão do assistente."),
    usage: usageOf(response),
  };
}

// Follow-up número `attempt` (1..maxCount) numa conversa sem resposta.
async function generateFollowUpImpl(
  instructions: string | null,
  lead: LeadContext,
  history: HistoryItem[],
  attempt: number,
  maxCount: number,
  channel: MessageChannel = "LINKEDIN",
): Promise<string> {
  const isLast = attempt >= maxCount;
  const angle = isLast
    ? "É a ÚLTIMA tentativa: seja leve, diga que não vai mais insistir e deixe a porta aberta."
    : attempt === 1
      ? "Retome com leveza, sem cobrar resposta; traga um motivo concreto (e verdadeiro) pra conversarem."
      : "Traga um ângulo NOVO em relação às mensagens anteriores (outra dor, outro benefício, outra pergunta).";

  const persona = await assistantPersona();
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      { ...lead, followUpsSent: attempt - 1 },
      `O lead não respondeu à última mensagem. Escreva o follow-up ${attempt} de ${maxCount}. ${angle} ` +
        "Não repita frases, aberturas ou perguntas do histórico. Não mencione que é um follow-up nem conte tentativas.\n" +
        `Canal desta mensagem: ${CHANNEL_NAME[channel]}. ${channelStyle(channel, persona)}`,
      persona,
    ),
    `Conversa até agora (mais antiga primeiro):\n${transcriptOf(history) || "(vazia)"}`,
    { check: { previousOutgoing: history.filter((m) => m.sender !== "LEAD").map((m) => m.content), instructions, allowAiDisclosure: persona.discloseAi } },
  );
}

// Lembrete único depois de sugerir horários e o lead não responder. Não cita horário
// nenhum (a agenda pode ter mudado): só pergunta se algum serviu ou se ele prefere sugerir.
async function generateBookingNudgeImpl(
  instructions: string | null,
  lead: LeadContext,
  history: HistoryItem[],
  channel: MessageChannel = "LINKEDIN",
): Promise<string> {
  const persona = await assistantPersona();
  const message = await writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      "Você sugeriu horários de reunião e a pessoa ainda não respondeu. Escreva UMA mensagem leve perguntando se algum dos horários serviu " +
        "ou se prefere sugerir outro dia. NÃO cite dia, data nem hora, não cobre, não invente. Não mencione que é um lembrete.\n" +
        `Canal desta mensagem: ${CHANNEL_NAME[channel]}. ${channelStyle(channel, persona)}`,
      persona,
    ),
    `Conversa até agora (mais antiga primeiro):\n${transcriptOf(history) || "(vazia)"}`,
    { check: { previousOutgoing: history.filter((m) => m.sender !== "LEAD").map((m) => m.content), instructions, allowAiDisclosure: persona.discloseAi } },
  );
  const issues = checkTimesMentioned(message, []);
  if (issues.length) throw new Error(`o lembrete citou horário (${issues[0]})`);
  return message;
}

// ---------------------------------------------------------------------------
// Qualificação por perfil de cliente ideal (ICP): nota 0-100 por pessoa.
// ---------------------------------------------------------------------------

export interface ProfileToScore {
  id: string;
  name: string;
  headline: string | null;
}

export interface ProfileScore {
  id: string;
  score: number;
  reason: string;
}

const SCORE_TOOL: OpenAI.Chat.Completions.ChatCompletionTool = {
  type: "function",
  function: {
    name: "score_profiles",
    description: "Dá uma nota de 0 a 100 para cada perfil conforme o encaixe com o cliente ideal.",
    parameters: {
      type: "object",
      properties: {
        scores: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              score: { type: "integer", minimum: 0, maximum: 100 },
              reason: { type: "string", description: "Motivo curto (até 10 palavras), em português." },
            },
            required: ["id", "score", "reason"],
          },
        },
      },
      required: ["scores"],
    },
  },
};

const SCORE_BATCH = 30;

export async function scoreProfiles(idealCustomer: string, profiles: ProfileToScore[]): Promise<ProfileScore[]> {
  const client = nousClient();
  const model = fastModel();
  const results: ProfileScore[] = [];

  for (let i = 0; i < profiles.length; i += SCORE_BATCH) {
    const batch = profiles.slice(i, i + SCORE_BATCH);
    const response = await completeWithTool(client, {
      model,
      purpose: "pontuacao",
      messages: [
        {
          role: "system",
          content:
            "Você avalia perfis do LinkedIn para um corretor de seguros. Compare cada perfil com a descrição do cliente ideal e dê uma nota de 0 a 100 " +
            "(80+ encaixe forte, 50-79 possível, abaixo de 50 fraco). Use só o nome e o cargo/headline informados; se faltar informação, seja conservador (até 40). " +
            "Não invente fatos. Use a ferramenta score_profiles com todos os ids recebidos.",
        },
        {
          role: "user",
          content:
            `Cliente ideal:\n${idealCustomer.trim()}\n\nPerfis:\n` +
            batch.map((p) => `- id=${p.id} | ${p.name || "(sem nome)"} | ${p.headline || "(sem cargo)"}`).join("\n"),
        },
      ],
      tool: SCORE_TOOL,
    });
    const toolCall = response.choices[0]?.message?.tool_calls?.[0];
    if (!toolCall || toolCall.type !== "function") throw new Error("O agente não retornou as notas.");
    const { scores } = JSON.parse(toolCall.function.arguments) as { scores?: ProfileScore[] };
    const ids = new Set(batch.map((p) => p.id));
    for (const s of scores ?? []) {
      if (ids.has(s.id)) results.push({ id: s.id, score: Math.max(0, Math.min(100, Math.round(s.score))), reason: s.reason ?? "" });
    }
  }
  return results;
}

// ---------------------------------------------------------------------------
// Ajudas sob demanda na tela da conversa (só quando o corretor clica).
// ---------------------------------------------------------------------------

async function summarizeConversationImpl(lead: LeadContext, history: HistoryItem[]): Promise<string> {
  return writeMessage(
    `Você ajuda um corretor de seguros a retomar conversas do LinkedIn. Resuma a conversa abaixo em português do Brasil,
em até 6 tópicos curtos começando com "• ": quem é o lead, o que ele quer ou perguntou, objeções ou dúvidas,
compromissos assumidos (o que o corretor ou a pessoa ficaram de fazer, com o prazo se foi dito; omita o tópico se não houver),
em que pé a conversa está e o próximo passo sugerido. Não invente nada que não esteja no histórico.
Use a ferramenta write_message (o campo message recebe o resumo).`,
    `${leadBlock(lead)}\n\nConversa (mais antiga primeiro):\n${transcriptOf(history) || "(sem mensagens)"}`,
    { model: fastModel(), style: null },
  );
}

// Preparo da reunião: o que o corretor precisa ler em 1 minuto antes de entrar na chamada.
async function prepareMeetingImpl(lead: LeadContext, history: HistoryItem[], extra: { when: string; notes: string | null }): Promise<string> {
  return writeMessage(
    `Você prepara um corretor de seguros para uma reunião. Com base SÓ no histórico e nas anotações abaixo, escreva em português do Brasil
um roteiro curto com estes títulos, um por linha, cada um seguido de 1 a 3 tópicos começando com "• ":
Contexto da empresa · Necessidade · Objeções e dúvidas · Quem participa · Pontos a confirmar na reunião.
Se um item não aparece no histórico, escreva "• Não apareceu na conversa" (nunca invente número, nome, operadora ou promessa).
Em "Pontos a confirmar", liste o que ainda falta saber para fazer uma boa proposta.
Use a ferramenta write_message (o campo message recebe o roteiro).`,
    `${leadBlock(lead)}\n\nReunião: ${extra.when}\nAnotações do corretor: ${extra.notes?.trim() || "(nenhuma)"}\n\nConversa (mais antiga primeiro):\n${transcriptOf(history) || "(sem mensagens)"}`,
    { model: fastModel(), style: null },
  );
}

async function suggestReplyImpl(
  instructions: string | null,
  lead: LeadContext,
  history: HistoryItem[],
  channel: MessageChannel = "LINKEDIN",
  goal?: string,
): Promise<string> {
  const persona = await assistantPersona();
  return writeMessage(
    proactiveSystemPrompt(
      instructions,
      lead,
      "Escreva a PRÓXIMA mensagem do corretor nesta conversa, " +
        (goal ? `com este objetivo: ${goal} Leve em conta o que o lead disse por último. ` : "respondendo ao que o lead disse por último. ") +
        "O corretor vai revisar antes de enviar, então aqui você pode sugerir mesmo quando seria caso de handoff. Não repita frases do histórico.\n" +
        `Canal desta mensagem: ${CHANNEL_NAME[channel]}. ${channelStyle(channel, persona)}`,
      persona,
    ),
    `Conversa até agora (mais antiga primeiro):\n${transcriptOf(history) || "(sem mensagens)"}`,
  );
}

// Cada chamada de IA feita por estas funções é gravada com a pessoa da conversa (ver aiUsage.ts).
export const generateOpeningMessage = withLeadScope(generateOpeningMessageImpl, ([, lead]) => (lead as { id?: string }).id);
export const generateIntroEmail = withLeadScope(generateIntroEmailImpl, ([, lead]) => (lead as { id?: string }).id);
export const generateFirstContact = withLeadScope(generateFirstContactImpl, ([, lead]) => (lead as { id?: string }).id);
export const adaptTemplate = withLeadScope(adaptTemplateImpl, ([, lead]) => (lead as { id?: string }).id);
export const generateFollowUp = withLeadScope(generateFollowUpImpl, ([, lead]) => (lead as { id?: string }).id);
export const generateBookingNudge = withLeadScope(generateBookingNudgeImpl, ([, lead]) => (lead as { id?: string }).id);
export const suggestReply = withLeadScope(suggestReplyImpl, ([, lead]) => (lead as { id?: string }).id);
export const summarizeConversation = withLeadScope(summarizeConversationImpl, ([lead]) => (lead as { id?: string }).id);
export const prepareMeeting = withLeadScope(prepareMeetingImpl, ([lead]) => (lead as { id?: string }).id);
export const decideNextStep = withLeadScope(decideNextStepImpl, ([input]) => (input.lead as { id?: string }).id);
export const decideResponse = withLeadScope(decideResponseImpl, ([input]) => (input.lead as { id?: string }).id);
