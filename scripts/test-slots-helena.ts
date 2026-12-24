// Confere as regras de agenda da Helena (Base, Parte 6): a partir do próximo dia útil e 2 horários por vez.
// Uso: npx tsx scripts/test-slots-helena.ts
import assert from "node:assert/strict";
import { calendarContextFrom } from "../src/lib/scheduling";
import { isHoliday } from "../src/lib/holidays";
import { isWithinWorkHours } from "../src/lib/schedule";
import { checkSlot, freeStarts, nextBusinessDayStart, noticeLabel, slotIso, type SlotRules } from "../src/lib/slots";

const base: SlotRules = { workStartHour: 8, workEndHour: 18, workWeekdaysOnly: true, minutes: 30 };
const helena: SlotRules = { ...base, fromNextBusinessDay: true, offerCount: 2 };
const at = (iso: string) => new Date(iso);

// Terça 13/10/2026, 10h: o próximo dia útil é quarta 14/10.
const tue = at("2026-10-13T10:00:00-03:00");
assert.equal(slotIso(nextBusinessDayStart(tue)), "2026-10-14T00:00:00-03:00");
// Sexta e fim de semana: o próximo dia útil é segunda.
assert.equal(slotIso(nextBusinessDayStart(at("2026-10-16T17:00:00-03:00"))), "2026-10-19T00:00:00-03:00");
assert.equal(slotIso(nextBusinessDayStart(at("2026-10-17T11:00:00-03:00"))), "2026-10-19T00:00:00-03:00");

// Com a regra, nada de hoje; sem a regra, ainda sai horário de hoje à tarde (antecedência de 4h).
assert.equal(slotIso(freeStarts([], tue, helena)[0]), "2026-10-14T08:00:00-03:00");
assert.equal(slotIso(freeStarts([], tue, base)[0]), "2026-10-13T14:00:00-03:00");

// Conferência na hora de oferecer ou marcar.
assert.equal(checkSlot(at("2026-10-13T16:00:00-03:00"), [], tue, helena).ok, false);
assert.equal(checkSlot(at("2026-10-14T10:00:00-03:00"), [], tue, helena).ok, true);
// Horário quebrado e conflito continuam barrados.
assert.equal(checkSlot(at("2026-10-14T10:15:00-03:00"), [], tue, helena).ok, false);
assert.equal(checkSlot(at("2026-10-14T10:00:00-03:00"), [{ start: at("2026-10-14T09:30:00-03:00"), end: at("2026-10-14T10:30:00-03:00") }], tue, helena).ok, false);

// 2 horários por vez, todos de quarta em diante; o corretor comum continua com 3.
const ctx = calendarContextFrom([], tue, helena);
assert.equal(ctx.suggestions.length, 2);
assert.ok(ctx.suggestions.every((s) => s.iso >= "2026-10-14"));
assert.equal(calendarContextFrom([], tue, base).suggestions.length, 3);

assert.equal(noticeLabel(helena), "a partir do próximo dia útil");
assert.equal(noticeLabel(base), "com 4 horas de antecedência");
// Feriados nacionais: Natal de 2026 e 01/01/2027 caem na sexta. A Sexta-feira Santa muda todo ano.
for (const k of ["2026-12-25", "2027-01-01", "2026-04-03", "2027-03-26", "2028-04-14", "2026-11-20"]) assert.ok(isHoliday(k), k);
for (const k of ["2026-12-24", "2027-01-04", "2027-03-25", "2027-02-09"]) assert.ok(!isHoliday(k), k);
const eve = at("2026-12-24T10:00:00-03:00");
assert.equal(slotIso(nextBusinessDayStart(eve)), "2026-12-28T00:00:00-03:00");
assert.ok(freeStarts([], eve, helena).every((s) => !/^(2026-12-25|2027-01-01)/.test(slotIso(s))));
assert.deepEqual(checkSlot(at("2026-12-25T10:00:00-03:00"), [], at("2026-12-23T10:00:00-03:00"), base), { ok: false, reason: "feriado" });
// Quem atende também em fim de semana e feriado (opção "só dias úteis" desligada) continua oferecendo.
assert.ok(checkSlot(at("2026-12-25T10:00:00-03:00"), [], at("2026-12-23T10:00:00-03:00"), { ...base, workWeekdaysOnly: false }).ok);
// Em feriado o assistente não inicia conversa.
const work = { workStartHour: 8, workEndHour: 18, workWeekdaysOnly: true };
assert.equal(isWithinWorkHours(work, at("2026-12-25T10:00:00-03:00")), false);
assert.equal(isWithinWorkHours(work, eve), true);

console.log("ok: regras de agenda da Helena");
