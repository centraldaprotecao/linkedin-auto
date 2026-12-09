// Confere as regras do aquecimento feito pelo sistema. Sem banco e sem rede.
// Uso: npx tsx scripts/test-warmup.ts
import assert from "node:assert/strict";
import { pickPartner, shouldReply, warmupEmail, warmupQuota, warmupReply, warmupStats, WARMUP_MAX_PER_DAY } from "../src/lib/warmupPolicy";

// Completa o limite do dia, até o teto de 8.
assert.equal(warmupQuota(5, 0, 0), 5, "caixa nova parada: manda os 5 do dia");
assert.equal(warmupQuota(12, 0, 0), WARMUP_MAX_PER_DAY, "teto de 8 mesmo com limite maior");
assert.equal(warmupQuota(12, 3, 0), 5, "prospecção mandou 3: aquecimento completa até 8");
assert.equal(warmupQuota(12, 3, 5), 0, "já completou hoje");
assert.equal(warmupQuota(30, 20, 0), 0, "prospecção já passou do teto: não aquece");
assert.equal(warmupQuota(5, 9, 0), 0, "nunca negativo");

// Espalha entre as parceiras: a que menos recebeu hoje.
const ps = [{ id: "a" }, { id: "b" }, { id: "c" }];
assert.equal(pickPartner(ps, new Map([["a", 2], ["b", 0], ["c", 1]]))?.id, "b");
assert.equal(pickPartner([], new Map()), null);

// Responde mais ou menos metade, sempre igual para o mesmo e-mail.
const ids = Array.from({ length: 400 }, (_, i) => `cmx${i.toString(36)}warm${i * 7}`);
const yes = ids.filter(shouldReply).length;
assert.ok(yes > 140 && yes < 260, `metade responde (deu ${yes} de 400)`);
assert.equal(shouldReply("abc"), shouldReply("abc"));

// Texto curto, sem link e sem imagem.
for (let i = 0; i < 50; i++) {
  const e = warmupEmail();
  assert.ok(e.subject.length > 3 && e.text.length > 20);
  assert.doesNotMatch(e.text, /https?:|www\.|<img/i);
  assert.ok(warmupReply().length > 5);
}
// Sorteio fixo dá sempre o mesmo texto (o índice nunca passa do tamanho da lista).
assert.deepEqual(warmupEmail(() => 0.999999), warmupEmail(() => 0.999999));

// Resumo da semana.
const d = new Date();
assert.deepEqual(warmupStats([{ foundAt: d, inSpam: true, repliedAt: d }, { foundAt: d, inSpam: false, repliedAt: null }, { foundAt: null, inSpam: null, repliedAt: null }]), { sent: 3, found: 2, inSpam: 1, replied: 1 });

console.log("ok: aquecimento");
