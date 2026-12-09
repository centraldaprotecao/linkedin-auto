// Confere as regras das caixas de envio (aquecimento, rodízio, e-mail devolvido) e a cifra da senha. Sem banco e sem rede.
// Uso: npx tsx scripts/test-mailboxes.ts
import assert from "node:assert/strict";
import { chooseMailbox, countSendDays, effectiveLimit, parseBounce, presetFor, rampDays, remainingToday, startOfDaySP, totalRemainingToday, type MailboxLike } from "../src/lib/mailboxPolicy";
import { open, seal } from "../src/lib/secretBox";

const at = (iso: string) => new Date(iso);
const mb = (id: string, started: string, extra: Partial<MailboxLike> = {}): MailboxLike => ({ id, status: "ACTIVE", dailyLimit: 25, startedAt: at(started), sendDays: 200, ...extra });

// Dia de São Paulo: 02:00Z ainda é o dia anterior.
assert.equal(startOfDaySP(at("2026-10-15T02:00:00Z")).toISOString(), "2026-10-14T03:00:00.000Z");
assert.equal(startOfDaySP(at("2026-10-15T14:00:00Z")).toISOString(), "2026-10-15T03:00:00.000Z");

// Aquecimento: 5 sem nenhum dia de envio, +1 por dia em que enviou, teto de 25.
const a = mb("a", "2026-10-01T12:00:00Z", { sendDays: 0 });
assert.equal(effectiveLimit(a), 5);
assert.equal(effectiveLimit({ ...a, sendDays: 3 }), 8);
assert.equal(effectiveLimit({ ...a, sendDays: 200 }), 25);
assert.equal(effectiveLimit(mb("b", "2026-10-01T12:00:00Z", { dailyLimit: 3, sendDays: 9 })), 3, "teto menor que o começo");
// Teto de 40: sobe 1 por dia de envio até 40 (35 dias de envio).
const c40 = mb("c40", "2026-10-01T12:00:00Z", { dailyLimit: 40 });
assert.equal(effectiveLimit({ ...c40, sendDays: 20 }), 25);
assert.equal(effectiveLimit({ ...c40, sendDays: 35 }), 40);
assert.equal(rampDays(30), 25);
assert.equal(remainingToday({ ...a, sendDays: 3 }, 7), 1);
assert.equal(remainingToday({ ...a, sendDays: 3 }, 99), 0);
// Dias com envio: conta dias distintos de Brasília, sem hoje; dia parado não conta.
{
  const hoje = at("2026-12-09T15:00:00Z");
  const envios = ["2026-12-02T13:00:00Z", "2026-12-02T20:00:00Z", "2026-12-03T02:30:00Z", "2026-12-05T12:00:00Z", "2026-12-09T12:00:00Z"].map(at);
  // 02/12 (duas vezes + 23h30 do dia 02 em Brasília) e 05/12 = 2 dias; hoje não entra.
  assert.equal(countSendDays(envios, hoje), 2);
  assert.equal(countSendDays([], hoje), 0, "caixa cadastrada e parada não aquece");
}

// Rodízio: vai para quem tem mais espaço; pausada e aposentada ficam de fora.
const boxes = [mb("a", "2026-10-01T12:00:00Z"), mb("b", "2026-10-01T12:00:00Z"), mb("c", "2026-10-01T12:00:00Z", { status: "PAUSED" }), mb("d", "2026-10-01T12:00:00Z", { status: "RETIRED" })];
const sent: Record<string, number> = { a: 20, b: 3, c: 0, d: 0 };
const used = (id: string) => sent[id] ?? 0;
assert.equal(chooseMailbox(boxes, used, {})?.id, "b");
// Quem já conversa com "a" continua nela se houver espaço, mesmo havendo mais espaço em "b".
assert.equal(chooseMailbox(boxes, used, { preferredId: "a" })?.id, "a");
// "a" lotada: quem só recebeu e-mail nosso muda de caixa; quem respondeu continua nela.
sent.a = 25;
assert.equal(chooseMailbox(boxes, used, { preferredId: "a" })?.id, "b");
assert.equal(chooseMailbox(boxes, used, { preferredId: "a", replied: true })?.id, "a");
// Caixa pausada não é preferida nem para quem respondeu.
assert.equal(chooseMailbox(boxes, used, { preferredId: "c", replied: true })?.id, "b");
// Tudo lotado: nenhuma caixa.
sent.b = 25;
assert.equal(chooseMailbox(boxes, used, {}), null);
sent.a = 20;
sent.b = 3;
assert.equal(totalRemainingToday(boxes, used), 5 + 22);

