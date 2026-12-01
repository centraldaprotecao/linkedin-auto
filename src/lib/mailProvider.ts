import { resolveMx } from "node:dns/promises";
import { domainOf } from "@/lib/emailDomain";

// Descobre os servidores de envio e leitura a partir do endereço, para a pessoa informar só e-mail e senha.
export interface Servers {
  provider: string;
  smtpHost: string;
  smtpPort: number;
  imapHost: string;
  imapPort: number;
  // Provedor que não aceita a senha normal quando há verificação em duas etapas.
  appPassword?: boolean;
}

const GOOGLE: Servers = { provider: "Google", smtpHost: "smtp.gmail.com", smtpPort: 465, imapHost: "imap.gmail.com", imapPort: 993, appPassword: true };
const MICROSOFT: Servers = { provider: "Microsoft", smtpHost: "smtp.office365.com", smtpPort: 587, imapHost: "outlook.office365.com", imapPort: 993, appPassword: true };
const HOSTINGER: Servers = { provider: "Hostinger", smtpHost: "smtp.hostinger.com", smtpPort: 465, imapHost: "imap.hostinger.com", imapPort: 993 };
const LOCAWEB: Servers = { provider: "Locaweb", smtpHost: "email-ssl.com.br", smtpPort: 465, imapHost: "email-ssl.com.br", imapPort: 993 };
const ZOHO: Servers = { provider: "Zoho", smtpHost: "smtp.zoho.com", smtpPort: 465, imapHost: "imap.zoho.com", imapPort: 993 };

// Endereços de provedores gratuitos (o domínio já diz tudo).
const BY_DOMAIN: Record<string, Servers> = {
  "gmail.com": GOOGLE,
  "googlemail.com": GOOGLE,
  "outlook.com": MICROSOFT,
  "outlook.com.br": MICROSOFT,
  "hotmail.com": MICROSOFT,
  "hotmail.com.br": MICROSOFT,
  "live.com": MICROSOFT,
};

// Domínio próprio: o provedor aparece no servidor de entrada (MX).
const BY_MX: [RegExp, Servers][] = [
  [/(^|\.)(google|googlemail)\.com\.?$/i, GOOGLE],
  [/(^|\.)(outlook|protection\.outlook)\.com\.?$/i, MICROSOFT],
  [/(^|\.)hostinger\.com\.?$/i, HOSTINGER],
  [/(^|\.)(locaweb\.com\.br|email-ssl\.com\.br)\.?$/i, LOCAWEB],
  [/(^|\.)zoho\.(com|eu|in)\.?$/i, ZOHO],
];

export const serversFromMx = (exchanges: string[]): Servers | null => {
  for (const ex of exchanges) for (const [re, s] of BY_MX) if (re.test(ex)) return s;
  return null;
};

export async function detectServers(address: string, mx: (d: string) => Promise<{ exchange: string }[]> = (d) => resolveMx(d)): Promise<Servers | null> {
  const domain = domainOf(address);
  if (BY_DOMAIN[domain]) return BY_DOMAIN[domain];
  try {
    return serversFromMx((await Promise.race([mx(domain), new Promise<never>((_, no) => setTimeout(() => no(new Error("timeout")), 4000))])).map((m) => m.exchange));
  } catch {
    return null;
  }
}

// Troca o erro técnico do servidor por uma frase que a pessoa entende e sabe resolver.
export function friendlyMailboxError(problem: string, s: Servers | null): string {
  if (/AUTH|535|Invalid login|credentials|password|LOGIN failed|Application-specific/i.test(problem)) {
    return s?.appPassword
      ? `${s.provider} recusou a senha. Esse provedor exige uma "senha de app" (criada nas configurações de segurança da conta), não a senha de todo dia.`
      : "A senha foi recusada. Confira o endereço e a senha da caixa.";
  }
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|timeout|getaddrinfo/i.test(problem)) return "Não consegui falar com o servidor desse e-mail. Confira o endereço ou use as opções avançadas.";
  return `Não consegui entrar nessa caixa. ${problem}`;
}
