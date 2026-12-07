import { maxExpectedMeterIncreaseM3 } from './meter-jump.rules';

const limit = (
  pumpFlowRate: number | null | undefined,
  previousLogDate: Date | string | null,
  logDate: Date | string | null,
) => maxExpectedMeterIncreaseM3({ pumpFlowRate, previousLogDate, logDate });

describe('maxExpectedMeterIncreaseM3', () => {
  it('allows one full day at twice the rated flow on the same day', () => {
    expect(limit(100, '2026-12-01', '2026-12-01')).toBe(4800);
  });

  it('grows with the days since the previous reading', () => {
    expect(limit(100, '2026-12-01', '2026-12-04')).toBe(4800 * 4);
  });

  it('treats a backfilled log like the same gap forwards', () => {
    expect(limit(100, '2026-12-04', '2026-12-01')).toBe(4800 * 4);
  });

  it.each([null, undefined, 0, 0.5, -10, NaN])(
    'falls back to the minimum flow when the rate is %p',
    (rate) => {
      expect(limit(rate, null, '2026-12-01')).toBe(2400);
    },
  );

  it('treats a missing or invalid date as one day', () => {
    expect(limit(100, null, null)).toBe(4800);
    expect(limit(100, 'bad', '2026-12-01')).toBe(4800);
  });

  it('catches the reported 38,458 → 4,878,621 jump, even after a year', () => {
    expect(limit(50.9, '2025-12-01', '2026-12-01')).toBeLessThan(
      4878621 - 38458,
    );
  });
});