// E-mail devolvido.
const hard = parseBounce(
  {
    from: "MAILER-DAEMON@mail.dors-contato.com",
    subject: "Undelivered Mail Returned to Sender",
    text: "<maria@empresa.com.br>: host mx.empresa.com.br said: 550 5.1.1 User unknown (in reply to RCPT TO command)\nRemetente: helena@dors-contato.com",
  },
  "helena@dors-contato.com",
);
assert.deepEqual(hard, { permanent: true, blocked: false, recipients: ["maria@empresa.com.br"] });
// Bloqueio por reputação/política (5.7.x): o endereço pode estar certo, o problema é o nosso envio.
const blocked = parseBounce(
  { from: "mailer-daemon@googlemail.com", subject: "Delivery Status Notification (Failure)", text: "ana@empresa.com.br: 550 5.7.1 Message rejected as spam by Gmail policy. Poor reputation of the sending domain." },
  "helena@dors-contato.com",
);
assert.deepEqual(blocked, { permanent: false, blocked: true, recipients: ["ana@empresa.com.br"] });
// Caixa cheia (5.2.2) é passageira, e usuário desconhecido junto com a palavra "blocked" continua sendo endereço inexistente.
const full = parseBounce({ from: "postmaster@x.com", subject: "Undelivered Mail", text: "pedro@x.com: 552 5.2.2 mailbox is full, try again later" }, "helena@d.com");
assert.deepEqual([full?.permanent, full?.blocked], [false, false]);
const unknownBlocked = parseBounce({ from: "postmaster@x.com", subject: "Undelivered Mail", text: "rita@x.com: 550 5.1.1 user unknown. Spam blocked by firewall header." }, "helena@d.com");
assert.deepEqual([unknownBlocked?.permanent, unknownBlocked?.blocked], [true, false]);
const soft = parseBounce({ from: "postmaster@x.com", subject: "Delivery Status Notification (Delay)", text: "Delayed: pedro@x.com 4.4.1 will keep trying" }, "helena@d.com");
assert.equal(soft?.permanent, false);
assert.equal(parseBounce({ from: "lead@x.com", subject: "Re: Oi", text: "Pode ser terça" }, "helena@d.com"), null);

// Servidores conhecidos.
assert.equal(presetFor("fulano@gmail.com")?.smtp.host, "smtp.gmail.com");
assert.equal(presetFor("fulano@empresa.com.br"), null);

// Senha cifrada: volta igual, e adulterada não abre.
const fakeKey = "teste".repeat(8);
process.env.SESSION_SECRET = fakeKey;
const box = seal("minha senha 123");
assert.notEqual(box, "minha senha 123");
assert.equal(open(box), "minha senha 123");
assert.notEqual(seal("minha senha 123"), box, "cada cifra usa um valor novo");
assert.throws(() => open(box.slice(0, -2) + "AA"));

console.log("ok: caixas de envio");

// Aviso de aquecimento: soma o limite de hoje, diz quando termina e nunca aparece sem caixa aquecendo.
import { warmupInfo, warmupMessage } from "../src/lib/mailboxPolicy";
{
  const w0 = (extra: { status?: "ACTIVE" | "PAUSED"; sendDays?: number } = {}) => ({ status: "ACTIVE" as const, dailyLimit: 30, sendDays: 0, ...extra });
  const i = warmupInfo([w0(), w0()])!;
  assert.deepEqual([i.warming, i.total, i.todayCap, i.fullCap, i.daysLeft], [2, 2, 10, 60, 25], "duas caixas sem envio ainda");
  assert.match(warmupMessage(i), /As caixas de envio estão aquecendo\. Limite atual: 10 e-mails por dia \(chega a 60 depois de cerca de 25 dias com envio; dia sem envio não conta\)/);
  assert.match(warmupMessage(i), /Você pode enviar normalmente/);
  assert.equal(warmupInfo([w0({ sendDays: 25 })]), null, "25 dias de envio chegou ao limite de 30");
  assert.equal(warmupInfo([w0({ status: "PAUSED" })]), null, "pausada não conta");
  assert.equal(warmupInfo([]), null);
  const mix = warmupInfo([w0({ sendDays: 9 }), w0({ sendDays: 25 })])!;
  assert.deepEqual([mix.warming, mix.total, mix.todayCap, mix.fullCap], [1, 2, 14 + 30, 60]);
  assert.match(warmupMessage(mix), /^Fase de aquecimento de domínio: 1 de 2 caixas de envio estão aquecendo/);
  assert.match(warmupMessage(warmupInfo([w0({ sendDays: 24 })])!), /A caixa de envio está aquecendo\. Limite atual: 29 e-mails por dia \(chega a 30 depois de cerca de 1 dia com envio;/);
  console.log("ok: aviso de aquecimento");
}
