import {
  findMeterNeighbours,
  MeterLog,
  pumpStopKey,
} from './meter-chain.rules';

const log = (
  id: string,
  logDate: string,
  start: string | null,
  end: string | null,
  meterReadingEnd: number | null = null,
): MeterLog => ({
  id,
  logDate,
  pumpStartTime: start,
  pumpEndTime: end,
  meterReadingEnd,
});

describe('pumpStopKey', () => {
  it('moves an overnight run to the next day, across month and year ends', () => {
    expect(pumpStopKey(log('a', '2026-12-31', '22:00', '02:00'))).toBe(
      '2027-01-01 02:00:00|2026-12-31 22:00:00',
    );
  });

  it('treats equal start and stop as a 24h run, like pump hours do', () => {
    expect(pumpStopKey(log('a', '2026-12-01', '08:00', '08:00'))).toMatch(
      /^2026-12-02 08:00:00/,
    );
  });

  it('puts an unknown stop time at the end of the day', () => {
    expect(pumpStopKey(log('a', '2026-12-01', null, null))).toMatch(
      /^2026-12-01 23:59:59/,
    );
  });

  it('is null without a date', () => {
    expect(pumpStopKey({ logDate: null })).toBeNull();
  });
});

describe('findMeterNeighbours', () => {
  const chain = [
    log('d3', '2026-12-03', '08:00', '10:00', 300),
    log('d1', '2026-12-01', '08:00', '10:00', 100),
    log('d5', '2026-12-05', '08:00', '10:00', 500),
  ];
  const at = (date: string, start: string | null, end: string | null) => {
    const n = findMeterNeighbours(log('x', date, start, end), chain);
    return [n.previousEnd, n.nextEnd];
  };

  it('uses the logs either side, whatever order they are listed in', () => {
    expect(at('2026-12-02', '08:00', '10:00')).toEqual([100, 300]);
    expect(at('2026-12-04', '08:00', '10:00')).toEqual([300, 500]);
  });

  it('has no previous before the first log and no next after the last', () => {
    expect(at('2026-11-30', '08:00', '10:00')).toEqual([null, 100]);
    expect(at('2026-12-06', '08:00', '10:00')).toEqual([500, null]);
  });

  it('orders logs of the same day by stop time', () => {
    expect(at('2026-12-03', '05:00', '07:00')).toEqual([100, 300]);
    expect(at('2026-12-03', '12:00', '14:00')).toEqual([300, 500]);
  });

  it('places an overnight log after the daytime log it followed', () => {
    expect(at('2026-12-03', '22:00', '02:00')).toEqual([300, 500]);
  });

  it('does not enforce an upper limit on out-of-order old data', () => {
    const n = findMeterNeighbours(log('x', '2026-12-02', '08:00', '10:00'), [
      log('a', '2026-12-01', '08:00', '10:00', 900),
      log('b', '2026-12-03', '08:00', '10:00', 300),
    ]);
    expect([n.previousEnd, n.nextEnd]).toEqual([900, null]);
  });

  it('ignores logs without a reading', () => {
    const n = findMeterNeighbours(log('x', '2026-12-02', '08:00', '10:00'), [
      log('a', '2026-12-01', '08:00', '10:00', null),
    ]);
    expect(n.previous).toBeNull();
  });

  it('accepts a first reading of zero as a real previous reading', () => {
    const n = findMeterNeighbours(log('x', '2026-12-02', '08:00', '10:00'), [
      log('a', '2026-12-01', '08:00', '10:00', 0),
    ]);
    expect(n.previousEnd).toBe(0);
  });
});
