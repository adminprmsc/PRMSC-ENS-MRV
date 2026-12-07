/** True if string is a finite non-negative number (allows 0 for meter readings). */
function isValidMeterInput(value: string): boolean {
  const t = value.trim();
  if (!t) return false;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0;
}

export function formatMeterM3(n: number): string {
  return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
}

/** Returns an error message when pump-stop reading is not above the required baseline. */
export function bulkMeterOrderErrorMessage(params: {
  isFirstBulkMeterLog: boolean;
  meterReadingEnd: string;
  meterReadingStart: string;
  previousMeterReadingEnd: number | null;
  /** Reading of the next later log, when this log is entered late. */
  nextMeterReadingEnd?: number | null;
}): string | null {
  const {
    isFirstBulkMeterLog,
    meterReadingEnd,
    meterReadingStart,
    previousMeterReadingEnd,
    nextMeterReadingEnd,
  } = params;
  if (!isValidMeterInput(meterReadingEnd)) return null;
  const endVal = Number(meterReadingEnd);
  const base = isFirstBulkMeterLog
    ? isValidMeterInput(meterReadingStart)
      ? Number(meterReadingStart)
      : null
    : previousMeterReadingEnd;
  if (nextMeterReadingEnd != null && endVal >= nextMeterReadingEnd) {
    return `Meter reading at pump stop (${formatMeterM3(endVal)} m³) must be less than the reading of the next log (${formatMeterM3(nextMeterReadingEnd)} m³), because this log is for an earlier time.`;
  }
  if (base == null || !Number.isFinite(base)) return null;
  if (endVal <= base) {
    if (isFirstBulkMeterLog) {
      return `Meter reading at pump stop (${formatMeterM3(endVal)} m³) must be greater than the initial reading before pump start (${formatMeterM3(base)} m³).`;
    }
    return `Meter reading at pump stop (${formatMeterM3(endVal)} m³) must be greater than the previous pump-stop reading (${formatMeterM3(base)} m³). The meter increases as water is pumped.`;
  }
  return null;
}

/**
 * Warning text when a reading rises more than the pump could plausibly deliver
 * (usually a typing mistake), else null. `maxIncreaseM3` comes from the server;
 * without it or a baseline there is nothing to compare.
 */
export function meterJumpWarningMessage(params: {
  meterReadingEnd: number | null;
  baseReading: number | null;
  maxIncreaseM3: number | null;
}): string | null {
  const { meterReadingEnd: end, baseReading: base, maxIncreaseM3: max } = params;
  if (end == null || base == null || max == null) return null;
  if (![end, base, max].every(Number.isFinite) || max <= 0) return null;
  if (end - base <= max) return null;
  return `You entered ${formatMeterM3(end)} m³, but the previous reading is ${formatMeterM3(base)} m³. That is ${formatMeterM3(end - base)} m³ more; at most about ${formatMeterM3(max)} m³ is expected. Please check the meter again for a missing decimal point or extra digit.`;
}

/**
 * Highest meter_reading_end from operator water-supply rows dated before
 * `beforeIso` (YYYY-MM-DD). Used only when the server's own answer is
 * unavailable; same-day rows are left to the server, which knows their order.
 */
export function maxSubmittedMeterEndFromRows(
  rows: Array<Record<string, unknown>>,
  beforeIso?: string,
): number | null {
  let max: number | null = null;
  for (const row of rows) {
    const status = String(row.status ?? '').toLowerCase();
    if (['drafted', 'rejected', 'reverted_back'].includes(status)) continue;
    if (beforeIso) {
      const pad = (v: unknown) => String(v ?? '').padStart(2, '0');
      const iso = `${String(row.year ?? '')}-${pad(row.month)}-${pad(row.day)}`;
      if (iso >= beforeIso) continue;
    }
    const end = row.meter_reading_end;
    if (end == null || end === '') continue;
    const n = Number(end);
    if (!Number.isFinite(n)) continue;
    if (max == null || n > max) max = n;
  }
  return max;
}
