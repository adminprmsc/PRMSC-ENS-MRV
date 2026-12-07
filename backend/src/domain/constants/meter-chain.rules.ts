/**
 * Where a water log sits among a site's bulk-meter readings (pure, unit-tested).
 *
 * The meter is cumulative, so ordered by when the pump STOPPED:
 *
 *   previous reading  <  this reading  <  next reading
 *
 * Only neighbours in time matter. Comparing with the site's highest reading
 * would refuse every late or corrected log once a newer one exists.
 */
import { normalizeTime, wallClockKey } from '../utils/water-source.util';

export type MeterLog = {
  id: string;
  logDate: Date | string | null;
  pumpStartTime?: string | null;
  pumpEndTime?: string | null;
  meterReadingEnd?: number | null;
};

export type MeterNeighbours<T extends MeterLog = MeterLog> = {
  previous: T | null;
  /** Nearest later log. */
  next: T | null;
  previousEnd: number | null;
  /** Upper limit for the reading, or null when there is none to enforce. */
  nextEnd: number | null;
};

/**
 * Sortable "stopped at | started at" key. A pump that stops at or before its
 * start time ran past midnight, so it stopped on the following day.
 * An unknown stop time counts as the end of the day.
 */
export function pumpStopKey(log: Omit<MeterLog, 'id'>): string | null {
  const end = log.pumpEndTime ? normalizeTime(log.pumpEndTime) : '23:59:59';
  let stop = wallClockKey(log.logDate, end);
  if (!stop) return null;
  let start = wallClockKey(log.logDate, end)!;
  if (log.pumpStartTime) {
    const startTime = normalizeTime(log.pumpStartTime);
    start = wallClockKey(log.logDate, startTime)!;
    if (log.pumpEndTime && end <= startTime) {
      const day = new Date(`${stop.slice(0, 10)}T00:00:00.000Z`);
      day.setUTCDate(day.getUTCDate() + 1);
      stop = wallClockKey(day, end)!;
    }
  }
  return `${stop}|${start}`;
}

/** Nearest readings either side of `at`. `logs` must not include `at` itself. */
export function findMeterNeighbours<T extends MeterLog>(
  at: Omit<MeterLog, 'id'>,
  logs: T[],
): MeterNeighbours<T> {
  const key = pumpStopKey(at);
  let previous: T | null = null;
  let next: T | null = null;
  let prevKey = '';
  let nextKey = '';
  for (const log of logs) {
    const k = pumpStopKey(log);
    if (!key || !k || log.meterReadingEnd == null) continue;
    if (k <= key) {
      if (!previous || k > prevKey) {
        previous = log;
        prevKey = k;
      }
    } else if (!next || k < nextKey) {
      next = log;
      nextKey = k;
    }
  }
  const previousEnd = previous ? Number(previous.meterReadingEnd) : null;
  let nextEnd = next ? Number(next.meterReadingEnd) : null;
  // Old data can be out of order (late logs used to be forced above the
  // highest reading). No value fits between those, so don't block the operator.
  if (nextEnd != null && previousEnd != null && nextEnd <= previousEnd) {
    nextEnd = null;
  }
  return { previous, next, previousEnd, nextEnd };
}
