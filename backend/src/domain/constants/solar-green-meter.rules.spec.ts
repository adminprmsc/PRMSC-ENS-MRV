import {
  futureGreenMeterDateError,
  GREEN_METER_ERRORS,
  LogPhase,
  parseHasGreenMeter,
  planGreenMeterUpdate,
  resolveGreenMeterOnCreate,
} from './solar-green-meter.rules';
import {
  normalizeSolarLog,
  phaseConflicts,
  phaseWindow,
} from './solar-meter-phase.rules';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
// 2026-06-15 12:00 UTC → 17:00 in Pakistan, same calendar day.
const NOW = new Date('2026-06-15T12:00:00.000Z');

describe('parseHasGreenMeter', () => {
  it.each([undefined, null, '', '   '])('treats %p as "not sent"', (v) => {
    expect(parseHasGreenMeter(v)).toEqual({ ok: true, value: null });
  });
  it.each([true, 1, 'true', 'TRUE', ' yes ', '1'])('reads %p as true', (v) => {
    expect(parseHasGreenMeter(v)).toEqual({ ok: true, value: true });
  });
  it.each([false, 0, 'false', 'No', '0'])('reads %p as false', (v) => {
    expect(parseHasGreenMeter(v)).toEqual({ ok: true, value: false });
  });
  it.each(['maybe', 2, -1, {}, [], 'y'])('rejects %p', (v) => {
    expect(parseHasGreenMeter(v)).toEqual({
      ok: false,
      error: 'has_green_meter must be true or false',
    });
  });
});

describe('futureGreenMeterDateError', () => {
  it('allows today and the past', () => {
    expect(futureGreenMeterDateError(d('2026-06-15'), NOW)).toBeNull();
    expect(futureGreenMeterDateError(d('2020-01-01'), NOW)).toBeNull();
    expect(futureGreenMeterDateError(null, NOW)).toBeNull();
  });
  it('rejects tomorrow', () => {
    expect(futureGreenMeterDateError(d('2026-06-16'), NOW)).toContain(
      'cannot be in the future',
    );
  });
  it('uses the Pakistan calendar day (UTC+5)', () => {
    // 20:00 UTC on 15 Jun is already 16 Jun in Pakistan.
    const lateUtc = new Date('2026-06-15T20:00:00.000Z');
    expect(futureGreenMeterDateError(d('2026-06-16'), lateUtc)).toBeNull();
  });
});

describe('resolveGreenMeterOnCreate', () => {
  const full = {
    greenDate: d('2026-01-10'),
    meterModel: 'Landis E650',
    meterSerial: 'SN-1',
  };

  it('green meter site with all fields', () => {
    expect(
      resolveGreenMeterOnCreate({ ...full, hasGreenMeter: true }, NOW),
    ).toEqual({
      ok: true,
      value: { hasGreenMeter: true, greenDate: d('2026-01-10') },
    });
  });

  it.each([
    ['date', { greenDate: null }, GREEN_METER_ERRORS.dateRequired],
    ['model', { meterModel: '  ' }, GREEN_METER_ERRORS.modelRequired],
    ['serial', { meterSerial: null }, GREEN_METER_ERRORS.serialRequired],
  ])('green meter site needs the %s', (_l, patch, error) => {
    expect(
      resolveGreenMeterOnCreate(
        { ...full, ...patch, hasGreenMeter: true },
        NOW,
      ),
    ).toEqual({ ok: false, error });
  });

  it('green meter date cannot be in the future', () => {
    const r = resolveGreenMeterOnCreate(
      { ...full, greenDate: d('2026-07-01'), hasGreenMeter: true },
      NOW,
    );
    expect(r.ok).toBe(false);
  });

  it('site without a green meter needs none of the green fields', () => {
    expect(
      resolveGreenMeterOnCreate(
        {
          hasGreenMeter: false,
          greenDate: null,
          meterModel: null,
          meterSerial: null,
        },
        NOW,
      ),
    ).toEqual({ ok: true, value: { hasGreenMeter: false, greenDate: null } });
  });

  it('site without a green meter may record its existing grid meter', () => {
    const r = resolveGreenMeterOnCreate(
      {
        hasGreenMeter: false,
        greenDate: null,
        meterModel: 'Old',
        meterSerial: 'G-9',
      },
      NOW,
    );
    expect(r).toEqual({
      ok: true,
      value: { hasGreenMeter: false, greenDate: null },
    });
  });

  it('site without a green meter refuses a green meter date', () => {
    expect(
      resolveGreenMeterOnCreate({ ...full, hasGreenMeter: false }, NOW),
    ).toEqual({ ok: false, error: GREEN_METER_ERRORS.dateWithoutMeter });
  });

  it('legacy client (flag not sent) keeps the old behaviour', () => {
    expect(
      resolveGreenMeterOnCreate(
        {
          hasGreenMeter: null,
          greenDate: null,
          meterModel: null,
          meterSerial: null,
        },
        NOW,
      ),
    ).toEqual({ ok: true, value: { hasGreenMeter: true, greenDate: null } });
    // …but still refuses a future date.
    expect(
      resolveGreenMeterOnCreate(
        { ...full, hasGreenMeter: null, greenDate: d('2027-01-01') },
        NOW,
      ).ok,
    ).toBe(false);
  });
});

