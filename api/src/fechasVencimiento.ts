const fechaBogota = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Bogota',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const MS_POR_DIA = 86_400_000;

// Los timestamps son instantes; su día de negocio es el de Bogotá, como el horario del cron.
export function fechaCalendarioBogota(instante: Date): string {
  const partes = Object.fromEntries(fechaBogota.formatToParts(instante).map(({ type, value }) => [type, value]));
  return `${partes.year}-${partes.month}-${partes.day}`;
}

// Las fechas YYYY-MM-DD ya son días de calendario. UTC solo sirve para hacer aritmética
// entre esos días, sin convertirlos a la zona horaria del proceso.
export function desplazarFechaCalendario(fecha: string, dias: number): string {
  return new Date(Date.parse(fecha) + dias * MS_POR_DIA).toISOString().slice(0, 10);
}

export function diasEntreFechasCalendario(desde: string, hasta: string): number {
  return (Date.parse(hasta) - Date.parse(desde)) / MS_POR_DIA;
}
