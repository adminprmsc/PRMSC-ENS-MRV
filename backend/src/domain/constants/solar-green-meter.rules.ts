/**
 * Solar site — green meter status rules (pure, unit-tested).
 *
 * A solar site either has a green (net) meter or not:
 *
 *  has_green_meter = true   Normal site. Registering one needs the green meter
 *                           connection date, meter model and meter serial.
 *  has_green_meter = false  Green meter not installed yet. No green meter
 *                           date is stored; meter model / serial are optional
 *                           (the existing grid meter may be recorded). Monthly
 *                           logs are "before green meter" only.
 *
 * Transitions on an existing site:
 *
 *  no  → yes  "activate": date + model + serial required; the date must not
 *             contradict months already logged (pre-green logs after it).
 *  yes → no   "deactivate": refused while any green-meter log exists; clears
 *             the green meter date.
 *  yes → yes  date may change (same conflict check as before).
 *
 * Clients that do not send `has_green_meter` keep the legacy behaviour: the
 * site is treated as having a green meter and nothing new becomes required.
 */
import {
  formatYearMonth,
  METER_PHASE_GREEN,
  MeterPhase,
  phaseConflicts,
  YearMonth,
} from './solar-meter-phase.rules';

export type FlagParse =
  { ok: true; value: boolean | null } | { ok: false; error: string };

/** `has_green_meter` from a request body. null = not sent. */
export function parseHasGreenMeter(raw: unknown): FlagParse {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (typeof raw === 'string' && raw.trim() === '') {
    return { ok: true, value: null };
  }
  if (raw === true || raw === 1) return { ok: true, value: true };
  if (raw === false || raw === 0) return { ok: true, value: false };
  if (typeof raw === 'string') {
    const v = raw.trim().toLowerCase();
    if (['true', '1', 'yes'].includes(v)) return { ok: true, value: true };
    if (['false', '0', 'no'].includes(v)) return { ok: true, value: false };
  }
  return { ok: false, error: 'has_green_meter must be true or false' };
}

/** Green meter dates can't be in the future (Pakistan calendar day). */
export function futureGreenMeterDateError(
  d: Date | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!d) return null;
  const pkToday = new Date(now.getTime() + 5 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const iso = d.toISOString().slice(0, 10);
  return iso > pkToday
    ? `Green meter connection date (${iso}) cannot be in the future`
    : null;
}

const blank = (v: string | null | undefined) => !v || !String(v).trim();

export const GREEN_METER_ERRORS = {
  dateWithoutMeter:
    'This site is marked as having no green meter — remove the green meter connection date, or mark the green meter as installed',
  dateRequired:
    'Green meter connection date is required for a green meter site',
  modelRequired: 'Meter model is required for a green meter site',
  serialRequired: 'Meter serial number is required for a green meter site',
} as const;

export type GreenMeterState = {
  hasGreenMeter: boolean;
  greenDate: Date | null;
};

export type CreateResult =
  { ok: true; value: GreenMeterState } | { ok: false; error: string };

/** Validate the green meter part of a new site registration. */
export function resolveGreenMeterOnCreate(
  input: {
    hasGreenMeter: boolean | null;
    greenDate: Date | null;
    meterModel: string | null | undefined;
    meterSerial: string | null | undefined;
  },
  now: Date = new Date(),
): CreateResult {
  if (input.hasGreenMeter === false) {
    if (input.greenDate) {
      return { ok: false, error: GREEN_METER_ERRORS.dateWithoutMeter };
    }
    return { ok: true, value: { hasGreenMeter: false, greenDate: null } };
  }
  if (input.hasGreenMeter === true) {
    if (!input.greenDate) {
      return { ok: false, error: GREEN_METER_ERRORS.dateRequired };
    }
    if (blank(input.meterModel)) {
      return { ok: false, error: GREEN_METER_ERRORS.modelRequired };
    }
    if (blank(input.meterSerial)) {
      return { ok: false, error: GREEN_METER_ERRORS.serialRequired };
    }
  }
  const future = futureGreenMeterDateError(input.greenDate, now);
  if (future) return { ok: false, error: future };
  // Legacy (flag not sent) → green meter site, nothing extra required.
  return {
    ok: true,
    value: { hasGreenMeter: true, greenDate: input.greenDate ?? null },
  };
}