describe('planGreenMeterUpdate', () => {
  const noMeter = { hasGreenMeter: false, greenDate: null };
  const greenSite = { hasGreenMeter: true, greenDate: d('2026-03-10') };
  const pre = (year: number, month: number): LogPhase => ({
    year,
    month,
    phase: 'pre_green',
  });
  const grn = (year: number, month: number): LogPhase => ({
    year,
    month,
    phase: 'green',
  });
  const meter = { meterModel: 'M', meterSerial: 'S' };

  describe('no green meter → no green meter', () => {
    it('is a no-op for an ordinary edit', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: noMeter,
            hasGreenMeter: null,
            greenDate: undefined,
            meterModel: null,
            meterSerial: null,
            logs: [pre(2026, 1)],
          },
          NOW,
        ),
      ).toEqual({
        ok: true,
        transition: 'none',
        hasGreenMeter: false,
        greenDate: null,
      });
    });
    it('refuses a green meter date while the site has none', () => {
      const r = planGreenMeterUpdate(
        {
          current: noMeter,
          hasGreenMeter: null,
          greenDate: d('2026-05-01'),
          ...meter,
          logs: [],
        },
        NOW,
      );
      expect(r).toMatchObject({
        ok: false,
        status: 400,
        error: GREEN_METER_ERRORS.dateWithoutMeter,
      });
    });
    it('ignores an empty date', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: noMeter,
            hasGreenMeter: false,
            greenDate: null,
            meterModel: null,
            meterSerial: null,
            logs: [],
          },
          NOW,
        ).ok,
      ).toBe(true);
    });
  });

  describe('activate (no → yes)', () => {
    it('activates with date, model and serial', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: noMeter,
            hasGreenMeter: true,
            greenDate: d('2026-05-20'),
            ...meter,
            logs: [pre(2026, 1), pre(2026, 4), pre(2026, 5)],
          },
          NOW,
        ),
      ).toEqual({
        ok: true,
        transition: 'activate',
        hasGreenMeter: true,
        greenDate: d('2026-05-20'),
      });
    });
    it.each([
      ['date', { greenDate: undefined }, GREEN_METER_ERRORS.dateRequired],
      ['date (empty)', { greenDate: null }, GREEN_METER_ERRORS.dateRequired],
      ['model', { meterModel: '' }, GREEN_METER_ERRORS.modelRequired],
      ['serial', { meterSerial: undefined }, GREEN_METER_ERRORS.serialRequired],
    ])('needs the %s', (_l, patch, error) => {
      expect(
        planGreenMeterUpdate(
          {
            current: noMeter,
            hasGreenMeter: true,
            greenDate: d('2026-05-20'),
            ...meter,
            logs: [],
            ...patch,
          },
          NOW,
        ),
      ).toMatchObject({ ok: false, status: 400, error });
    });
    it('refuses a future installation date', () => {
      const r = planGreenMeterUpdate(
        {
          current: noMeter,
          hasGreenMeter: true,
          greenDate: d('2026-06-16'),
          ...meter,
          logs: [],
        },
        NOW,
      );
      expect(r).toMatchObject({ ok: false, status: 400 });
    });
    it('refuses a date that strands later pre-green logs (409 + list)', () => {
      const r = planGreenMeterUpdate(
        {
          current: noMeter,
          hasGreenMeter: true,
          greenDate: d('2026-02-01'),
          ...meter,
          logs: [pre(2026, 1), pre(2026, 2), pre(2026, 3), pre(2026, 5)],
        },
        NOW,
      );
      expect(r).toMatchObject({
        ok: false,
        status: 409,
        code: 'green_meter_date_conflict',
        conflicts: [pre(2026, 3), pre(2026, 5)],
      });
    });
    it('allows a pre-green log in the installation month itself', () => {
      const r = planGreenMeterUpdate(
        {
          current: noMeter,
          hasGreenMeter: true,
          greenDate: d('2026-05-31'),
          ...meter,
          logs: [pre(2026, 5)],
        },
        NOW,
      );
      expect(r.ok).toBe(true);
    });
    it('activation on the first day of the current month is allowed', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: noMeter,
            hasGreenMeter: true,
            greenDate: d('2026-06-01'),
            ...meter,
            logs: [pre(2026, 6)],
          },
          NOW,
        ).ok,
      ).toBe(true);
    });
  });

  describe('deactivate (yes → no)', () => {
    it('deactivates a site with only pre-green logs and clears the date', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: false,
            greenDate: undefined,
            meterModel: null,
            meterSerial: null,
            logs: [pre(2026, 1), pre(2026, 2)],
          },
          NOW,
        ),
      ).toEqual({
        ok: true,
        transition: 'deactivate',
        hasGreenMeter: false,
        greenDate: null,
      });
    });
    it('deactivates a site with no logs at all', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: false,
            greenDate: undefined,
            ...meter,
            logs: [],
          },
          NOW,
        ),
      ).toMatchObject({ ok: true, transition: 'deactivate' });
    });
    it('refuses while green meter logs exist (409 + list)', () => {
      const r = planGreenMeterUpdate(
        {
          current: greenSite,
          hasGreenMeter: false,
          greenDate: undefined,
          ...meter,
          logs: [pre(2026, 2), grn(2026, 4), grn(2026, 3)],
        },
        NOW,
      );
      expect(r).toMatchObject({
        ok: false,
        status: 409,
        code: 'green_meter_has_green_logs',
        conflicts: [grn(2026, 3), grn(2026, 4)],
      });
      if (!r.ok) expect(r.error).toContain('2 green meter logs');
    });
    it('refuses a date sent together with "no green meter"', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: false,
            greenDate: d('2026-03-10'),
            ...meter,
            logs: [],
          },
          NOW,
        ),
      ).toMatchObject({ ok: false, status: 400 });
    });
  });

  describe('green site edits (yes → yes)', () => {
    it('keeps the date when none is sent', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: null,
            greenDate: undefined,
            meterModel: null,
            meterSerial: null,
            logs: [grn(2026, 4)],
          },
          NOW,
        ),
      ).toEqual({
        ok: true,
        transition: 'none',
        hasGreenMeter: true,
        greenDate: d('2026-03-10'),
      });
    });
    it('treats the same day as unchanged', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: true,
            greenDate: d('2026-03-10'),
            ...meter,
            logs: [],
          },
          NOW,
        ),
      ).toMatchObject({ ok: true, transition: 'none' });
    });
    it('changes the date when it agrees with history', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: null,
            greenDate: d('2026-03-01'),
            ...meter,
            logs: [pre(2026, 2), grn(2026, 4)],
          },
          NOW,
        ),
      ).toMatchObject({ ok: true, transition: 'date_change' });
    });
    it('refuses a date that contradicts history', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: greenSite,
            hasGreenMeter: null,
            greenDate: d('2026-05-01'),
            ...meter,
            logs: [grn(2026, 4)],
          },
          NOW,
        ),
      ).toMatchObject({ ok: false, status: 409 });
    });
    it('legacy green site without a date stays editable when the flag is not sent', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: { hasGreenMeter: true, greenDate: null },
            hasGreenMeter: null,
            greenDate: undefined,
            meterModel: null,
            meterSerial: null,
            logs: [pre(2025, 1), grn(2025, 2)],
          },
          NOW,
        ),
      ).toMatchObject({ ok: true, transition: 'none' });
    });
    it('explicit has_green_meter=true needs a date even on a legacy site', () => {
      expect(
        planGreenMeterUpdate(
          {
            current: { hasGreenMeter: true, greenDate: null },
            hasGreenMeter: true,
            greenDate: null,
            ...meter,
            logs: [],
          },
          NOW,
        ),
      ).toMatchObject({
        ok: false,
        status: 400,
        error: GREEN_METER_ERRORS.dateRequired,
      });
    });
  });
});

