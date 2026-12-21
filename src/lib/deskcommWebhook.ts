import { createHmac, timingSafeEqual } from "node:crypto";

// Confere o aviso que o Deskcomm manda quando chega mensagem (ação "Chamar webhook" de uma regra).
// Cabeçalhos dele: X-Webhook-Timestamp, X-Webhook-Delivery e X-Webhook-Signature = "t=<ts>,v1=<hex>",
// onde hex = HMAC-SHA256(segredo, "<ts>.<delivery>.<corpo>"). A hora entra na conta, então um aviso
// capturado e repetido depois da janela é recusado.
const WINDOW_SECONDS = 300;

export function verifyDeskcommSignature(
  rawBody: string,
  headers: { signature: string | null; delivery: string | null },
  secret: string | undefined,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  if (!secret || !headers.signature || !headers.delivery) return false;
  const parts = Object.fromEntries(headers.signature.split(",").map((p) => p.trim().split("=", 2) as [string, string]));
  const ts = Number(parts.t);
  const given = parts.v1;
  if (!Number.isInteger(ts) || !given || Math.abs(nowSeconds - ts) > WINDOW_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${ts}.${headers.delivery}.${rawBody}`).digest("hex");
  const a = Buffer.from(given, "hex");
  const b = Buffer.from(expected, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

// Só os dígitos de um telefone; compara pelo final (com ou sem +55 / DDD), exigindo pelo menos 10 dígitos.
export function samePhone(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = (a ?? "").replace(/\D/g, "");
  const y = (b ?? "").replace(/\D/g, "");
  if (x.length < 10 || y.length < 10) return false;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return long.endsWith(short);
}

// Telefone do contato no aviso (data.contact.phone_number), se o Deskcomm mandou.
export function contactPhoneOf(rawBody: string): string | null {
  try {
    const body = JSON.parse(rawBody) as { data?: { contact?: { phone_number?: unknown } } };
    const p = body.data?.contact?.phone_number;
    return typeof p === "string" && p ? p : null;
  } catch {
    return null;
  }
}

// Id da conversa dentro do aviso "message.received" (envelope {event, data: {conversation_id, ...}}).
export function conversationIdOf(rawBody: string): string | null {
  try {
    const body = JSON.parse(rawBody) as { event?: unknown; data?: { conversation_id?: unknown } };
    if (body.event !== "message.received") return null;
    const id = body.data?.conversation_id;
    return typeof id === "string" && id ? id : null;
  } catch {
    return null;
  }
}

// "Marcos de Assis" -> primeiro nome e o resto (null quando não há).
export function splitName(name: string | null): { first: string | null; last: string | null } {
  const [first, ...rest] = (name ?? "").split(/\s+/).filter(Boolean);
  return { first: first ?? null, last: rest.join(" ") || null };
}

// Nome do contato no aviso (data.contact.display_name ou name), se o Deskcomm mandou.
export function contactNameOf(rawBody: string): string | null {
  try {
    const c = (JSON.parse(rawBody) as { data?: { contact?: { display_name?: unknown; name?: unknown } } }).data?.contact;
    const n = [c?.display_name, c?.name].find((v) => typeof v === "string" && v.trim());
    return typeof n === "string" ? n.trim() : null;
  } catch {
    return null;
  }
}
