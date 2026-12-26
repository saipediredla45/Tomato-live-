const IST_TIME_ZONE = 'Asia/Kolkata';

function toValidDate(input: string | number | Date | null | undefined): Date | null {
  if (input === null || input === undefined || input === '') return null;
  const date = input instanceof Date ? input : new Date(input);
  return Number.isNaN(date.getTime()) ? null : date;
}

function uppercaseMeridiem(value: string): string {
  return value.replace(/\b(am|pm)\b/gi, (m) => m.toUpperCase());
}

/** Formats a timestamp as short Indian Standard Time, e.g. "2:45 PM IST". */
export function formatTimeIst(
  input: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toValidDate(input);
  if (!date) return fallback;
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: IST_TIME_ZONE,
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    return `${uppercaseMeridiem(formatted)} IST`;
  } catch {
    return `${date.toISOString().slice(11, 16)} IST`;
  }
}

/** Formats a timestamp with seconds in IST, e.g. "2:45:12 PM IST". */
export function formatTimeWithSecondsIst(
  input: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toValidDate(input);
  if (!date) return fallback;
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: IST_TIME_ZONE,
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
    }).format(date);
    return `${uppercaseMeridiem(formatted)} IST`;
  } catch {
    return `${date.toISOString().slice(11, 19)} IST`;
  }
}

/** Formats a date in IST, e.g. "26 Dec 2026". */
export function formatDateIst(
  input: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toValidDate(input);
  if (!date) return fallback;
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: IST_TIME_ZONE,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Formats date and time in IST, e.g. "26 Dec 2026, 2:45 PM IST". */
export function formatDateTimeIst(
  input: string | number | Date | null | undefined,
  fallback = '—',
): string {
  const date = toValidDate(input);
  if (!date) return fallback;
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: IST_TIME_ZONE,
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    return `${uppercaseMeridiem(formatted)} IST`;
  } catch {
    return `${date.toISOString().slice(0, 16).replace('T', ' ')} IST`;
  }
}

/** Computes an estimated arrival clock string from remaining minutes relative to nowMs. */
export function formatEtaArrivalIst(remainingMinutes: number, nowMs: number = Date.now()): string {
  const safeMinutes = Math.max(1, Math.round(remainingMinutes));
  return formatTimeIst(nowMs + safeMinutes * 60_000);
}
