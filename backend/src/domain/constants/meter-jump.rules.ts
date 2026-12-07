/**
 * Bulk-meter "huge jump" limit (pure, unit-tested).
 *
 * Largest rise in a cumulative bulk-meter reading that is believable since the
 * previous reading. The mobile app asks the operator to confirm anything
 * larger; nothing is refused, because a real meter may have been left unlogged.
 *
 * Deliberately generous: the pump is assumed to run 24h on every day between
 * the two readings, at twice its rated flow.
 */
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Multiplier on the rated flow: real logs run above the registered rate. */
export const METER_JUMP_TOLERANCE = 2;

/** Used when the registered flow is missing or implausibly low (m³/h). */
export const METER_JUMP_MIN_FLOW_M3_PER_HOUR = 50;

export function maxExpectedMeterIncreaseM3(input: {
  pumpFlowRate: number | null | undefined;
  previousLogDate: Date | string | null | undefined;
  logDate: Date | string | null | undefined;
}): number {
  const rated = Number(input.pumpFlowRate);
  const flow = Math.max(
    Number.isFinite(rated) ? rated : 0,
    METER_JUMP_MIN_FLOW_M3_PER_HOUR,
  );

  let gapDays = 0;
  if (input.previousLogDate && input.logDate) {
    const diff =
      new Date(input.logDate).getTime() -
      new Date(input.previousLogDate).getTime();
    // Absolute: a backfilled log can be dated before the previous reading.
    if (Number.isFinite(diff))
      gapDays = Math.round(Math.abs(diff) / MS_PER_DAY);
  }
  return Math.round(flow * METER_JUMP_TOLERANCE * 24 * (gapDays + 1));
}
