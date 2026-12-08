import { Test, TestingModule } from '@nestjs/testing';
import { DataSource, In } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';

import { AppModule } from '../src/app.module';
import { DashboardService } from '../src/application/services/dashboard.service';
import { TehsilManagerService } from '../src/application/services/tehsil-manager.service';
import { resolveDashboardPeriod } from '../src/domain/utils/dashboard-period.util';
import { LocationVillage } from '../src/infrastructure/database/entities/location-village.entity';
import { Notification } from '../src/infrastructure/database/entities/notification.entity';
import { SolarEnergyLoggingMonthly } from '../src/infrastructure/database/entities/solar-energy-logging-monthly.entity';
import { SolarSystem } from '../src/infrastructure/database/entities/solar-system.entity';
import { SystemMeter } from '../src/infrastructure/database/entities/system-meter.entity';
import { User } from '../src/infrastructure/database/entities/user.entity';
import { UserTehsil } from '../src/infrastructure/database/entities/user-tehsil.entity';
import { BackfillSolarGreenMeterDate1740000000017 } from '../src/infrastructure/database/migrations/1740000000017-BackfillSolarGreenMeterDate';
import { integrationDatabaseUrl, isPostgresReachable } from './integration-env';

const ROLE_ADMIN = 'f1111111-1111-4111-a111-111111111102';
const TEHSIL = 'ALIPUR';

type Body = Record<string, unknown>;

/**
 * Solar sites registered without a green meter, end to end against Postgres:
 * registration, logging "before green meter" months, marking the green meter
 * installed later (with conflict checks), logging after it, reverting, and
 * the one-off backfill of green dates lost by the old registration form.
 */
