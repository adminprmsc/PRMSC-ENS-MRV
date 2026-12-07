import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { AppModule } from '../src/app.module';
import { TubewellOperatorService } from '../src/application/services/tubewell-operator.service';
import { WaterMeterVolumeService } from '../src/application/services/water-meter-volume.service';
import { SUBMISSION_STATUS_SUBMITTED } from '../src/domain/constants/submission.constants';
import { Submission } from '../src/infrastructure/database/entities/submission.entity';
import { User } from '../src/infrastructure/database/entities/user.entity';
import { UserWaterSystem } from '../src/infrastructure/database/entities/user-water-system.entity';
import { WaterEnergyLoggingDaily } from '../src/infrastructure/database/entities/water-energy-logging-daily.entity';
import { WaterSystem } from '../src/infrastructure/database/entities/water-system.entity';
import { integrationDatabaseUrl, isPostgresReachable } from './integration-env';

/** Tubewell operator role id (seed / InitialSchema). */
const TUBEWELL_OPERATOR_ROLE_ID = 'f1111111-1111-4111-a111-111111111101';

/** UTC calendar date (matches TypeORM `date` column serialization). */
function utcLogDate(isoYmd: string): Date {
  return new Date(`${isoYmd}T00:00:00.000Z`);
}

describe('Water bulk meter backfill (Postgres integration)', () => {
  let dbAvailable = false;
  let moduleRef: TestingModule | undefined;
  let dataSource: DataSource;
  let meterVolume: WaterMeterVolumeService;
  let tubewellOperator: TubewellOperatorService;

  let waterSystemId: string;
  let operatorUserId: string;
  let firstMeterLogId: string;
  const testTag = `int-${uuidv4().slice(0, 8)}`;
  const tehsil = 'PAKPATTAN';
  const village = `INT-VIL-${testTag}`;

  const createdLogIds: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = integrationDatabaseUrl();
    dbAvailable = await isPostgresReachable();
    if (!dbAvailable) {
      console.warn(
        '[integration] Postgres not reachable — skipping water bulk meter backfill tests. ' +
          'Start: docker compose -f docker-compose.yml -f docker-compose.dev.yml --env-file .env.docker up -d postgres',
      );
      return;
    }

    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    dataSource = moduleRef.get(DataSource);
    meterVolume = moduleRef.get(WaterMeterVolumeService);
    tubewellOperator = moduleRef.get(TubewellOperatorService);

    const userRepo = dataSource.getRepository(User);
    const operator = await userRepo
      .createQueryBuilder('u')
      .where('u.role_id = :roleId', { roleId: TUBEWELL_OPERATOR_ROLE_ID })
      .andWhere('u.is_active = true')
      .andWhere('u.signature_svg IS NOT NULL')
      .andWhere("trim(u.signature_svg) <> ''")
      .orderBy('u.created_at', 'ASC')
      .getOne();

    if (!operator) {
      throw new Error(
        'Integration fixture: no active tubewell operator with signature in database',
      );
    }
    operatorUserId = operator.id;

    waterSystemId = uuidv4();
    const wsRepo = dataSource.getRepository(WaterSystem);
    await wsRepo.save(
      wsRepo.create({
        id: waterSystemId,
        tehsil,
        village,
        settlement: '',
        uniqueIdentifier: `UID-${testTag}`,
        bulkMeterInstalled: true,
      }),
    );

    const linkRepo = dataSource.getRepository(UserWaterSystem);
    await linkRepo.save(
      linkRepo.create({
        userId: operatorUserId,
        waterSystemId,
      }),
    );

    const logRepo = dataSource.getRepository(WaterEnergyLoggingDaily);
    firstMeterLogId = uuidv4();
    await logRepo.save(
      logRepo.create({
        id: firstMeterLogId,
        waterSystemId,
        logDate: utcLogDate('2026-06-04'),
        pumpStartTime: '08:00:00',
        pumpEndTime: '11:30:00',
        pumpOperatingHours: 3.5,
        meterReadingStart: 900,
        meterReadingEnd: 1000,
        totalWaterPumped: 100,
        status: SUBMISSION_STATUS_SUBMITTED,
        signed: true,
      }),
    );
  }, 120_000);

  afterAll(async () => {
    if (!dbAvailable || !moduleRef) return;

    try {
      const logRepo = dataSource.getRepository(WaterEnergyLoggingDaily);
      const subRepo = dataSource.getRepository(Submission);
      const allLogIds = [
        firstMeterLogId,
        ...createdLogIds.filter((id) => id !== firstMeterLogId),
      ];

      for (const logId of allLogIds) {
        const subs = await subRepo.find({ where: { recordId: logId } });
        for (const sub of subs) {
          await dataSource.query(
            'DELETE FROM notifications WHERE submission_id = $1',
            [sub.id],
          );
          await dataSource.query(
            'DELETE FROM verification_logs WHERE submission_id = $1',
            [sub.id],
          );
          await subRepo.delete(sub.id);
        }
        await logRepo.delete(logId);
      }

      await dataSource.getRepository(UserWaterSystem).delete({
        userId: operatorUserId,
        waterSystemId,
      });
      await dataSource.getRepository(WaterSystem).delete(waterSystemId);
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  function skipIfNoDb(): boolean {
    if (!dbAvailable) {
      expect(true).toBe(true);
      return true;
    }
    return false;
  }

  it('logRequiresBulkMeterCapture is false before first meter log date', async () => {
    if (skipIfNoDb()) return;

    const requires = await meterVolume.logRequiresBulkMeterCapture({
      bulkMeterInstalled: true,
      waterSystemId,
      logDate: utcLogDate('2025-07-15'),
      pumpEndTime: '12:00:00',
    });
    expect(requires).toBe(false);
  });

  it('logRequiresBulkMeterCapture is false on first meter day before first interval ends', async () => {
    if (skipIfNoDb()) return;

    const requires = await meterVolume.logRequiresBulkMeterCapture({
      bulkMeterInstalled: true,
      waterSystemId,
      logDate: utcLogDate('2026-06-04'),
      pumpEndTime: '09:00:00',
    });
    expect(requires).toBe(false);
  });

  it('logRequiresBulkMeterCapture is true on/after first meter log', async () => {
    if (skipIfNoDb()) return;

    const requires = await meterVolume.logRequiresBulkMeterCapture({
      bulkMeterInstalled: true,
      waterSystemId,
      logDate: utcLogDate('2026-06-05'),
      pumpEndTime: '12:00:00',
    });
    expect(requires).toBe(true);
  });

  it('getWaterMeterContext exposes requires_bulk_meter_log for backfill date', async () => {
    if (skipIfNoDb()) return;

    const ctx = await tubewellOperator.getWaterMeterContext(operatorUserId, {
      system_id: waterSystemId,
      log_date: '2025-07-15',
    });
    expect(ctx.bulk_meter_installed).toBe(true);
    expect(ctx.requires_bulk_meter_log).toBe(false);
  });

  it('saveWaterSupplyData accepts pump-only submit before meter era', async () => {
    if (skipIfNoDb()) return;

    const result = await tubewellOperator.saveWaterSupplyData(operatorUserId, {
      year: 2025,
      status: 'submitted',
      data: [
        {
          system_id: waterSystemId,
          tehsil,
          village,
          settlement: '',
          monthlyData: [
            {
              month: 7,
              day: 20,
              pump_start_time: '07:30:00',
              pump_end_time: '11:00:00',
            },
          ],
        },
      ],
    });

    expect(result.record_ids?.length).toBe(1);
    createdLogIds.push(String(result.record_ids![0]));

    const logRepo = dataSource.getRepository(WaterEnergyLoggingDaily);
    const saved = await logRepo.findOne({
      where: { id: String(result.record_ids![0]) },
    });
    expect(saved?.meterReadingEnd).toBeNull();
    expect(saved?.pumpOperatingHours).not.toBeNull();
  });

  it('saveWaterSupplyData rejects pump-only submit in meter era', async () => {
    if (skipIfNoDb()) return;

    await expect(
      tubewellOperator.saveWaterSupplyData(operatorUserId, {
        year: 2026,
        status: 'submitted',
        data: [
          {
            system_id: waterSystemId,
            tehsil,
            village,
            settlement: '',
            monthlyData: [
              {
                month: 6,
                day: 6,
                pump_start_time: '08:00:00',
                pump_end_time: '10:00:00',
              },
            ],
          },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  // ── Correcting an older log after newer ones exist ───────────────────────

  describe('late and corrected logs', () => {
    const repo = () => dataSource.getRepository(WaterEnergyLoggingDaily);
    const get = (id: string) => repo().findOneByOrFail({ id });

    async function submit(
      day: number,
      end: number,
      times: [string, string] = ['08:00:00', '10:00:00'],
      status = 'submitted',
    ): Promise<string> {
      const res = await tubewellOperator.saveWaterSupplyData(operatorUserId, {
        year: 2026,
        status,
        data: [
          {
            system_id: waterSystemId,
            tehsil,
            village,
            settlement: '',
            monthlyData: [
              {
                month: 6,
                day,
                pump_start_time: times[0],
                pump_end_time: times[1],
                meter_reading_end: end,
              },
            ],
          },
        ],
      });
      const id = String(res.record_ids[0]);
      createdLogIds.push(id);
      return id;
    }

    async function revert(id: string) {
      await repo().update({ id }, { status: 'reverted_back' });
      await dataSource
        .getRepository(Submission)
        .update({ recordId: id }, { status: 'reverted_back' });
    }

    async function resubmit(id: string, end: number) {
      await tubewellOperator.updateWaterDraft(operatorUserId, id, {
        meter_reading_end: end,
        meter_reading_start: 1, // stale value an older app may send
      });
      await tubewellOperator.submitWaterDraft(operatorUserId, id);
    }

    const figures = async (id: string) => {
      const l = await get(id);
      return [l.meterReadingStart, l.meterReadingEnd, l.totalWaterPumped];
    };

    let a = '';
    let b = '';

    it('stores the calendar day the operator chose', async () => {
      if (skipIfNoDb()) return;
      a = await submit(10, 1500); // previous log: 4 Jun, 1000
      const [row] = await dataSource.query<{ d: string }[]>(
        'SELECT log_date::text AS d FROM water_energy_logging_daily WHERE id = $1',
        [a],
      );
      expect(row.d).toBe('2026-06-10');
      expect(await figures(a)).toEqual([1000, 1500, 500]);
    });

    it('corrects a reverted log although a newer log exists, counting water once', async () => {
      if (skipIfNoDb()) return;
      await revert(a);
      b = await submit(12, 1300); // below the wrong 1500; covers A's water too
      expect(await figures(b)).toEqual([1000, 1300, 300]);

      await resubmit(a, 1200);
      expect((await get(a)).status).toBe('submitted');
      expect(await figures(a)).toEqual([1000, 1200, 200]);
      expect(await figures(b)).toEqual([1200, 1300, 100]); // 200 + 100 = 300

      const trail = await dataSource.query<{ comment: string }[]>(
        `SELECT v.comment FROM verification_logs v JOIN submissions s ON s.id = v.submission_id
         WHERE s.record_id = $1 AND v.action_type = 'meter_start_adjusted'`,
        [b],
      );
      expect(trail).toHaveLength(1);
      expect(trail[0].comment).toContain('from 1000 to 1200');
    });

    it.each([1000, 1300, 999, 1301])(
      'refuses a correction to %d, outside its neighbours',
      async (end) => {
        if (skipIfNoDb()) return;
        await revert(a);
        await expect(resubmit(a, end)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect((await get(a)).status).toBe('reverted_back');
        await resubmit(a, 1200);
        expect(await figures(b)).toEqual([1200, 1300, 100]);
      },
    );

    it('never increases the next log when a correction goes down', async () => {
      if (skipIfNoDb()) return;
      await revert(a);
      await resubmit(a, 1150);
      expect(await figures(a)).toEqual([1000, 1150, 150]);
      expect(await figures(b)).toEqual([1200, 1300, 100]);
    });

    it('a late draft changes nothing until it is submitted', async () => {
      if (skipIfNoDb()) return;
      const d = await submit(11, 1250, ['08:00:00', '10:00:00'], 'drafted');
      expect(await figures(b)).toEqual([1200, 1300, 100]);
      await tubewellOperator.submitWaterDraft(operatorUserId, d);
      expect(await figures(d)).toEqual([1150, 1250, 100]);
      expect(await figures(b)).toEqual([1250, 1300, 50]);
    });

    it('orders an overnight run after the same day’s daytime run', async () => {
      if (skipIfNoDb()) return;
      const n = await submit(12, 1400, ['22:00:00', '02:00:00']);
      expect(await figures(n)).toEqual([1300, 1400, 100]);
      const ctx = await tubewellOperator.getWaterMeterContext(operatorUserId, {
        system_id: waterSystemId,
        log_date: '2026-06-12',
        pump_start_time: '21:00:00',
        pump_end_time: '01:00:00',
      });
      expect(ctx.previous_meter_reading_end).toBe(1300);
      expect(ctx).toHaveProperty('next_meter_reading_end', 1400);
    });

    it('tells the app the limits for the chosen date', async () => {
      if (skipIfNoDb()) return;
      const ctx = (log_date?: string) =>
        tubewellOperator.getWaterMeterContext(operatorUserId, {
          system_id: waterSystemId,
          log_date,
        });
      expect(await ctx('2026-06-05')).toMatchObject({
        previous_meter_reading_end: 1000,
        next_meter_reading_end: 1150,
        is_first_bulk_meter_log: false,
      });
      expect(await ctx('2026-06-01')).toMatchObject({
        previous_meter_reading_end: null,
        next_meter_reading_end: 1000,
        is_first_bulk_meter_log: true,
      });
      expect(await ctx()).toMatchObject({
        previous_meter_reading_end: 1400,
        next_meter_reading_end: null,
      });
    });

    it('a rejected neighbour sets no limit', async () => {
      if (skipIfNoDb()) return;
      const bad = await submit(20, 4878621);
      await expect(submit(21, 1450)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await repo().update({ id: bad }, { status: 'rejected' });
      const ok = await submit(21, 1450);
      expect(await figures(ok)).toEqual([1400, 1450, 50]);
    });

    it('re-checks the reading when submitted from the web', async () => {
      if (skipIfNoDb()) return;
      await revert(a);
      await repo().update({ id: a }, { meterReadingEnd: 1275 });
      await expect(
        tubewellOperator.submitDataForVerification(operatorUserId, {
          record_id: a,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect((await get(a)).status).toBe('reverted_back');
    });
  });
});
