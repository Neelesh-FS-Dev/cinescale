import type { BookingStatus } from '@cinescale/contracts';

const LABELS: Record<BookingStatus, string> = {
  RESERVED: 'Awaiting payment',
  CONFIRMED: 'Confirmed',
  EXPIRED: 'Hold expired',
  CANCELLED: 'Cancelled',
  FAILED: 'Failed',
};

export function StatusBadge({ status }: { status: BookingStatus }) {
  return <span className={`badge ${status.toLowerCase()}`}>{LABELS[status]}</span>;
}