describe('Solar site without a green meter (Postgres integration)', () => {
  let dbAvailable = false;
  let moduleRef: TestingModule | undefined;
  let ds: DataSource;
  let tm: TehsilManagerService;
  let dash: DashboardService;

  const tag = uuidv4().slice(0, 8);
  const village = `INT-GM-${tag}`;
  let userId = '';
  let villageId = '';
  const siteIds: string[] = [];
  const jwt = () => ({ sub: userId, role: 'ADMIN' });

  /** Registration payload shaped like the web form. */
  const registration = (patch: Body = {}): Body => ({
    tehsil: TEHSIL,
    village,
    settlement: '',
    installation_location: 'Rooftop',
    disco_info: 'MEPCO',
    bill_reference_number: `INT-GM-BILL-${uuidv4().slice(0, 6)}`,
    solar_panel_capacity: 10,
    inverter_capacity: 10,
    inverter_serial_number: 'INV-1',
    solar_connection_date: '2025-12-01',
    electricity_connection_date: '2020-01-01',
    ...patch,
  });

  const register = async (patch: Body = {}) => {
    const r = await tm.addSolarSystem(jwt(), registration(patch));
    if (r.statusCode === 201) siteIds.push(String((r.body as Body).id));
    return r;
  };
  const site = (id: string) =>
    ds.getRepository(SolarSystem).findOneByOrFail({ id });
  const meters = (id: string) =>
    ds.getRepository(SystemMeter).find({
      where: { solarSystemId: id },
      order: { createdAt: 'ASC' },
    });
  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

  const bulk = (systemId: string, year: number, months: Body[]) =>
    tm.saveSolarSupplyData(jwt(), {
      year,
      data: [
        {
          tehsil: TEHSIL,
          village,
          settlement: '',
          solar_system_id: systemId,
          monthlyData: months,
        },
      ],
    });
  const preGreen = (month: number): Body => ({
    month,
    meter_phase: 'pre_green',
    units_consumed_peak: 100,
    units_consumed_off_peak: 200,
  });
  const green = (month: number): Body => ({
    month,
    meter_phase: 'green',
    tou_required: false,
    export_total: 50,
    import_total: 30,
    net_total: 20,
  });
  const logFor = (systemId: string, year: number, month: number) =>
    ds
      .getRepository(SolarEnergyLoggingMonthly)
      .findOne({ where: { solarSystemId: systemId, year, month } });

  beforeAll(async () => {
    process.env.DATABASE_URL = integrationDatabaseUrl();
    dbAvailable = await isPostgresReachable();
    if (!dbAvailable) {
      console.warn('[integration] Postgres not reachable — skipping.');
      return;
    }
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    ds = moduleRef.get(DataSource);
    tm = moduleRef.get(TehsilManagerService);
    dash = moduleRef.get(DashboardService);

    userId = uuidv4();
    await ds.getRepository(User).save(
      ds.getRepository(User).create({
        id: userId,
        name: `INT gm ${tag}`,
        email: `int-gm-${tag}@example.test`,
        passwordHash: 'x',
        roleId: ROLE_ADMIN,
        isActive: true,
      }),
    );
    await ds
      .getRepository(UserTehsil)
      .save(ds.getRepository(UserTehsil).create({ userId, tehsil: TEHSIL }));
    villageId = uuidv4();
    await ds.getRepository(LocationVillage).save(
      ds.getRepository(LocationVillage).create({
        id: villageId,
        tehsil: TEHSIL,
        name: village,
        isCustom: true,
        isActive: true,
      }),
    );
  }, 120_000);

  afterAll(async () => {
    if (!dbAvailable || !moduleRef) return;
    try {
      await ds
        .getRepository(SolarEnergyLoggingMonthly)
        .delete({ solarSystemId: In(siteIds) });
      await ds
        .getRepository(SystemMeter)
        .delete({ solarSystemId: In(siteIds) });
      await ds.getRepository(SolarSystem).delete({ id: In(siteIds) });
      await ds.getRepository(Notification).delete({ userId });
      await ds.getRepository(UserTehsil).delete({ userId });
      await ds.getRepository(LocationVillage).delete({ id: villageId });
      await ds.getRepository(User).delete({ id: userId });
    } finally {
      await moduleRef.close();
    }
  }, 60_000);

  const skip = () => {
    if (!dbAvailable) {
      expect(true).toBe(true);
      return true;
    }
    return false;
  };

  // ── Registration ─────────────────────────────────────────────────────────

  describe('registration', () => {
    it('registers a site with no green meter and no meter details', async () => {
      if (skip()) return;
      const r = await register({ has_green_meter: false });
      expect(r.statusCode).toBe(201);
      const s = await site(String((r.body as Body).id));
      expect(s.hasGreenMeter).toBe(false);
      expect(s.greenMeterConnectionDate).toBeNull();
      expect(s.greenConnectionDate).toBeNull();
      expect(await meters(s.id)).toHaveLength(0);
    });

    it('takes PV / inverter details only for a green meter site', async () => {
      if (skip()) return;
      const pv = async (patch: Body) => {
        const r = await register(patch);
        expect(r.statusCode).toBe(201);
        const s = await site(String((r.body as Body).id));
        return [
          s.solarPanelCapacity,
          s.inverterCapacity,
          s.inverterSerialNumber,
        ];
      };
      const empty = {
        solar_panel_capacity: '',
        inverter_capacity: '',
        inverter_serial_number: '',
      };
      expect(await pv({ has_green_meter: false })).toEqual([null, null, null]);
      expect(await pv({ has_green_meter: false, ...empty })).toEqual([
        null,
        null,
        null,
      ]);
      expect(
        await pv({
          has_green_meter: true,
          solar_panel_capacity: '12.5',
          green_connection_date: '2026-02-10',
          current_meter: { meter_model: 'M', meter_serial_number: 'S' },
        }),
      ).toEqual([12.5, 10, 'INV-1']);
    });

    it('keeps saved PV details when an edit leaves them out', async () => {
      if (skip()) return;
      const r = await register({ has_green_meter: false });
      const id = String((r.body as Body).id);
      await ds
        .getRepository(SolarSystem)
        .update(id, { solarPanelCapacity: 7, inverterSerialNumber: 'OLD' });
      const u = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: false,
        remarks: 'edited',
      });
      expect(u.statusCode).toBe(200);
      expect(await site(id)).toMatchObject({
        solarPanelCapacity: 7,
        inverterSerialNumber: 'OLD',
        remarks: 'edited',
      });
    });

    it('records the existing grid meter without a green date on it', async () => {
      if (skip()) return;
      const r = await register({
        has_green_meter: false,
        current_meter: {
          meter_type: 'solar',
          meter_model: 'Old grid',
          meter_serial_number: 'GRID-1',
          installation_date: '',
        },
      });
      expect(r.statusCode).toBe(201);
      const id = String((r.body as Body).id);
      const [m] = await meters(id);
      expect(m).toMatchObject({
        meterModel: 'Old grid',
        meterSerialNumber: 'GRID-1',
        installationDate: null,
        isActive: true,
      });
      expect((await site(id)).greenMeterConnectionDate).toBeNull();
    });

    it.each([
      [
        'a green date on a site without a green meter',
        { has_green_meter: false, green_connection_date: '2026-01-01' },
        'no green meter',
      ],
      [
        'a green meter site without its date',
        {
          has_green_meter: true,
          current_meter: { meter_model: 'M', meter_serial_number: 'S' },
        },
        'connection date is required',
      ],
      [
        'a green meter site without the meter model',
        {
          has_green_meter: true,
          green_connection_date: '2026-01-01',
          current_meter: { meter_serial_number: 'S' },
        },
        'Meter model is required',
      ],
      [
        'a green meter site without the meter serial',
        {
          has_green_meter: true,
          green_connection_date: '2026-01-01',
          current_meter: { meter_model: 'M' },
        },
        'serial number is required',
      ],
      [
        'a future green meter date',
        {
          has_green_meter: true,
          green_connection_date: '2099-01-01',
          current_meter: { meter_model: 'M', meter_serial_number: 'S' },
        },
        'cannot be in the future',
      ],
      ['an invalid flag', { has_green_meter: 'maybe' }, 'true or false'],
    ])('refuses %s', async (_l, patch, msg) => {
      if (skip()) return;
      const before = await ds.getRepository(SolarSystem).countBy({ village });
      const r = await register(patch);
      expect(r.statusCode).toBe(400);
      expect(String((r.body as Body).message)).toContain(msg);
      expect(await ds.getRepository(SolarSystem).countBy({ village })).toBe(
        before,
      );
    });

    it('stores the green date on the site for a green meter site (form shape)', async () => {
      if (skip()) return;
      const r = await register({
        has_green_meter: true,
        green_connection_date: '2026-02-10',
        current_meter: {
          meter_type: 'solar',
          meter_model: 'E650',
          meter_serial_number: 'GM-1',
          installation_date: '2026-02-10',
        },
      });
      expect(r.statusCode).toBe(201);
      const s = await site(String((r.body as Body).id));
      expect(s.hasGreenMeter).toBe(true);
      expect(iso(s.greenMeterConnectionDate)).toBe('2026-02-10');
      expect(iso(s.greenConnectionDate)).toBe('2026-02-10');
    });

    it('legacy form shape (date only on the meter) no longer loses the green date', async () => {
      if (skip()) return;
      const r = await register({
        current_meter: {
          meter_type: 'solar',
          meter_model: 'E650',
          meter_serial_number: 'GM-2',
          installation_date: '2026-03-05',
        },
      });
      expect(r.statusCode).toBe(201);
      const s = await site(String((r.body as Body).id));
      expect(s.hasGreenMeter).toBe(true);
      expect(iso(s.greenMeterConnectionDate)).toBe('2026-03-05');
    });
  });

  // ── Full lifecycle ───────────────────────────────────────────────────────

  describe('lifecycle: no green meter → logs → green meter installed → logs → revert', () => {
    let id = '';

    it('registers the site without a green meter (with its old grid meter)', async () => {
      if (skip()) return;
      const r = await register({
        has_green_meter: false,
        current_meter: {
          meter_type: 'solar',
          meter_model: 'Old grid',
          meter_serial_number: 'GRID-9',
        },
      });
      expect(r.statusCode).toBe(201);
      id = String((r.body as Body).id);
    });

    it('API reports has_green_meter = false (site, list, record)', async () => {
      if (skip()) return;
      const one = await tm.getSolarSystem(jwt(), id);
      expect(one.body).toMatchObject({
        has_green_meter: false,
        green_meter_connection_date: null,
      });
      const list = await tm.getSolarSystems(jwt(), { tehsil: TEHSIL, village });
      const body = list.body as unknown;
      const rows: Body[] = Array.isArray(body)
        ? (body as Body[])
        : (((body as Body)?.solar_systems as Body[] | undefined) ?? []);
      const row = rows.find((r) => r.id === id);
      expect(row).toMatchObject({ has_green_meter: false });
    });

    it('logs "before green meter" months', async () => {
      if (skip()) return;
      const r = await bulk(id, 2026, [preGreen(1), preGreen(2), preGreen(3)]);
      expect(r.statusCode).toBe(201);
      expect((await logFor(id, 2026, 2))?.meterPhase).toBe('pre_green');
      const rec = await logFor(id, 2026, 1);
      const detail = await tm.getSolarSupplyDataRecord(jwt(), rec!.id);
      expect(detail.body).toMatchObject({ has_green_meter: false });
    });

    it('refuses a green meter log while the site has no green meter', async () => {
      if (skip()) return;
      const r = await bulk(id, 2026, [green(4)]);
      expect(r.statusCode).toBe(400);
      expect(String((r.body as Body).message)).toContain('no green meter yet');
      expect(await logFor(id, 2026, 4)).toBeNull();

      const single = await tm.submitSolarData(jwt(), {
        solar_system_id: id,
        year: 2026,
        ...green(4),
      });
      expect(single.statusCode).toBe(400);

      const rec = (await logFor(id, 2026, 1))!;
      const edit = await tm.updateSolarSupplyDataRecord(jwt(), rec.id, {
        ...green(1),
      });
      expect(edit.statusCode).toBe(400);
      expect((await logFor(id, 2026, 1))?.meterPhase).toBe('pre_green');
    });

    it('a phase-less consumption log defaults to "before green meter"', async () => {
      if (skip()) return;
      const r = await bulk(id, 2026, [
        { month: 4, units_consumed_peak: 5, units_consumed_off_peak: 6 },
      ]);
      expect(r.statusCode).toBe(201);
      expect((await logFor(id, 2026, 4))?.meterPhase).toBe('pre_green');
    });

    it('ordinary edits leave the site without a green meter', async () => {
      if (skip()) return;
      const r = await tm.updateSolarSystem(jwt(), id, { remarks: 'checked' });
      expect(r.statusCode).toBe(200);
      expect((await site(id)).hasGreenMeter).toBe(false);
      const bad = await tm.updateSolarSystem(jwt(), id, {
        green_connection_date: '2026-03-01',
      });
      expect(bad.statusCode).toBe(400);
      expect((await site(id)).greenMeterConnectionDate).toBeNull();
    });

    it('marking green needs the date, model and serial', async () => {
      if (skip()) return;
      const noDate = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: true,
        current_meter: { meter_model: 'E650', meter_serial_number: 'GM-9' },
      });
      expect(noDate.statusCode).toBe(400);
      expect(String((noDate.body as Body).message)).toContain(
        'date is required',
      );

      const future = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: true,
        green_connection_date: '2099-01-01',
        current_meter: { meter_model: 'E650', meter_serial_number: 'GM-9' },
      });
      expect(future.statusCode).toBe(400);
      expect((await site(id)).hasGreenMeter).toBe(false);
    });

    it('refuses a green date that would strand later "before green meter" logs', async () => {
      if (skip()) return;
      // Pre-green logs exist for Jan–Apr 2026; a February install strands Mar + Apr.
      const r = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: true,
        green_connection_date: '2026-02-15',
        current_meter: { meter_model: 'E650', meter_serial_number: 'GM-9' },
      });
      expect(r.statusCode).toBe(409);
      expect(r.body).toMatchObject({
        error: 'green_meter_date_conflict',
        conflicts: [
          { year: 2026, month: 3, meter_phase: 'pre_green' },
          { year: 2026, month: 4, meter_phase: 'pre_green' },
        ],
      });
      const s = await site(id);
      expect(s.hasGreenMeter).toBe(false);
      expect(s.greenMeterConnectionDate).toBeNull();
    });

    it('marks the green meter installed and starts a new meter record', async () => {
      if (skip()) return;
      const r = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: true,
        green_connection_date: '2026-04-20',
        current_meter: {
          meter_type: 'solar',
          meter_model: 'E650',
          meter_serial_number: 'GM-9',
          installation_date: '2026-04-20',
          update_mode: 'switch_new',
        },
      });
      expect(r.statusCode).toBe(200);
      expect(r.body).toMatchObject({
        message: 'Green meter marked as installed',
        has_green_meter: true,
      });
      const s = await site(id);
      expect(s.hasGreenMeter).toBe(true);
      expect(iso(s.greenMeterConnectionDate)).toBe('2026-04-20');
      const ms = await meters(id);
      const active = ms.filter((m) => m.isActive);
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        meterSerialNumber: 'GM-9',
        meterModel: 'E650',
      });
      expect(iso(active[0].installationDate)).toBe('2026-04-20');
      // The old grid meter is kept in history as inactive.
      expect(ms.find((m) => m.meterSerialNumber === 'GRID-9')?.isActive).toBe(
        false,
      );
    });

    it('after installation: green from the next month, either in the install month, pre-green before', async () => {
      if (skip()) return;
      expect((await bulk(id, 2026, [green(5)])).statusCode).toBe(201);
      const late = await bulk(id, 2026, [preGreen(5)]);
      expect(late.statusCode).toBe(400);
      expect(String((late.body as Body).message)).toContain(
        'after the green meter',
      );
      // April (install month) can switch to green.
      expect((await bulk(id, 2026, [green(4)])).statusCode).toBe(201);
      expect((await logFor(id, 2026, 4))?.meterPhase).toBe('green');
      // Earlier months stay "before green meter" only.
      expect((await bulk(id, 2026, [green(2)])).statusCode).toBe(400);
    });

    it('refuses to mark the site as not green while green logs exist', async () => {
      if (skip()) return;
      const r = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: false,
      });
      expect(r.statusCode).toBe(409);
      expect(r.body).toMatchObject({
        error: 'green_meter_has_green_logs',
        conflicts: [
          { year: 2026, month: 4, meter_phase: 'green' },
          { year: 2026, month: 5, meter_phase: 'green' },
        ],
      });
      expect((await site(id)).hasGreenMeter).toBe(true);
    });

    it('reverts once the green logs are removed (entered by mistake)', async () => {
      if (skip()) return;
      for (const m of [4, 5]) {
        const rec = (await logFor(id, 2026, m))!;
        expect(
          (await tm.deleteSolarSupplyDataRecord(jwt(), rec.id)).statusCode,
        ).toBe(200);
      }
      const r = await tm.updateSolarSystem(jwt(), id, {
        has_green_meter: false,
      });
      expect(r.statusCode).toBe(200);
      expect(r.body).toMatchObject({
        message: 'Site marked as having no green meter',
        has_green_meter: false,
      });
      const s = await site(id);
      expect(s.hasGreenMeter).toBe(false);
      expect(s.greenMeterConnectionDate).toBeNull();
      expect(s.greenConnectionDate).toBeNull();
      expect((await bulk(id, 2026, [green(5)])).statusCode).toBe(400);
      expect((await bulk(id, 2026, [preGreen(5)])).statusCode).toBe(201);
    });

    it('HQ solar analysis reports the site as having no green meter', async () => {
      if (skip()) return;
      const { rows } = await dash.getSolarSystemsDetail(
        TEHSIL,
        village,
        resolveDashboardPeriod({ year: 2026 }),
      );
      const row = rows.find((r) => r.solar_system_id === id)!;
      expect(row).toMatchObject({
        has_green_meter: false,
        green_meter_connection_date: null,
        months_logged: 0,
      });
      // Jan, Feb, Mar, May (April became green and was then deleted).
      expect(row.pre_green_months_logged).toBe(4);
    });
  });

  // ── Backfill migration ───────────────────────────────────────────────────

  describe('backfill of green dates lost by the old registration form', () => {
    const seed = async (opts: {
      hasGreenMeter?: boolean;
      meterDate: string | null;
      logs?: Array<{ month: number; phase: 'green' | 'pre_green' }>;
    }) => {
      const id = uuidv4();
      siteIds.push(id);
      await ds.getRepository(SolarSystem).save(
        ds.getRepository(SolarSystem).create({
          id,
          tehsil: TEHSIL,
          village,
          uniqueIdentifier: `INT-GM-BF-${id.slice(0, 8)}`,
          billReferenceNumber: `INT-GM-BF-${id.slice(0, 6)}`,
          hasGreenMeter: opts.hasGreenMeter ?? true,
        }),
      );
      await ds.getRepository(SystemMeter).save(
        ds.getRepository(SystemMeter).create({
          meterType: 'solar',
          solarSystemId: id,
          meterModel: 'M',
          meterSerialNumber: 'S',
          installationDate: opts.meterDate
            ? new Date(`${opts.meterDate}T00:00:00Z`)
            : null,
          isActive: true,
        }),
      );
      for (const l of opts.logs ?? []) {
        await ds.getRepository(SolarEnergyLoggingMonthly).save(
          ds.getRepository(SolarEnergyLoggingMonthly).create({
            solarSystemId: id,
            year: 2026,
            month: l.month,
            meterPhase: l.phase,
            importPeak: 1,
            importOffPeak: 1,
            ...(l.phase === 'green'
              ? { exportPeak: 1, exportOffPeak: 1, netPeak: 0, netOffPeak: 0 }
              : {}),
          }),
        );
      }
      return id;
    };

    it('fills consistent sites and leaves risky ones alone', async () => {
      if (skip()) return;
      const consistent = await seed({
        meterDate: '2026-03-10',
        logs: [
          { month: 2, phase: 'pre_green' },
          { month: 3, phase: 'pre_green' },
          { month: 4, phase: 'green' },
        ],
      });
      const conflicting = await seed({
        meterDate: '2026-03-10',
        logs: [{ month: 5, phase: 'pre_green' }],
      });
      const future = await seed({ meterDate: '2099-01-01' });
      const noMeterDate = await seed({ meterDate: null });
      const notGreen = await seed({
        hasGreenMeter: false,
        meterDate: '2026-03-10',
      });

      const qr = ds.createQueryRunner();
      try {
        await new BackfillSolarGreenMeterDate1740000000017().up(qr);
      } finally {
        await qr.release();
      }

      expect(iso((await site(consistent)).greenMeterConnectionDate)).toBe(
        '2026-03-10',
      );
      expect(iso((await site(consistent)).greenConnectionDate)).toBe(
        '2026-03-10',
      );
      for (const id of [conflicting, future, noMeterDate, notGreen]) {
        expect((await site(id)).greenMeterConnectionDate).toBeNull();
      }
    });
  });
});
