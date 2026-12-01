import assert from "node:assert/strict";
import { detectServers, friendlyMailboxError, serversFromMx } from "./mailProvider";

// Rodar: npx tsx src/lib/mailProvider.test.ts
async function main() {
  const none = async () => { throw new Error("sem dns"); };
  assert.equal((await detectServers("a@gmail.com", none))?.smtpHost, "smtp.gmail.com");
  assert.equal((await detectServers("a@hotmail.com", none))?.imapHost, "outlook.office365.com");
  assert.equal((await detectServers("a@dorsplanejamento.com.br", async () => [{ exchange: "mx1.hostinger.com" }, { exchange: "mx2.hostinger.com" }]))?.smtpHost, "smtp.hostinger.com");
  assert.equal((await detectServers("a@empresa.com", async () => [{ exchange: "aspmx.l.google.com" }]))?.provider, "Google");
  assert.equal((await detectServers("a@empresa.com", async () => [{ exchange: "empresa-com.mail.protection.outlook.com" }]))?.provider, "Microsoft");
  assert.equal(await detectServers("a@raro.com", async () => [{ exchange: "mail.raro.com" }]), null);
  assert.equal(await detectServers("a@raro.com", none), null);
  assert.equal(serversFromMx(["x.y.com"]), null);
  assert.match(friendlyMailboxError("Envio (SMTP): Invalid login: 535", serversFromMx(["aspmx.l.google.com"])), /senha de app/);
  assert.match(friendlyMailboxError("Leitura (IMAP): Invalid credentials", null), /senha foi recusada/);
  console.log("mailProvider: ok");
}
main();
