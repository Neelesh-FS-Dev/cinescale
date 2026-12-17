/** All cinema times are shown in India Standard Time, where the shows run. */
const TIME_ZONE = 'Asia/Kolkata';

const rupees = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  maximumFractionDigits: 0,
});

/** Money is stored as integer paise; this converts it for display. */
export function formatMoney(minor: number): string {
  return rupees.format(minor / 100);
}

export function formatShowTime(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export function formatShowDateTime(iso: string): string {
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(iso));
}

export interface DayOption {
  /** The IST calendar day as YYYY-MM-DD, the form the showtimes endpoint expects. */
  key: string;
  label: string;
}

export function upcomingDays(count: number, now: Date = new Date()): DayOption[] {
  const keyFormat = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const labelFormat = new Intl.DateTimeFormat('en-IN', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  });
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(now.getTime() + index * 86_400_000);
    const label = index === 0 ? 'Today' : index === 1 ? 'Tomorrow' : labelFormat.format(date);
    return { key: keyFormat.format(date), label };
  });
}
