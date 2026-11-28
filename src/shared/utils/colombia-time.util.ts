export function horaAMinutos(horaStr: string): number {
  const limpio = horaStr.trim().toLowerCase();
  const match = limpio.match(/^(\d{1,2}):(\d{2})(?:\s*(a\.?\s*m\.?|p\.?\s*m\.?))?$/i);

  if (!match) {
    throw new Error(`Formato de hora inválido: ${horaStr}`);
  }

  let horas = Number(match[1]);
  const minutos = Number(match[2]);
  const meridiano = match[3]?.replace(/[\s.]/g, '');

  if (meridiano === 'pm' && horas < 12) horas += 12;
  if (meridiano === 'am' && horas === 12) horas = 0;

  return horas * 60 + minutos;
}

export function formatearHoraColombia(hora24: string): string {
  const totalMinutos = horaAMinutos(hora24);
  const horas24 = Math.floor(totalMinutos / 60);
  const minutos = String(totalMinutos % 60).padStart(2, '0');

  const sufijo = horas24 >= 12 ? 'p. m.' : 'a. m.';
  const horas12 = horas24 % 12 === 0 ? 12 : horas24 % 12;

  return `${horas12}:${minutos} ${sufijo}`;
}

export function formatearFechaHoraColombia(fecha: Date | string): string {
  return new Intl.DateTimeFormat('es-CO', {
    timeZone: 'America/Bogota',
    dateStyle: 'long',
    timeStyle: 'short',
    hour12: true,
  }).format(new Date(fecha));
}

export function obtenerPartesColombia(fecha: Date) {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(fecha);

  const get = (type: string) => partes.find((p) => p.type === type)?.value ?? '';
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    weekday: get('weekday'), // Mon, Tue, Wed, Thu, Fri, Sat, Sun
    hour: Number(get('hour')) % 24,
    minute: Number(get('minute')),
  };
}

export function crearFechaColombia(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
): Date {
  const y = String(year).padStart(4, '0');
  const m = String(month).padStart(2, '0');
  const d = String(day).padStart(2, '0');
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return new Date(`${y}-${m}-${d}T${hh}:${mm}:00-05:00`);
}

function calcularDomingoPascua(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
}

function trasladarALunesEmiliani(fechaUtc: Date): string {
  const dow = fechaUtc.getUTCDay();
  const diff = dow === 1 ? 0 : dow === 0 ? 1 : 8 - dow;
  return new Date(fechaUtc.getTime() + diff * 86_400_000).toISOString().slice(0, 10);
}

export function obtenerFestivosColombia(year: number): Set<string> {
  const festivos = new Set<string>();
  const pad = (n: number) => String(n).padStart(2, '0');
  const iso = (m: number, d: number) => `${year}-${pad(m)}-${pad(d)}`;

  [
    [1, 1],
    [5, 1],
    [7, 20],
    [8, 7],
    [12, 8],
    [12, 25],
  ].forEach(([m, d]) => festivos.add(iso(m, d)));

  [
    [1, 6],
    [3, 19],
    [6, 29],
    [8, 15],
    [10, 12],
    [11, 1],
    [11, 11],
  ].forEach(([m, d]) =>
    festivos.add(trasladarALunesEmiliani(new Date(Date.UTC(year, m - 1, d, 12)))),
  );

  const pascua = calcularDomingoPascua(year);
  const sumarDiasIso = (dias: number) =>
    new Date(pascua.getTime() + dias * 86_400_000).toISOString().slice(0, 10);

  festivos.add(sumarDiasIso(-3));
  festivos.add(sumarDiasIso(-2));
  festivos.add(sumarDiasIso(43));
  festivos.add(sumarDiasIso(64));
  festivos.add(sumarDiasIso(71));

  return festivos;
}

export function esFestivoColombia(fecha: Date): boolean {
  const p = obtenerPartesColombia(fecha);
  const iso = `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
  return obtenerFestivosColombia(p.year).has(iso);
}