export type GreenMeterTransition =
  'none' | 'activate' | 'deactivate' | 'date_change';

export type LogPhase = YearMonth & { phase: MeterPhase };

export type UpdatePlan =
  | {
      ok: true;
      transition: GreenMeterTransition;
      hasGreenMeter: boolean;
      greenDate: Date | null;
    }
  | {
      ok: false;
      status: 400 | 409;
      error: string;
      code?: 'green_meter_date_conflict' | 'green_meter_has_green_logs';
      conflicts?: LogPhase[];
    };

const sameDay = (a: Date | null, b: Date | null) =>
  (a ? a.toISOString().slice(0, 10) : null) ===
  (b ? b.toISOString().slice(0, 10) : null);

function conflictList(conflicts: LogPhase[]): string {
  const shown = conflicts
    .slice(0, 6)
    .map(
      (c) =>
        `${formatYearMonth(c)} (${c.phase === METER_PHASE_GREEN ? 'green meter' : 'before green meter'} log)`,
    )
    .join(', ');
  return `${shown}${conflicts.length > 6 ? ', …' : ''}`;
}

/**
 * Decide what an edit does to a site's green meter status.
 *
 * `greenDate`: undefined = not sent (keep), null = sent empty (keep — clearing
 * a green site's date is not supported), Date = new date.
 * `meterModel` / `meterSerial`: the effective values after the edit (incoming
 * value, else the current active meter's).
 */
export function planGreenMeterUpdate(
  input: {
    current: GreenMeterState;
    hasGreenMeter: boolean | null;
    greenDate: Date | null | undefined;
    meterModel: string | null | undefined;
    meterSerial: string | null | undefined;
    logs: LogPhase[];
  },
  now: Date = new Date(),
): UpdatePlan {
  const { current, logs } = input;
  const target = input.hasGreenMeter ?? current.hasGreenMeter;
  const incomingDate = input.greenDate instanceof Date ? input.greenDate : null;

  if (!target) {
    if (incomingDate) {
      return {
        ok: false,
        status: 400,
        error: GREEN_METER_ERRORS.dateWithoutMeter,
      };
    }
    if (!current.hasGreenMeter) {
      return {
        ok: true,
        transition: 'none',
        hasGreenMeter: false,
        greenDate: null,
      };
    }
    const greenLogs = phaseConflicts(null, logs, { hasGreenMeter: false });
    if (greenLogs.length) {
      return {
        ok: false,
        status: 409,
        code: 'green_meter_has_green_logs',
        conflicts: greenLogs,
        error: `This site already has ${greenLogs.length} green meter log${greenLogs.length === 1 ? '' : 's'}: ${conflictList(greenLogs)}. Delete those logs before marking the site as having no green meter.`,
      };
    }
    return {
      ok: true,
      transition: 'deactivate',
      hasGreenMeter: false,
      greenDate: null,
    };
  }

  const activating = !current.hasGreenMeter;
  const effectiveDate = incomingDate ?? current.greenDate;

  if (activating || input.hasGreenMeter === true) {
    if (!effectiveDate) {
      return { ok: false, status: 400, error: GREEN_METER_ERRORS.dateRequired };
    }
  }
  if (activating) {
    if (blank(input.meterModel)) {
      return {
        ok: false,
        status: 400,
        error: GREEN_METER_ERRORS.modelRequired,
      };
    }
    if (blank(input.meterSerial)) {
      return {
        ok: false,
        status: 400,
        error: GREEN_METER_ERRORS.serialRequired,
      };
    }
  }

  const dateChanged = !sameDay(effectiveDate, current.greenDate);
  if (dateChanged || activating) {
    const future = futureGreenMeterDateError(effectiveDate, now);
    if (future) return { ok: false, status: 400, error: future };
    const conflicts = phaseConflicts(effectiveDate, logs);
    if (conflicts.length) {
      return {
        ok: false,
        status: 409,
        code: 'green_meter_date_conflict',
        conflicts,
        error: `This green meter date contradicts ${conflicts.length} existing monthly log${conflicts.length === 1 ? '' : 's'}: ${conflictList(conflicts)}. Fix or delete those logs first.`,
      };
    }
  }

  return {
    ok: true,
    transition: activating ? 'activate' : dateChanged ? 'date_change' : 'none',
    hasGreenMeter: true,
    greenDate: effectiveDate ?? null,
  };
}
