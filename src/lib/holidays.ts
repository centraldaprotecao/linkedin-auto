// Feriados nacionais do Brasil (os fixos e a Sexta-feira Santa, que muda com a Páscoa).
// ponytail: só os nacionais. Carnaval, Corpus Christi, estaduais e municipais a pessoa bloqueia na tela Agenda.
const FIXED = new Set(["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"]);

// Domingo de Páscoa no calendário gregoriano (algoritmo de Meeus/Butcher).
function easter(y: number): Date {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1));
}

// `key` é o dia em Brasília: "2026-12-25".
export function isHoliday(key: string): boolean {
  if (FIXED.has(key.slice(5))) return true;
  const goodFriday = new Date(easter(Number(key.slice(0, 4))).getTime() - 2 * 86_400_000);
  return goodFriday.toISOString().slice(0, 10) === key;
}
