import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { WaterEnergyLoggingDaily } from '../../infrastructure/database/entities/water-energy-logging-daily.entity';
import {
  MeterReadingOrderError,
  WaterMeterVolumeService,
} from './water-meter-volume.service';

function log(
  overrides: Partial<WaterEnergyLoggingDaily> = {},
): WaterEnergyLoggingDaily {
  const record = new WaterEnergyLoggingDaily();
  record.id = 'log-1';
  record.waterSystemId = 'ws-1';
  record.status = 'submitted';
  record.logDate = new Date('2025-06-01');
  record.pumpStartTime = '08:00:00';
  record.pumpEndTime = '12:00:00';
  Object.assign(record, overrides);
  return record;
}

const neighbours = (
  previousEnd: number | null,
  nextEnd: number | null = null,
) => ({ previous: null, next: null, previousEnd, nextEnd });

describe('WaterMeterVolumeService', () => {
  let service: WaterMeterVolumeService;
  const mockRepo = {
    find: jest.fn(),
    count: jest.fn(),
    createQueryBuilder: jest.fn(),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        WaterMeterVolumeService,
        {
          provide: getRepositoryToken(WaterEnergyLoggingDaily),
          useValue: mockRepo,
        },
      ],
    }).compile();

    service = module.get(WaterMeterVolumeService);
    jest.clearAllMocks();
  });

  describe('intervalVolumeFromLog', () => {
    it('computes interval from meter start and end', () => {
      const record = log({ meterReadingStart: 100, meterReadingEnd: 150 });
      const [vol, newEnd] = service.intervalVolumeFromLog(record, null);
      expect(vol).toBe(50);
      expect(newEnd).toBe(150);
    });

    it('computes interval from previous end', () => {
      const record = log({ meterReadingEnd: 200 });
      const [vol, newEnd] = service.intervalVolumeFromLog(record, 150);
      expect(vol).toBe(50);
      expect(newEnd).toBe(200);
    });
  });

  describe('resolveBulkMeterVolumes', () => {
    it('requires start reading for first log', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(null));
      await expect(
        service.resolveBulkMeterVolumes({
          waterSystemId: 'ws-1',
          logDate: new Date('2025-06-01'),
          pumpEndTime: '12:00:00',
          meterReadingEnd: 100,
          meterReadingStart: null,
        }),
      ).rejects.toThrow('meter_reading_start is required');
    });

    it('computes delta from start on first log', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(null));
      const result = await service.resolveBulkMeterVolumes({
        waterSystemId: 'ws-1',
        logDate: new Date('2025-06-01'),
        pumpEndTime: '12:00:00',
        meterReadingEnd: 150,
        meterReadingStart: 100,
      });
      expect(result.meter_reading_start).toBe(100);
      expect(result.meter_reading_end).toBe(150);
      expect(result.total_water_pumped).toBe(50);
    });

    it('rejects end reading not greater than latest submitted', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(57082));
      await expect(
        service.resolveBulkMeterVolumes({
          waterSystemId: 'ws-1',
          logDate: new Date('2025-06-02'),
          pumpEndTime: '12:00:00',
          meterReadingEnd: 57082,
        }),
      ).rejects.toBeInstanceOf(MeterReadingOrderError);

      try {
        await service.resolveBulkMeterVolumes({
          waterSystemId: 'ws-1',
          logDate: new Date('2025-06-02'),
          pumpEndTime: '12:00:00',
          meterReadingEnd: 57082,
        });
      } catch (e) {
        const err = e as MeterReadingOrderError;
        expect(err.code).toBe('meter_reading_order');
        expect(err.baseVal).toBe(57082);
      }
    });

    it('accepts higher end reading after prior submitted end', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(57082));
      const result = await service.resolveBulkMeterVolumes({
        waterSystemId: 'ws-1',
        logDate: new Date('2025-06-02'),
        pumpEndTime: '12:00:00',
        meterReadingEnd: 57100,
      });
      expect(result.meter_reading_start).toBe(57082);
      expect(result.meter_reading_end).toBe(57100);
      expect(result.total_water_pumped).toBe(18);
    });
  });

  describe('resolveBulkMeterVolumes between two logs', () => {
    const resolve = (end: number, start?: number) =>
      service.resolveBulkMeterVolumes({
        waterSystemId: 'ws-1',
        logDate: new Date('2025-06-02'),
        pumpEndTime: '12:00:00',
        meterReadingEnd: end,
        meterReadingStart: start,
      });

    it.each([100, 300, 99, 301])('refuses %d outside 100–300', async (end) => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(100, 300));
      await expect(resolve(end)).rejects.toBeInstanceOf(MeterReadingOrderError);
    });

    it('starts from the previous reading, not a stale client value', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(100, 300));
      expect(await resolve(250, 180)).toEqual({
        meter_reading_start: 100,
        meter_reading_end: 250,
        total_water_pumped: 150,
      });
    });

    it('limits a log before the first one by the next reading', async () => {
      jest
        .spyOn(service, 'getMeterNeighbours')
        .mockResolvedValue(neighbours(null, 300));
      await expect(resolve(300, 50)).rejects.toThrow('must be less than');
      expect((await resolve(250, 50)).total_water_pumped).toBe(200);
    });
  });

  describe('logRequiresBulkMeterCapture', () => {
    it('returns false when system has no bulk meter flag', async () => {
      await expect(
        service.logRequiresBulkMeterCapture({
          bulkMeterInstalled: false,
          waterSystemId: 'ws-1',
          logDate: new Date('2025-01-15'),
        }),
      ).resolves.toBe(false);
    });

    it('returns false when no submitted meter log exists yet', async () => {
      jest
        .spyOn(service, 'getEarliestSubmittedMeterLog')
        .mockResolvedValue(null);
      await expect(
        service.logRequiresBulkMeterCapture({
          bulkMeterInstalled: true,
          waterSystemId: 'ws-1',
          logDate: new Date('2025-01-15'),
        }),
      ).resolves.toBe(false);
    });

    it('returns false for log date before earliest meter log', async () => {
      jest.spyOn(service, 'getEarliestSubmittedMeterLog').mockResolvedValue(
        log({
          logDate: new Date('2025-03-01'),
          pumpEndTime: '10:00:00',
          meterReadingEnd: 1000,
        }),
      );
      await expect(
        service.logRequiresBulkMeterCapture({
          bulkMeterInstalled: true,
          waterSystemId: 'ws-1',
          logDate: new Date('2025-02-01'),
          pumpEndTime: '12:00:00',
        }),
      ).resolves.toBe(false);
    });

    it('returns true for log on or after earliest meter log', async () => {
      jest.spyOn(service, 'getEarliestSubmittedMeterLog').mockResolvedValue(
        log({
          logDate: new Date('2025-03-01'),
          pumpEndTime: '10:00:00',
          meterReadingEnd: 1000,
        }),
      );
      await expect(
        service.logRequiresBulkMeterCapture({
          bulkMeterInstalled: true,
          waterSystemId: 'ws-1',
          logDate: new Date('2025-03-01'),
          pumpEndTime: '11:00:00',
        }),
      ).resolves.toBe(true);
    });
  });
});
