const zones = { 'Asia/Jakarta': 7, 'Asia/Makassar': 8, 'Asia/Jayapura': 9 } as const;

export interface OfficeHours {
  enabled: boolean;
  timezone: keyof typeof zones;
  days: number[];
  start: string;
  end: string;
}

export const defaultHours: OfficeHours = {
  enabled: false, timezone: 'Asia/Jakarta', days: [1, 2, 3, 4, 5], start: '08:00', end: '17:00',
};

export function readOfficeHours(value: unknown): OfficeHours | null {
  if (typeof value !== 'object' || value === null) return null;
  const { enabled, timezone, days, start, end } = value as Record<string, unknown>;
  const time = (input: unknown): input is string => typeof input === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(input);
  if (typeof enabled !== 'boolean' || typeof timezone !== 'string' || !Object.hasOwn(zones, timezone) ||
      !Array.isArray(days) || days.length === 0 || days.length > 7 ||
      !days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) ||
      !time(start) || !time(end) || start >= end) return null;
  return { enabled, timezone: timezone as OfficeHours['timezone'], days: [...new Set(days)].sort(), start, end };
}

function minutes(time: string) {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

export function workStatus(hours: OfficeHours, now = Date.now()) {
  const offset = zones[hours.timezone] * 3_600_000;
  const local = new Date(now + offset);
  const weekday = local.getUTCDay();
  const time = local.getUTCHours() * 60 + local.getUTCMinutes();
  const start = minutes(hours.start);
  if (!hours.enabled || (hours.days.includes(weekday) && time >= start && time < minutes(hours.end))) {
    return { open: true as const, nextAt: null };
  }
  const first = time < start ? 0 : 1;
  for (let days = first; days < first + 7; days++) {
    if (hours.days.includes((weekday + days) % 7)) {
      const midnight = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + days);
      return { open: false as const, nextAt: midnight - offset + start * 60_000 };
    }
  }
  throw new Error('Office schedule has no working days');
}