describe('meter phase rules for a site without a green meter', () => {
  const period = { year: 2026, month: 5 };

  it('only allows "before green meter" logs, whatever the date says', () => {
    for (const g of [null, '2020-01-01', '2026-05-10', '2030-01-01']) {
      expect(phaseWindow(g, period, { hasGreenMeter: false })).toEqual({
        allowed: ['pre_green'],
        defaultPhase: 'pre_green',
        reason: 'no_green_meter',
      });
    }
  });

  it('unchanged for green sites and when the flag is absent', () => {
    expect(phaseWindow(null, period).reason).toBe('no_green_meter_date');
    expect(phaseWindow(null, period, { hasGreenMeter: true }).reason).toBe(
      'no_green_meter_date',
    );
    expect(
      phaseWindow('2026-05-01', period, { hasGreenMeter: null }).reason,
    ).toBe('green_meter_month');
  });

  it('accepts a pre-green log', () => {
    const r = normalizeSolarLog(
      {
        meter_phase: 'pre_green',
        units_consumed_peak: 10,
        units_consumed_off_peak: 20,
      },
      { greenMeterDate: null, period, hasGreenMeter: false },
    );
    expect(r).toMatchObject({ ok: true, phase: 'pre_green' });
  });

  it('defaults a phase-less consumption payload to pre-green', () => {
    const r = normalizeSolarLog(
      { units_consumed_peak: 1, units_consumed_off_peak: 2 },
      { greenMeterDate: null, period, hasGreenMeter: false },
    );
    expect(r).toMatchObject({ ok: true, phase: 'pre_green' });
  });

  it.each([
    [
      'explicit green phase',
      {
        meter_phase: 'green',
        tou_required: false,
        export_total: 1,
        import_total: 1,
        net_total: 0,
      },
    ],
    [
      'legacy green-shaped payload',
      { export_total: 1, import_total: 1, net_total: 0 },
    ],
  ])('refuses a green log (%s) with a clear message', (_l, payload) => {
    const r = normalizeSolarLog(payload, {
      greenMeterDate: null,
      period,
      hasGreenMeter: false,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('no green meter yet');
  });

  it('phaseConflicts flags only green logs for a site without a meter', () => {
    expect(
      phaseConflicts(
        '2026-01-01',
        [
          { year: 2026, month: 1, phase: 'pre_green' },
          { year: 2026, month: 2, phase: 'green' },
        ],
        { hasGreenMeter: false },
      ),
    ).toEqual([{ year: 2026, month: 2, phase: 'green' }]);
  });
});
