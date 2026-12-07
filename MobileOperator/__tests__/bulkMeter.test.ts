import {
  bulkMeterOrderErrorMessage,
  formatMeterM3,
  maxSubmittedMeterEndFromRows,
  meterJumpWarningMessage,
} from '../src/utils/bulkMeter';

describe('formatMeterM3', () => {
  it('formats with up to two decimal places', () => {
    expect(formatMeterM3(57082)).toMatch(/57,?082/);
    expect(formatMeterM3(1234.5)).toMatch(/1,?234\.5/);
  });
});

describe('maxSubmittedMeterEndFromRows', () => {
  it('returns max meter_reading_end from submitted rows', () => {
    const rows = [
      { status: 'submitted', meter_reading_end: 100 },
      { status: 'accepted', meter_reading_end: 250 },
      { status: 'drafted', meter_reading_end: 999 },
      { status: 'rejected', meter_reading_end: 5000 },
      { status: 'reverted_back', meter_reading_end: 4878621 },
    ];
    expect(maxSubmittedMeterEndFromRows(rows)).toBe(250);
  });

  it('ignores rows without meter_reading_end', () => {
    const rows = [
      { status: 'submitted', total_water_pumped: 40 },
      { status: 'submitted', meter_reading_end: null },
    ];
    expect(maxSubmittedMeterEndFromRows(rows)).toBeNull();
  });
});

describe('maxSubmittedMeterEndFromRows with a date', () => {
  it('only counts rows before the log date', () => {
    const rows = [
      { status: 'accepted', year: 2026, month: 12, day: 1, meter_reading_end: 100 },
      { status: 'accepted', year: 2026, month: 12, day: 3, meter_reading_end: 300 },
    ];
    expect(maxSubmittedMeterEndFromRows(rows, '2026-12-02')).toBe(100);
    expect(maxSubmittedMeterEndFromRows(rows, '2026-12-01')).toBeNull();
  });
});

describe('bulkMeterOrderErrorMessage', () => {
  it('keeps a late log below the next reading', () => {
    const msg = (end: string) =>
      bulkMeterOrderErrorMessage({
        isFirstBulkMeterLog: false,
        meterReadingStart: '',
        meterReadingEnd: end,
        previousMeterReadingEnd: 100,
        nextMeterReadingEnd: 300,
      });
    expect(msg('200')).toBeNull();
    expect(msg('300')).toContain('next log');
    expect(msg('100')).toContain('previous pump-stop reading');
  });

  it('requires pump-stop above initial reading on first log', () => {
    expect(
      bulkMeterOrderErrorMessage({
        isFirstBulkMeterLog: true,
        meterReadingStart: '100',
        meterReadingEnd: '100',
        previousMeterReadingEnd: null,
      }),
    ).toContain('initial reading');
  });

  it('requires pump-stop above previous submitted end', () => {
    expect(
      bulkMeterOrderErrorMessage({
        isFirstBulkMeterLog: false,
        meterReadingStart: '',
        meterReadingEnd: '57080',
        previousMeterReadingEnd: 57082,
      }),
    ).toContain('previous pump-stop reading');
  });

  it('returns null when reading is valid', () => {
    expect(
      bulkMeterOrderErrorMessage({
        isFirstBulkMeterLog: false,
        meterReadingStart: '',
        meterReadingEnd: '57100',
        previousMeterReadingEnd: 57082,
      }),
    ).toBeNull();
  });
});

describe('meterJumpWarningMessage', () => {
  const warn = (
    meterReadingEnd: number | null,
    baseReading: number | null,
    maxIncreaseM3: number | null,
  ) => meterJumpWarningMessage({ meterReadingEnd, baseReading, maxIncreaseM3 });

  it('warns on a huge jump', () => {
    expect(warn(4878621, 38458, 4886)).toMatch(/4,?878,?621/);
  });

  it('accepts a rise up to and including the limit', () => {
    expect(warn(38558, 38458, 4886)).toBeNull();
    expect(warn(43344, 38458, 4886)).toBeNull();
    expect(warn(43345, 38458, 4886)).not.toBeNull();
  });

  it('stays quiet when there is nothing to compare', () => {
    expect(warn(null, 38458, 4886)).toBeNull();
    expect(warn(4878621, null, 4886)).toBeNull();
    expect(warn(4878621, 38458, null)).toBeNull();
    expect(warn(4878621, 38458, NaN)).toBeNull();
    expect(warn(4878621, 38458, 0)).toBeNull();
  });
});
