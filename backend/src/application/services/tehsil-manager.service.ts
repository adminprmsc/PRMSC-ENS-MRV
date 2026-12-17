import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Between, In, Repository } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';

import {
  intersectTehsilScope,
  resolveTehsilScope,
} from '../../domain/utils/tehsil-scope.util';
import { pumpCapacityKwFromHp } from '../../domain/utils/water-pump.util';
import { canonicalTehsil } from '../../domain/constants/tehsils';
import {
  METER_PHASE_PRE_GREEN,
  formatYearMonth,
  normalizeSolarLog,
  pakistanYearMonth,
  validateLogPeriod,
  type MeterPhase,
  type SolarLogFields,
  type YearMonth,
} from '../../domain/constants/solar-meter-phase.rules';
import {
  futureGreenMeterDateError,
  parseHasGreenMeter,
  planGreenMeterUpdate,
  resolveGreenMeterOnCreate,
} from '../../domain/constants/solar-green-meter.rules';
import {
  normalizeSolarSiteType,
  SOLAR_SITE_TYPES,
} from '../../domain/constants/solar-site-types';
import { ADMIN, SUPER_ADMIN } from '../../domain/constants/roles';
import {
  toIsoDateString,
  toIsoDateTimeString,
} from '../../domain/utils/date.util';
import {
  SUBMISSION_STATUS_ACCEPTED,
  SUBMISSION_STATUS_DRAFTED,
  SUBMISSION_STATUS_REJECTED,
  SUBMISSION_STATUS_REVERTED_BACK,
  SUBMISSION_STATUS_SUBMITTED,
  MeterType,
} from '../../domain/constants/submission.constants';
import { WaterSystem } from '../../infrastructure/database/entities/water-system.entity';
import { WaterSystemCalibrationCertificate } from '../../infrastructure/database/entities/water-system-calibration-certificate.entity';
import { WaterEnergyLoggingDaily } from '../../infrastructure/database/entities/water-energy-logging-daily.entity';
import { SolarSystem } from '../../infrastructure/database/entities/solar-system.entity';
import { SystemMeter } from '../../infrastructure/database/entities/system-meter.entity';
import { SolarEnergyLoggingMonthly } from '../../infrastructure/database/entities/solar-energy-logging-monthly.entity';
import { Notification } from '../../infrastructure/database/entities/notification.entity';
import { WaterBulkCutoverLog } from '../../infrastructure/database/entities/water-bulk-cutover-log.entity';
import { cutoverImpact } from '../../domain/utils/water-cutover-impact.util';
import { wallClockKey } from '../../domain/utils/water-source.util';
import { User } from '../../infrastructure/database/entities/user.entity';
import { UserWaterSystem } from '../../infrastructure/database/entities/user-water-system.entity';
import { UserManagerOperation } from '../../infrastructure/database/entities/user-manager-operation.entity';
import { Submission } from '../../infrastructure/database/entities/submission.entity';
import { VerificationLog } from '../../infrastructure/database/entities/verification-log.entity';
import {
  SITE_DELETE_RESOURCE_SOLAR,
  SITE_DELETE_RESOURCE_WATER,
  SITE_DELETE_STATUS_APPROVED,
  SITE_DELETE_STATUS_CANCELLED,
  SITE_DELETE_STATUS_PENDING,
  SITE_DELETE_STATUS_REJECTED,
  SiteDeleteRequest,
} from '../../infrastructure/database/entities/site-delete-request.entity';
import { UserService } from './user.service';
import { StorageService } from './storage.service';
import { WorkflowService } from './workflow.service';
import { NotificationsService } from './notifications.service';
import { WaterSubmissionDetailService } from './water-submission-detail.service';
import { LocationsService } from './locations.service';
import { OperatorHelpersService } from './operator-helpers.service';
import {
  TehsilAccessDenied,
  TehsilAccessService,
} from './tehsil-access.service';
import { RbacService } from './rbac.service';

export interface JwtContext {
  sub: string;
  role?: string;
  hierarchy_rank?: number;
  tehsils?: string[];
}

export type ServiceResult<T = Record<string, unknown>> = {
  statusCode: number;
  body: T;
};

@Injectable()
export class TehsilManagerService {
  private readonly logger = new Logger(TehsilManagerService.name);

  constructor(
    @InjectRepository(WaterSystem)
    private readonly waterSystemRepo: Repository<WaterSystem>,
    @InjectRepository(WaterSystemCalibrationCertificate)
    private readonly calibrationCertRepo: Repository<WaterSystemCalibrationCertificate>,
    @InjectRepository(WaterEnergyLoggingDaily)
    private readonly waterDailyRepo: Repository<WaterEnergyLoggingDaily>,
    @InjectRepository(WaterBulkCutoverLog)
    private readonly cutoverLogRepo: Repository<WaterBulkCutoverLog>,
    @InjectRepository(SolarSystem)
    private readonly solarSystemRepo: Repository<SolarSystem>,
    @InjectRepository(SystemMeter)
    private readonly systemMeterRepo: Repository<SystemMeter>,
    @InjectRepository(SolarEnergyLoggingMonthly)
    private readonly solarMonthlyRepo: Repository<SolarEnergyLoggingMonthly>,
    @InjectRepository(Notification)
    private readonly notificationRepo: Repository<Notification>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(UserWaterSystem)
    private readonly userWaterSystemRepo: Repository<UserWaterSystem>,
    @InjectRepository(Submission)
    private readonly submissionRepo: Repository<Submission>,
    @InjectRepository(VerificationLog)
    private readonly verificationLogRepo: Repository<VerificationLog>,
    @InjectRepository(SiteDeleteRequest)
    private readonly siteDeleteRequestRepo: Repository<SiteDeleteRequest>,
    @InjectRepository(UserManagerOperation)
    private readonly managerOpRepo: Repository<UserManagerOperation>,
    private readonly userService: UserService,
    private readonly storageService: StorageService,
    private readonly workflowService: WorkflowService,
    private readonly notificationsService: NotificationsService,
    private readonly waterSubmissionDetailService: WaterSubmissionDetailService,
    private readonly operatorHelpers: OperatorHelpersService,
    private readonly tehsilAccess: TehsilAccessService,
    private readonly locationsService: LocationsService,
    private readonly rbac: RbacService,
  ) {}

  // ── RBAC / access helpers ─────────────────────────────────────────────────

  private assertMinRole(
    jwt: JwtContext,
    minRole: string,
  ): ServiceResult | null {
    if (!this.rbac.rankAtLeast(jwt.role, minRole)) {
      return {
        statusCode: 403,
        body: {
          message: `Access Forbidden: ${minRole} role required`,
          your_role: jwt.role,
        },
      };
    }
    return null;
  }

  private async assertTehsilManagerRequired(
    jwt: JwtContext,
  ): Promise<ServiceResult | null> {
    if (this.rbac.normalizeRoleCode(jwt.role) !== ADMIN) {
      return {
        statusCode: 403,
        body: {
          message: 'Access Forbidden: tehsil manager role required',
          your_role: jwt.role,
        },
      };
    }
    const user = await this.userService.getUserById(jwt.sub);
    if (!user) {
      return { statusCode: 404, body: { message: 'User not found' } };
    }
    const tehsils = await this.rbac.userAssignedTehsils(user);
    if (!tehsils || tehsils.size === 0) {
      return {
        statusCode: 403,
        body: { message: 'No tehsil assignments — contact operations' },
      };
    }
    return null;
  }

  private tehsilDenied(exc: unknown): ServiceResult | null {
    if (exc instanceof TehsilAccessDenied) {
      return { statusCode: 403, body: { message: String(exc) } };
    }
    return null;
  }

  private async loadActor(jwt: JwtContext): Promise<User | null> {
    return this.userService.getUserById(jwt.sub);
  }

  private scopeTehsilsFromJwt(jwt: JwtContext): string[] {
    const raw = jwt.tehsils;
    if (!Array.isArray(raw)) return [];
    return raw.map((t) => String(t).trim()).filter(Boolean);
  }

  private dateSeries(endDay: Date, days: number): Date[] {
    const out: Date[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(endDay);
      d.setDate(d.getDate() - i);
      out.push(d);
    }
    return out;
  }

  private isoDate(d: unknown): string | null {
    return toIsoDateString(d);
  }

  private parseIsoDate(s: string): Date | null {
    return this.operatorHelpers.parseDate(s);
  }

  private todayDate(): Date {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  private pctChange(a: number | null, b: number | null): number | null {
    if (a === null || b === null) return null;
    if (Math.abs(b) < 1e-9) return null;
    return (a - b) / b;
  }

  private coerceString(value: unknown, fallback = ''): string {
    if (value === null || value === undefined) {
      return fallback;
    }
    if (typeof value === 'string') {
      return value;
    }
    if (typeof value === 'number' || typeof value === 'boolean') {
      return String(value);
    }
    return fallback;
  }

  private coerceOptionalBool(value: unknown): boolean | null {
    if (value === null || value === undefined) {
      return null;
    }
    if (typeof value === 'boolean') {
      return value;
    }
    if (typeof value !== 'string' && typeof value !== 'number') {
      return null;
    }
    const s = String(value).trim().toLowerCase();
    if (['1', 'true', 'yes', 'y', 'on'].includes(s)) return true;
    if (['0', 'false', 'no', 'n', 'off'].includes(s)) return false;
    return null;
  }

  private coerceOptionalDate(value: unknown): Date | null {
    if (value === null || value === '') {
      return null;
    }
    if (value instanceof Date) {
      return value;
    }
    if (typeof value === 'string' || typeof value === 'number') {
      return this.operatorHelpers.parseDate(String(value));
    }
    return null;
  }

  private requireFields(
    data: Record<string, unknown>,
    keys: string[],
  ): string[] {
    const missing: string[] = [];
    for (const k of keys) {
      const v = data[k];
      if (v === null || v === undefined) {
        missing.push(k);
        continue;
      }
      if (typeof v === 'string' && !v.trim()) missing.push(k);
    }
    return missing;
  }

  /**
   * Validate a monthly solar log for a site + period against the meter-phase
   * rules (period sanity, green-meter window, per-phase fields).
   */
  private validateSolarLog(
    system: SolarSystem,
    year: unknown,
    month: unknown,
    payload: Record<string, unknown>,
  ):
    | { ok: true; period: YearMonth; phase: MeterPhase; fields: SolarLogFields }
    | { ok: false; message: string } {
    const { period, error } = validateLogPeriod(year, month);
    if (error || !period)
      return { ok: false, message: error ?? 'Invalid period' };
    const n = normalizeSolarLog(payload, {
      greenMeterDate: system.greenMeterConnectionDate,
      period,
      hasGreenMeter: system.hasGreenMeter,
    });
    if (!n.ok) return { ok: false, message: n.error };
    return { ok: true, period, phase: n.phase, fields: n.fields };
  }

  private solarMonthlyResponseFields(
    record: SolarEnergyLoggingMonthly,
  ): Record<string, unknown> {
    const phase: MeterPhase = record.meterPhase ?? 'green';
    if (phase === METER_PHASE_PRE_GREEN) {
      // A single total is stored in import_off_peak with import_peak left null.
      const split =
        record.importPeak !== null && record.importPeak !== undefined;
      const total = split
        ? (record.importPeak ?? 0) + (record.importOffPeak ?? 0)
        : (record.importOffPeak ?? 0);
      return {
        meter_phase: phase,
        tou_required: split,
        units_consumed_peak: split ? record.importPeak : null,
        units_consumed_off_peak: split ? record.importOffPeak : null,
        units_consumed_total: total,
        export_total: null,
        import_total: total,
        net_total: null,
      };
    }
    const touRequired = [
      record.exportPeak,
      record.importPeak,
      record.netPeak,
    ].some((v) => v !== null && v !== undefined);
    let exportTotal: number | null;
    let importTotal: number | null;
    let netTotal: number | null;
    if (touRequired) {
      exportTotal = (record.exportOffPeak ?? 0) + (record.exportPeak ?? 0);
      importTotal = (record.importOffPeak ?? 0) + (record.importPeak ?? 0);
      netTotal = (record.netOffPeak ?? 0) + (record.netPeak ?? 0);
    } else {
      exportTotal = record.exportOffPeak ?? null;
      importTotal = record.importOffPeak ?? null;
      netTotal = record.netOffPeak ?? null;
    }
    return {
      meter_phase: phase,
      tou_required: touRequired,
      units_consumed_peak: null,
      units_consumed_off_peak: null,
      units_consumed_total: null,
      export_total: exportTotal,
      import_total: importTotal,
      net_total: netTotal,
    };
  }

  private currentMeterPayload(
    data: Record<string, unknown>,
    meterType: string,
    fallback: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const raw = data.current_meter;
    const pick = (fieldKey: string, legacyKey: string): unknown => {
      if (raw && typeof raw === 'object' && fieldKey in raw) {
        return (raw as Record<string, unknown>)[fieldKey];
      }
      if (legacyKey in data) return data[legacyKey];
      return fallback[fieldKey];
    };
    return {
      meter_type: meterType,
      meter_model: this.operatorHelpers.coerceOptionalStr(
        pick('meter_model', 'meter_model'),
      ),
      meter_serial_number: this.operatorHelpers.coerceOptionalStr(
        pick('meter_serial_number', 'meter_serial_number'),
      ),
      meter_accuracy_class: this.operatorHelpers.coerceOptionalStr(
        pick('meter_accuracy_class', 'meter_accuracy_class'),
      ),
      installation_date: this.coerceOptionalDate(
        pick('installation_date', 'installation_date'),
      ),
    };
  }

  private async meterHistoryPayload(
    system: WaterSystem | SolarSystem,
    meterType: string,
  ): Promise<Record<string, unknown>[]> {
    const meters = await this.operatorHelpers.getSystemMeters(
      system,
      this.systemMeterRepo,
    );
    const rows = meters.filter((m) => m.meterType === meterType);
    rows.sort((a, b) => {
      const ta = a.createdAt?.getTime() ?? 0;
      const tb = b.createdAt?.getTime() ?? 0;
      if (tb !== ta) return tb - ta;
      return String(b.id).localeCompare(String(a.id));
    });
    return rows
      .map((m) => this.operatorHelpers.meterToDict(m))
      .filter((d): d is Record<string, unknown> => d !== null);
  }

  private meterUpdateMode(data: Record<string, unknown>): string {
    let raw = data.meter_update_mode;
    const currentMeter = data.current_meter;
    if (
      currentMeter &&
      typeof currentMeter === 'object' &&
      (currentMeter as Record<string, unknown>).update_mode !== undefined
    ) {
      raw = (currentMeter as Record<string, unknown>).update_mode;
    }
    let mode =
      raw !== null && raw !== undefined
        ? this.coerceString(raw).trim().toLowerCase()
        : 'auto';
    if (!['auto', 'update_current', 'switch_new'].includes(mode)) mode = 'auto';
    return mode;
  }

  private validateWaterSystemMeterLogic(payload: Record<string, unknown>): {
    ok: boolean;
    err: string | null;
  } {
    const baseMissing = this.requireFields(payload, ['pump_horse_power']);
    if (baseMissing.length) {
      return {
        ok: false,
        err: `Missing required equipment field(s): ${baseMissing.join(', ')}`,
      };
    }
    const bmi = this.coerceOptionalBool(payload.bulk_meter_installed);
    const bulkInstalled = bmi === true;
    if (bulkInstalled) {
      const missing = this.requireFields(payload, [
        'meter_model',
        'meter_serial_number',
        'meter_accuracy_class',
        'installation_date',
      ]);
      if (missing.length) {
        return {
          ok: false,
          err: `Missing required bulk meter field(s): ${missing.join(', ')}`,
        };
      }
      return { ok: true, err: null };
    }
    const missing = this.requireFields(payload, [
      'ohr_tank_capacity',
      'ohr_fill_required',
      'pump_head',
      'pump_horse_power',
      'time_to_fill',
    ]);
    if (missing.length) {
      return {
        ok: false,
        err: `Missing required no-bulk-meter field(s): ${missing.join(', ')}`,
      };
    }
    return { ok: true, err: null };
  }

  private waterDailyStatusBucket(
    rec: WaterEnergyLoggingDaily | null,
  ): [string, Record<string, unknown> | null] {
    if (!rec) return ['missing', null];
    let st: string;
    if (rec.status === SUBMISSION_STATUS_DRAFTED) st = 'draft';
    else if (rec.status === SUBMISSION_STATUS_SUBMITTED) st = 'submitted';
    else if (rec.status === SUBMISSION_STATUS_ACCEPTED) st = 'accepted';
    else if (rec.status === SUBMISSION_STATUS_REJECTED) st = 'rejected';
    else if (rec.status === SUBMISSION_STATUS_REVERTED_BACK)
      st = 'reverted_back';
    else st = rec.status || 'unknown';
    return [st, { record_id: String(rec.id), status: rec.status }];
  }

  private toFloatOrNone(value: unknown): number | null {
    if (value === null || value === '') return null;
    try {
      return Number(value);
    } catch {
      return null;
    }
  }

  private operatorPayload(op: User): Record<string, unknown> {
    return {
      id: String(op.id),
      name: op.name,
      email: op.email,
      phone: op.phone || null,
    };
  }

  private async getActiveMeter(
    system: WaterSystem | SolarSystem,
  ): Promise<SystemMeter | null> {
    return this.operatorHelpers.getActiveMeter(system, this.systemMeterRepo);
  }

  /**
   * Parse the bulk-meter start (Pakistan wall-clock date + time) from a
   * water-system payload. `undefined` = not sent (leave unchanged);
   * `null` = cleared (fall back to the first meter reading).
   */
  private parseBulkMeterSince(data: Record<string, unknown>):
    | {
        ok: true;
        value: { date: Date | null; time: string | null } | undefined;
      }
    | { ok: false; message: string } {
    if (
      !('bulk_meter_since_date' in data) &&
      !('bulk_meter_since_time' in data)
    ) {
      return { ok: true, value: undefined };
    }
    const rawDate = this.coerceString(data.bulk_meter_since_date).trim();
    const rawTime = this.coerceString(data.bulk_meter_since_time).trim();
    if (!rawDate) {
      if (rawTime) {
        return {
          ok: false,
          message: 'Bulk meter start time needs a start date',
        };
      }
      return { ok: true, value: { date: null, time: null } };
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) {
      return { ok: false, message: 'Bulk meter start date must be YYYY-MM-DD' };
    }
    const d = new Date(`${rawDate}T00:00:00.000Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== rawDate) {
      return {
        ok: false,
        message: 'Bulk meter start date is not a valid date',
      };
    }
    const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(rawTime || '00:00');
    if (
      !tm ||
      Number(tm[1]) > 23 ||
      Number(tm[2]) > 59 ||
      Number(tm[3] ?? 0) > 59
    ) {
      return {
        ok: false,
        message: 'Bulk meter start time must be HH:MM (24-hour)',
      };
    }
    const time = `${tm[1].padStart(2, '0')}:${tm[2]}:${tm[3] ?? '00'}`;
    const pkNow = new Date(Date.now() + 5 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
    if (`${rawDate} ${time}` > pkNow) {
      return { ok: false, message: 'Bulk meter start cannot be in the future' };
    }
    return { ok: true, value: { date: d, time } };
  }

  /** Green meter dates can't be in the future (Pakistan calendar day). */
  private futureGreenMeterDateError(d: Date | null): string | null {
    return futureGreenMeterDateError(d);
  }

  private applySolarFields(
    record: SolarEnergyLoggingMonthly,
    phase: MeterPhase,
    fields: SolarLogFields,
  ): void {
    record.meterPhase = phase;
    record.exportOffPeak = fields.exportOffPeak;
    record.exportPeak = fields.exportPeak;
    record.importOffPeak = fields.importOffPeak;
    record.importPeak = fields.importPeak;
    record.netOffPeak = fields.netOffPeak;
    record.netPeak = fields.netPeak;
  }

  private async upsertMeter(
    params: Parameters<OperatorHelpersService['upsertActiveSystemMeter']>[0],
  ): Promise<SystemMeter | null> {
    return this.operatorHelpers.upsertActiveSystemMeter(
      params,
      this.systemMeterRepo,
    );
  }

  // ── Route handlers (tehsil_manager_bp) ─────────────────────────────────────

  async getWaterAnomalies(
    jwt: JwtContext,
    query: {
      days?: string;
      end_date?: string;
      tehsil?: string;
      village?: string;
    },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    let days: number;
    try {
      days = parseInt(query.days || '4', 10);
      if (Number.isNaN(days)) throw new Error('invalid');
    } catch {
      return { statusCode: 400, body: { message: 'days must be an integer' } };
    }
    days = Math.max(4, Math.min(days, 14));

    let endDay: Date;
    const endDateS = (query.end_date || '').trim();
    if (endDateS) {
      endDay = this.parseIsoDate(endDateS) as Date;
      if (!endDay) {
        return {
          statusCode: 400,
          body: { message: 'Invalid end_date; use YYYY-MM-DD' },
        };
      }
    } else {
      endDay = this.todayDate();
    }

    const tehsilFilter = (query.tehsil || '').trim();
    const villageFilter = (query.village || '').trim();
    const jwtScopeTehsils = this.scopeTehsilsFromJwt(jwt);

    const where: Record<string, unknown> = {};
    if (jwtScopeTehsils.length) where.tehsil = In(jwtScopeTehsils);
    if (tehsilFilter && tehsilFilter !== 'All Tehsils')
      where.tehsil = tehsilFilter;
    if (villageFilter && villageFilter !== 'All Villages')
      where.village = villageFilter;

    const systems = await this.waterSystemRepo.find({
      where: where as never,
      order: { tehsil: 'ASC', village: 'ASC', uniqueIdentifier: 'ASC' },
    });

    const daysList = this.dateSeries(endDay, days);
    const wsIds = systems.map((s) => s.id);
    let records: WaterEnergyLoggingDaily[] = [];
    let subs: Submission[] = [];
    if (wsIds.length) {
      records = await this.waterDailyRepo.find({
        where: {
          waterSystemId: In(wsIds),
          logDate: In(daysList),
        },
      });
      const recIds = records.map((r) => r.id);
      if (recIds.length) {
        subs = await this.submissionRepo.find({
          where: {
            submissionType: 'water_system',
            recordId: In(recIds),
          },
        });
      }
    }

    const recByWsDay = new Map<string, WaterEnergyLoggingDaily>();
    for (const r of records) {
      recByWsDay.set(`${r.waterSystemId}|${this.isoDate(r.logDate)}`, r);
    }
    const subByRec = new Map<string, Submission>();
    for (const s of subs) subByRec.set(String(s.recordId), s);

    // Pre-load all operator users in one batch to eliminate the inner-loop N+1.
    const operatorIds = [
      ...new Set(
        [...subByRec.values()]
          .map((s) => s.operatorId)
          .filter((id): id is string => !!id),
      ),
    ];
    const operatorById = new Map<string, User>();
    if (operatorIds.length) {
      const users = await this.userRepo.findBy({ id: In(operatorIds) });
      for (const u of users) operatorById.set(u.id, u);
    }

    const items: Record<string, unknown>[] = [];
    for (const ws of systems) {
      try {
        await this.tehsilAccess.assertUserMayAccessTehsil(user, ws.tehsil);
      } catch (exc) {
        if (this.tehsilDenied(exc)) continue;
        throw exc;
      }

      const series: Record<string, unknown>[] = [];
      const anomalies: Record<string, unknown>[] = [];

      for (const d of daysList) {
        const r = recByWsDay.get(`${ws.id}|${this.isoDate(d)}`);
        const sub = r ? subByRec.get(String(r.id)) : undefined;
        const opUser: User | null = sub?.operatorId
          ? (operatorById.get(sub.operatorId) ?? null)
          : null;

        series.push({
          date: this.isoDate(d),
          status: r?.status ?? null,
          pump_operating_hours: r?.pumpOperatingHours ?? null,
          total_water_pumped: r?.totalWaterPumped ?? null,
          record_id: r ? String(r.id) : null,
          operator: opUser ? this.operatorPayload(opUser) : null,
        });

        if (!r) {
          anomalies.push({
            date: this.isoDate(d),
            code: 'missing_log',
            severity: 'high',
            message: 'No daily log found for this date.',
          });
          continue;
        }
        if (r.status === SUBMISSION_STATUS_DRAFTED) {
          anomalies.push({
            date: this.isoDate(d),
            code: 'draft_not_submitted',
            severity: 'medium',
            message: 'Log exists but is still a draft.',
          });
        }
        if (ws.bulkMeterInstalled) {
          const twp = r.totalWaterPumped;
          if (
            twp === null ||
            twp === undefined ||
            (typeof twp === 'number' && twp <= 0)
          ) {
            anomalies.push({
              date: this.isoDate(d),
              code: 'water_volume_missing_or_zero',
              severity: 'high',
              message:
                'Bulk meter system but total water pumped is missing or zero.',
            });
          }
        }
      }

      if (daysList.length >= 4 && ws.bulkMeterInstalled) {
        for (let idx = 3; idx < daysList.length; idx++) {
          const d = daysList[idx];
          const cur = recByWsDay.get(`${ws.id}|${this.isoDate(d)}`);
          if (
            !cur ||
            cur.totalWaterPumped === null ||
            cur.totalWaterPumped === undefined
          )
            continue;
          const prevVals: number[] = [];
          for (let j = idx - 3; j < idx; j++) {
            const rprev = recByWsDay.get(
              `${ws.id}|${this.isoDate(daysList[j])}`,
            );
            if (
              rprev?.totalWaterPumped !== null &&
              rprev?.totalWaterPumped !== undefined
            ) {
              prevVals.push(Number(rprev.totalWaterPumped));
            }
          }
          if (prevVals.length < 3) continue;
          const avg3 = prevVals.reduce((a, b) => a + b, 0) / 3.0;
          if (avg3 <= 0) continue;
          const curv = Number(cur.totalWaterPumped);
          if (curv > avg3 * 1.1) {
            anomalies.push({
              date: this.isoDate(d),
              code: 'water_volume_sudden_increase_vs_3day_avg',
              severity: 'high',
              message: `Total water pumped ${curv.toFixed(2)} is >10% above 3-day average ${avg3.toFixed(2)}.`,
              baseline_avg_3d: avg3,
              value: curv,
            });
          } else if (curv < avg3 * 0.5) {
            anomalies.push({
              date: this.isoDate(d),
              code: 'water_volume_sudden_decrease_vs_3day_avg',
              severity: 'high',
              message: `Total water pumped ${curv.toFixed(2)} is >50% below 3-day average ${avg3.toFixed(2)}.`,
              baseline_avg_3d: avg3,
              value: curv,
            });
          }
        }
      }

      items.push({
        water_system: {
          id: String(ws.id),
          unique_identifier: ws.uniqueIdentifier,
          tehsil: ws.tehsil,
          village: ws.village,
          settlement: ws.settlement || '',
          bulk_meter_installed: Boolean(ws.bulkMeterInstalled),
        },
        series,
        anomalies,
      });
    }

    return {
      statusCode: 200,
      body: { end_date: this.isoDate(endDay), days, items },
    };
  }

  async getLoggingCompliance(
    jwt: JwtContext,
    query: {
      water_date?: string;
      solar_year?: string;
      solar_month?: string;
    },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const ts = [...(await this.rbac.userAssignedTehsils(user))];

    let waterDay: Date;
    try {
      if (query.water_date) {
        waterDay = this.parseIsoDate(query.water_date) as Date;
        if (!waterDay) throw new Error('invalid');
      } else {
        waterDay = this.todayDate();
      }
    } catch {
      return {
        statusCode: 400,
        body: { message: 'Invalid water_date; use YYYY-MM-DD' },
      };
    }

    let solarYear = query.solar_year
      ? parseInt(query.solar_year, 10)
      : this.todayDate().getFullYear();
    let solarMonth = query.solar_month
      ? parseInt(query.solar_month, 10)
      : this.todayDate().getMonth() + 1;
    if (Number.isNaN(solarYear)) solarYear = this.todayDate().getFullYear();
    if (Number.isNaN(solarMonth)) solarMonth = this.todayDate().getMonth() + 1;
    if (solarMonth < 1 || solarMonth > 12) {
      return { statusCode: 400, body: { message: 'solar_month must be 1–12' } };
    }

    let waterSystems: WaterSystem[];
    let solarSystems: SolarSystem[];
    if (ts.length) {
      waterSystems = await this.waterSystemRepo.find({
        where: { tehsil: In(ts) },
        order: { tehsil: 'ASC', village: 'ASC', uniqueIdentifier: 'ASC' },
      });
      solarSystems = await this.solarSystemRepo.find({
        where: { tehsil: In(ts) },
        order: { tehsil: 'ASC', village: 'ASC', uniqueIdentifier: 'ASC' },
      });
    } else {
      return {
        statusCode: 200,
        body: {
          water_date: this.isoDate(waterDay),
          solar_year: solarYear,
          solar_month: solarMonth,
          water_systems: [],
          solar_systems: [],
        },
      };
    }

    const wsIds = waterSystems.map((ws) => ws.id);
    const operatorsByWaterId: Record<string, Record<string, unknown>[]> = {};
    for (const wid of wsIds) operatorsByWaterId[String(wid)] = [];

    if (wsIds.length) {
      const opRows = await this.userWaterSystemRepo
        .createQueryBuilder('uws')
        .innerJoinAndSelect('uws.user', 'user')
        .where('uws.water_system_id IN (:...ids)', { ids: wsIds })
        .orderBy('user.name', 'ASC')
        .getMany();
      for (const row of opRows) {
        const wid = String(row.waterSystemId);
        if (!operatorsByWaterId[wid]) operatorsByWaterId[wid] = [];
        if (row.user)
          operatorsByWaterId[wid].push(this.operatorPayload(row.user));
      }
    }

    // Batch-load all daily water logs for the requested date in one query.
    const waterSystemIds = waterSystems.map((ws) => ws.id);
    const waterRecsBySystemId = new Map<string, WaterEnergyLoggingDaily>();
    if (waterSystemIds.length) {
      const waterRecs = await this.waterDailyRepo.find({
        where: { waterSystemId: In(waterSystemIds), logDate: waterDay },
        select: { id: true, waterSystemId: true, status: true },
      });
      for (const r of waterRecs)
        waterRecsBySystemId.set(String(r.waterSystemId), r);
    }

    const outWater: Record<string, unknown>[] = [];
    for (const ws of waterSystems) {
      const rec = waterRecsBySystemId.get(String(ws.id)) ?? null;
      let bucket: string;
      if (!rec) bucket = 'missing';
      else if (rec.status === SUBMISSION_STATUS_DRAFTED) bucket = 'draft';
      else if (rec.status === SUBMISSION_STATUS_SUBMITTED) bucket = 'submitted';
      else if (rec.status === SUBMISSION_STATUS_ACCEPTED) bucket = 'accepted';
      else if (rec.status === SUBMISSION_STATUS_REJECTED) bucket = 'rejected';
      else if (rec.status === SUBMISSION_STATUS_REVERTED_BACK)
        bucket = 'reverted_back';
      else bucket = rec.status || 'unknown';

      outWater.push({
        id: String(ws.id),
        tehsil: ws.tehsil,
        village: ws.village,
        settlement: ws.settlement,
        unique_identifier: ws.uniqueIdentifier,
        assigned_operators: operatorsByWaterId[String(ws.id)] || [],
        daily_status: bucket,
        daily_log: rec
          ? { record_id: String(rec.id), status: rec.status }
          : null,
      });
    }

    // Batch-load all solar monthly logs for the requested period in one query.
    const solarSystemIds = solarSystems.map((ss) => ss.id);
    const solarRecsBySystemId = new Map<string, SolarEnergyLoggingMonthly>();
    if (solarSystemIds.length) {
      const solarRecs = await this.solarMonthlyRepo.find({
        where: {
          solarSystemId: In(solarSystemIds),
          year: solarYear,
          month: solarMonth,
        },
        select: { id: true, solarSystemId: true },
      });
      for (const r of solarRecs)
        solarRecsBySystemId.set(String(r.solarSystemId), r);
    }

    const outSolar: Record<string, unknown>[] = [];
    for (const ss of solarSystems) {
      const mrec = solarRecsBySystemId.get(String(ss.id)) ?? null;
      outSolar.push({
        id: String(ss.id),
        tehsil: ss.tehsil,
        village: ss.village,
        settlement: ss.settlement,
        unique_identifier: ss.uniqueIdentifier,
        monthly_status: mrec ? 'logged' : 'missing',
        monthly_log: mrec
          ? { record_id: String(mrec.id), has_data: true }
          : null,
      });
    }

    return {
      statusCode: 200,
      body: {
        water_date: this.isoDate(waterDay),
        solar_year: solarYear,
        solar_month: solarMonth,
        water_systems: outWater,
        solar_systems: outSolar,
      },
    };
  }

  async getWaterDailyLoggingRange(
    jwt: JwtContext,
    query: { water_system_id?: string; date_from?: string; date_to?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const waterSystemId = (query.water_system_id || '').trim();
    if (!waterSystemId) {
      return {
        statusCode: 400,
        body: { message: 'water_system_id is required' },
      };
    }
    if (!query.date_from || !query.date_to) {
      return {
        statusCode: 400,
        body: { message: 'date_from and date_to are required (YYYY-MM-DD)' },
      };
    }

    const d0 = this.parseIsoDate(query.date_from);
    const d1 = this.parseIsoDate(query.date_to);
    if (!d0 || !d1) {
      return {
        statusCode: 400,
        body: { message: 'Invalid date; use YYYY-MM-DD' },
      };
    }
    if (d1 < d0) {
      return {
        statusCode: 400,
        body: { message: 'date_to must be on or after date_from' },
      };
    }

    const ws = await this.waterSystemRepo.findOne({
      where: { id: waterSystemId },
    });
    if (!ws) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user, ws);
    } catch (exc) {
      const d = this.tehsilDenied(exc);
      if (d) return d;
      throw exc;
    }

    const opRows = await this.userWaterSystemRepo
      .createQueryBuilder('uws')
      .innerJoinAndSelect('uws.user', 'user')
      .where('uws.water_system_id = :id', { id: ws.id })
      .orderBy('user.name', 'ASC')
      .getMany();
    const assignedOperators = opRows
      .filter((r) => r.user)
      .map((r) => this.operatorPayload(r.user));

    const records = await this.waterDailyRepo.find({
      where: {
        waterSystemId: ws.id,
        logDate: Between(d0, d1),
      },
      select: { id: true, logDate: true, status: true },
    });
    const recByDate = new Map<string, WaterEnergyLoggingDaily>();
    for (const rec of records) {
      const key = this.isoDate(rec.logDate);
      if (key) recByDate.set(key, rec);
    }

    const daysOut: Record<string, unknown>[] = [];
    const cur = new Date(d0);
    while (cur <= d1) {
      const iso = this.isoDate(cur)!;
      const rec = recByDate.get(iso) ?? null;
      const [st, logPayload] = this.waterDailyStatusBucket(rec);
      daysOut.push({
        date: iso,
        daily_status: st,
        daily_log: logPayload,
      });
      cur.setDate(cur.getDate() + 1);
    }

    return {
      statusCode: 200,
      body: {
        water_system_id: String(ws.id),
        unique_identifier: ws.uniqueIdentifier,
        village: ws.village,
        tehsil: ws.tehsil,
        settlement: ws.settlement,
        date_from: this.isoDate(d0),
        date_to: this.isoDate(d1),
        assigned_operators: assignedOperators,
        days: daysOut,
      },
    };
  }

  async getSolarMonthlyYearRange(
    jwt: JwtContext,
    query: { solar_system_id?: string; year?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const solarSystemId = (query.solar_system_id || '').trim();
    const year = query.year ? parseInt(query.year, 10) : NaN;
    if (!solarSystemId) {
      return {
        statusCode: 400,
        body: { message: 'solar_system_id is required' },
      };
    }
    if (!query.year || Number.isNaN(year)) {
      return { statusCode: 400, body: { message: 'year is required' } };
    }
    if (year < 2000 || year > 2100) {
      return { statusCode: 400, body: { message: 'year is out of range' } };
    }

    const ss = await this.solarSystemRepo.findOne({
      where: { id: solarSystemId },
    });
    if (!ss) {
      return { statusCode: 404, body: { message: 'Solar system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user, ss);
    } catch (exc) {
      const d = this.tehsilDenied(exc);
      if (d) return d;
      throw exc;
    }

    const monthsOut: Record<string, unknown>[] = [];
    for (let month = 1; month <= 12; month++) {
      const mrec = await this.solarMonthlyRepo.findOne({
        where: { solarSystemId: ss.id, year, month },
      });
      monthsOut.push({
        month,
        monthly_status: mrec ? 'logged' : 'missing',
        monthly_log: mrec
          ? { record_id: String(mrec.id), has_data: true }
          : null,
      });
    }

    return {
      statusCode: 200,
      body: {
        solar_system_id: String(ss.id),
        unique_identifier: ss.uniqueIdentifier,
        village: ss.village,
        tehsil: ss.tehsil,
        settlement: ss.settlement,
        year,
        months: monthsOut,
      },
    };
  }

  async listWaterOperatorAssignments(jwt: JwtContext): Promise<ServiceResult> {
    const denied = await this.assertTehsilManagerRequired(jwt);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const data = await this.userService.listTubewellOperatorAssignments(user);
    return { statusCode: 200, body: data };
  }

  async replaceWaterOperatorAssignments(
    jwt: JwtContext,
    operatorId: string,
    body: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = await this.assertTehsilManagerRequired(jwt);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const payload = body ?? {};
    const ids = payload.water_system_ids;
    if (ids !== undefined && ids !== null && !Array.isArray(ids)) {
      return {
        statusCode: 400,
        body: { message: 'water_system_ids must be an array' },
      };
    }

    try {
      const updated =
        await this.userService.replaceTubewellOperatorWaterAssignments(
          user,
          operatorId,
          Array.isArray(ids) ? ids.map((id) => String(id)) : [],
        );
      return {
        statusCode: 200,
        body: {
          message: 'Assignments updated',
          user: {
            id: String(updated.id),
            name: updated.name,
            email: updated.email,
            water_system_ids: updated.assignedWaterSystemIds,
          },
        },
      };
    } catch (exc) {
      const d = this.tehsilDenied(exc);
      if (d) return d;
      if (exc instanceof Error) {
        return { statusCode: 400, body: { message: exc.message } };
      }
      throw exc;
    }
  }

  async getTehsilManagerWaterSubmissionDetail(
    jwt: JwtContext,
    submissionId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const currentUser = await this.loadActor(jwt);
    if (!currentUser) {
      return { statusCode: 404, body: { error: 'User not found' } };
    }

    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });
    if (!submission) {
      return { statusCode: 404, body: { error: 'Submission not found' } };
    }
    if (submission.submissionType !== 'water_system') {
      return {
        statusCode: 400,
        body: { error: 'Only water submissions are supported' },
      };
    }
    if (
      !(await this.rbac.userCanViewSubmissionDetail(
        currentUser,
        submission,
        jwt.sub,
      ))
    ) {
      return { statusCode: 403, body: { error: 'Access denied' } };
    }

    const detail =
      await this.waterSubmissionDetailService.buildWaterSubmissionDetailResponse(
        submission,
      );
    return { statusCode: 200, body: detail };
  }

  async addWaterSystem(
    jwt: JwtContext,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const ct = canonicalTehsil(data.tehsil as string);
    if (!ct) {
      return {
        statusCode: 400,
        body: { message: 'Invalid or unknown tehsil' },
      };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessTehsil(user, ct, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'You cannot manage water systems in this tehsil' },
      };
    }

    const village = data.village as string;
    const settlement = (data.settlement as string) || '';

    if (!village) {
      return { statusCode: 400, body: { message: 'village is required' } };
    }
    try {
      await this.locationsService.assertVillageExists(ct, village);
      if (settlement.trim()) {
        await this.locationsService.assertSettlementExists(
          ct,
          village,
          settlement,
        );
      }
    } catch (e) {
      if (e instanceof BadRequestException) {
        const resp = e.getResponse();
        return {
          statusCode: 400,
          body:
            typeof resp === 'string'
              ? { message: resp }
              : (resp as Record<string, unknown>),
        };
      }
      throw e;
    }

    let uniqueId = data.unique_identifier as string | undefined;
    if (!uniqueId) {
      uniqueId = `WS-${ct.slice(0, 3).toUpperCase()}-${String(village).slice(0, 3).toUpperCase()}-${settlement ? settlement.slice(0, 3).toUpperCase() : 'XXX'}-${uuidv4().slice(0, 8)}`;
    }

    const newSystem = this.waterSystemRepo.create({
      tehsil: ct,
      village,
      settlement,
      uniqueIdentifier: uniqueId,
      latitude: this.toFloatOrNone(data.latitude),
      longitude: this.toFloatOrNone(data.longitude),
      pumpModel: this.operatorHelpers.coerceOptionalStr(data.pump_model),
      pumpSerialNumber: this.operatorHelpers.coerceOptionalStr(
        data.pump_serial_number,
      ),
      startOfOperation: this.operatorHelpers.parseDate(
        this.coerceString(data.start_of_operation),
      ),
      depthOfWaterIntake: this.toFloatOrNone(data.depth_of_water_intake),
      heightToOhr: this.toFloatOrNone(data.height_to_ohr),
      pumpFlowRate: this.toFloatOrNone(data.pump_flow_rate),
      bulkMeterInstalled:
        this.coerceOptionalBool(data.bulk_meter_installed) === true,
      ohrTankCapacity: this.toFloatOrNone(data.ohr_tank_capacity),
      ohrFillRequired: this.toFloatOrNone(data.ohr_fill_required),
      pumpHead: this.toFloatOrNone(data.pump_head),
      pumpHorsePower: this.toFloatOrNone(data.pump_horse_power),
      pumpCapacity: pumpCapacityKwFromHp(
        this.toFloatOrNone(data.pump_horse_power),
      ),
      timeToFill: this.toFloatOrNone(data.time_to_fill),
      createdBy: jwt.sub,
    });
    const since = this.parseBulkMeterSince(data);
    if (!since.ok) return { statusCode: 400, body: { message: since.message } };
    if (since.value && newSystem.bulkMeterInstalled) {
      newSystem.bulkMeterSinceDate = since.value.date;
      newSystem.bulkMeterSinceTime = since.value.time;
    }

    const meterPayload = this.currentMeterPayload(data, MeterType.TUBEWELL);
    const validation = this.validateWaterSystemMeterLogic({
      ...data,
      meter_model: meterPayload.meter_model,
      meter_serial_number: meterPayload.meter_serial_number,
      meter_accuracy_class: meterPayload.meter_accuracy_class,
      installation_date: this.isoDate(meterPayload.installation_date),
    });
    if (!validation.ok) {
      return { statusCode: 400, body: { message: validation.err } };
    }

    await this.waterSystemRepo.save(newSystem);
    const meterRow = await this.upsertMeter({
      meterType: MeterType.TUBEWELL,
      waterSystemId: String(newSystem.id),
      meterModel: newSystem.bulkMeterInstalled
        ? (meterPayload.meter_model as string | null)
        : null,
      meterSerialNumber: newSystem.bulkMeterInstalled
        ? (meterPayload.meter_serial_number as string | null)
        : null,
      meterAccuracyClass: newSystem.bulkMeterInstalled
        ? (meterPayload.meter_accuracy_class as string | null)
        : null,
      installationDate: newSystem.bulkMeterInstalled
        ? (meterPayload.installation_date as Date | null)
        : null,
      updateMode: this.meterUpdateMode(data),
    });
    if (meterRow) await this.systemMeterRepo.save(meterRow);

    return {
      statusCode: 201,
      body: {
        message: 'Water system added successfully',
        id: String(newSystem.id),
      },
    };
  }

  async addSolarSystem(
    jwt: JwtContext,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const ct = canonicalTehsil(data.tehsil as string);
    if (!ct) {
      return {
        statusCode: 400,
        body: { message: 'Invalid or unknown tehsil' },
      };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessTehsil(user, ct, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'You cannot manage solar systems in this tehsil' },
      };
    }

    const village = data.village as string;
    if (!village) {
      return { statusCode: 400, body: { message: 'village is required' } };
    }
    const billReferenceNumber = this.operatorHelpers.coerceOptionalStr(
      data.bill_reference_number,
    );
    if (!billReferenceNumber) {
      return {
        statusCode: 400,
        body: { message: 'bill_reference_number is required' },
      };
    }

    const settlementRaw = this.coerceString(data.settlement).trim();
    const settlementDb = settlementRaw || null;

    let siteType: string | null = null;
    const rawSiteType = this.coerceString(data.site_type).trim();
    if ('site_type' in data && rawSiteType) {
      siteType = normalizeSolarSiteType(rawSiteType);
      if (!siteType) {
        return {
          statusCode: 400,
          body: {
            message: `Invalid site_type. Allowed: ${SOLAR_SITE_TYPES.join(', ')} (or leave empty)`,
          },
        };
      }
    }

    try {
      await this.locationsService.assertVillageExists(ct, village);
      if (settlementRaw) {
        await this.locationsService.assertSettlementExists(
          ct,
          village,
          settlementRaw,
        );
      }
    } catch (e) {
      if (e instanceof BadRequestException) {
        const resp = e.getResponse();
        return {
          statusCode: 400,
          body:
            typeof resp === 'string'
              ? { message: resp }
              : (resp as Record<string, unknown>),
        };
      }
      throw e;
    }

    const solarConnectionDate = this.operatorHelpers.parseDate(
      this.coerceString(data.solar_connection_date || data.installation_date),
    );
    const electricityConnectionDate = this.operatorHelpers.parseDate(
      this.coerceString(data.electricity_connection_date),
    );
    const greenConnectionDate = this.operatorHelpers.parseDate(
      this.coerceString(
        data.green_connection_date || data.green_meter_connection_date,
      ),
    );
    const flag = parseHasGreenMeter(data.has_green_meter);
    if (!flag.ok) return { statusCode: 400, body: { message: flag.error } };
    // The form sends the green meter date as the meter's installation date
    // too; validate against what will actually be stored.
    const meterPayload = this.currentMeterPayload(data, MeterType.SOLAR, {
      installation_date: greenConnectionDate,
    });
    const green = resolveGreenMeterOnCreate({
      hasGreenMeter: flag.value,
      // Older form builds sent the green date only as the meter's
      // installation date; take it from there unless there is no green meter.
      greenDate:
        greenConnectionDate ??
        (flag.value !== false
          ? ((meterPayload.installation_date as Date | null) ?? null)
          : null),
      meterModel: meterPayload.meter_model as string | null,
      meterSerial: meterPayload.meter_serial_number as string | null,
    });
    if (!green.ok) return { statusCode: 400, body: { message: green.error } };
    const greenDate = green.value.greenDate;

    // PV / inverter details are taken only for a green meter site.
    let solarPanelCapacity: number | null = null;
    let inverterCapacity: number | null = null;
    if (green.value.hasGreenMeter) {
      try {
        solarPanelCapacity = this.operatorHelpers.coerceOptionalFloat(
          data.solar_panel_capacity,
        );
        inverterCapacity = this.operatorHelpers.coerceOptionalFloat(
          data.inverter_capacity,
        );
      } catch (exc) {
        return { statusCode: 400, body: { message: String(exc) } };
      }
    }

    let uniqueId = data.unique_identifier as string | undefined;
    if (!uniqueId) {
      uniqueId = `SS-${ct.slice(0, 3).toUpperCase()}-${village.slice(0, 3).toUpperCase()}-${settlementRaw ? settlementRaw.slice(0, 3).toUpperCase() : 'XXX'}-${uuidv4().slice(0, 8)}`;
    }

    const newSystem = this.solarSystemRepo.create({
      tehsil: ct,
      village,
      settlement: settlementDb,
      siteType,
      uniqueIdentifier: uniqueId,
      latitude: this.operatorHelpers.coerceOptionalFloat(data.latitude),
      longitude: this.operatorHelpers.coerceOptionalFloat(data.longitude),
      installationLocation: data.installation_location as string,
      discoInfo: data.disco_info as string,
      billReferenceNumber,
      solarPanelCapacity,
      inverterCapacity,
      inverterSerialNumber: green.value.hasGreenMeter
        ? this.operatorHelpers.coerceOptionalStr(data.inverter_serial_number)
        : null,
      solarConnectionDate,
      electricityConnectionDate,
      greenConnectionDate: greenDate,
      installationDate: solarConnectionDate,
      greenMeterConnectionDate: greenDate,
      hasGreenMeter: green.value.hasGreenMeter,
      remarks: data.remarks as string,
      createdBy: jwt.sub,
    });
    await this.solarSystemRepo.save(newSystem);

    const meterRow = await this.upsertMeter({
      meterType: MeterType.SOLAR,
      solarSystemId: String(newSystem.id),
      meterModel: meterPayload.meter_model as string | null,
      meterSerialNumber: meterPayload.meter_serial_number as string | null,
      // Without a green meter the recorded meter is the old grid meter, so
      // the green date must not leak onto it.
      installationDate: green.value.hasGreenMeter
        ? ((meterPayload.installation_date as Date | null) ?? greenDate)
        : null,
      updateMode: this.meterUpdateMode(data),
    });
    if (meterRow) await this.systemMeterRepo.save(meterRow);

    this.logger.log(
      `Solar site ${uniqueId} registered by ${jwt.sub} — ${
        green.value.hasGreenMeter
          ? `green meter${greenDate ? ` since ${this.isoDate(greenDate)}` : ' (no date)'}`
          : 'no green meter yet'
      }`,
    );

    return {
      statusCode: 201,
      body: {
        message: 'Solar system added successfully',
        id: String(newSystem.id),
      },
    };
  }

  async submitSolarData(
    jwt: JwtContext,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const ss = await this.solarSystemRepo.findOne({
      where: { id: data.solar_system_id as string },
    });
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, ss, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar system' },
      };
    }

    const v = this.validateSolarLog(ss!, data.year, data.month, data || {});
    if (!v.ok) return { statusCode: 400, body: { message: v.message } };
    const dup = await this.solarMonthlyRepo.findOne({
      where: {
        solarSystemId: ss!.id,
        year: v.period.year,
        month: v.period.month,
      },
    });
    if (dup) {
      return {
        statusCode: 409,
        body: {
          message: `A monthly log already exists for ${formatYearMonth(v.period)} — edit it instead`,
          id: String(dup.id),
        },
      };
    }

    const newRecord = this.solarMonthlyRepo.create({
      solarSystemId: ss!.id,
      year: v.period.year,
      month: v.period.month,
    });
    this.applySolarFields(newRecord, v.phase, v.fields);
    if (typeof data.remarks === 'string') newRecord.remarks = data.remarks;
    await this.solarMonthlyRepo.save(newRecord);
    return {
      statusCode: 201,
      body: {
        message: 'Solar data saved successfully',
        id: String(newRecord.id),
      },
    };
  }

  async updateWaterSystem(
    jwt: JwtContext,
    systemId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.waterSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this water system' },
      };
    }

    if ('tehsil' in data) {
      const ctNew = canonicalTehsil(data.tehsil as string);
      if (!ctNew || ctNew !== system.tehsil) {
        return {
          statusCode: 400,
          body: { message: 'Cannot change tehsil on an existing water system' },
        };
      }
    }
    if (
      'village' in data &&
      this.coerceString(data.village).trim() !==
        this.coerceString(system.village).trim()
    ) {
      return {
        statusCode: 400,
        body: { message: 'Cannot change village on an existing water system' },
      };
    }
    if ('settlement' in data) {
      const incoming = this.coerceString(data.settlement).trim();
      const current = this.coerceString(system.settlement).trim();
      if (incoming !== current) {
        try {
          if (incoming) {
            await this.locationsService.assertSettlementExists(
              system.tehsil,
              system.village,
              incoming,
            );
          }
          system.settlement = incoming || null;
        } catch (e) {
          if (e instanceof BadRequestException) {
            const resp = e.getResponse();
            return {
              statusCode: 400,
              body:
                typeof resp === 'string'
                  ? { message: resp }
                  : (resp as Record<string, unknown>),
            };
          }
          throw e;
        }
      }
    }

    if ('pump_model' in data) {
      system.pumpModel = this.operatorHelpers.coerceOptionalStr(
        data.pump_model,
      );
    }
    if ('pump_serial_number' in data) {
      system.pumpSerialNumber = this.operatorHelpers.coerceOptionalStr(
        data.pump_serial_number,
      );
    }
    if ('start_of_operation' in data) {
      system.startOfOperation = this.operatorHelpers.parseDate(
        this.coerceString(data.start_of_operation),
      );
    }
    try {
      if ('latitude' in data) {
        system.latitude = this.operatorHelpers.coerceOptionalFloat(
          data.latitude,
        );
      }
      if ('longitude' in data) {
        system.longitude = this.operatorHelpers.coerceOptionalFloat(
          data.longitude,
        );
      }
      if ('depth_of_water_intake' in data) {
        system.depthOfWaterIntake = this.operatorHelpers.coerceOptionalFloat(
          data.depth_of_water_intake,
        );
      }
      if ('height_to_ohr' in data) {
        system.heightToOhr = this.operatorHelpers.coerceOptionalFloat(
          data.height_to_ohr,
        );
      }
      if ('pump_flow_rate' in data) {
        system.pumpFlowRate = this.operatorHelpers.coerceOptionalFloat(
          data.pump_flow_rate,
        );
      }
    } catch (exc) {
      return { statusCode: 400, body: { message: String(exc) } };
    }

    if ('bulk_meter_installed' in data) {
      const bmi = this.coerceOptionalBool(data.bulk_meter_installed);
      if (bmi === null) {
        return {
          statusCode: 400,
          body: { message: 'bulk_meter_installed must be boolean' },
        };
      }
      system.bulkMeterInstalled = bmi;
    }
    const since = this.parseBulkMeterSince(data);
    if (!since.ok) return { statusCode: 400, body: { message: since.message } };
    let cutoverAudit: WaterBulkCutoverLog | null = null;
    let cutoverWarning: string | null = null;
    if (since.value) {
      const previousSince = wallClockKey(
        system.bulkMeterSinceDate,
        system.bulkMeterSinceTime,
      );
      const nextSince = wallClockKey(since.value.date, since.value.time);
      if (previousSince !== nextSince) {
        // Protect measured data: a start AFTER existing meter readings would
        // make reports ignore them. Hours-only logs after it are only flagged.
        const existing = await this.waterDailyRepo
          .createQueryBuilder('log')
          .select([
            'log.id',
            'log.logDate',
            'log.pumpStartTime',
            'log.pumpEndTime',
            'log.meterReadingEnd',
          ])
          .where('log.water_system_id = :id', { id: system.id })
          .andWhere('(log.status IS NULL OR log.status != :rej)', {
            rej: SUBMISSION_STATUS_REJECTED,
          })
          .getMany();
        const impact = cutoverImpact(
          existing,
          since.value.date,
          since.value.time,
        );
        if (system.bulkMeterInstalled && impact.ignoredMeterReadings.length) {
          const list = impact.ignoredMeterReadings.slice(0, 5).join(', ');
          return {
            statusCode: 409,
            body: {
              message: `This start is after ${impact.ignoredMeterReadings.length} existing meter reading(s) (${list}${impact.ignoredMeterReadings.length > 5 ? ', …' : ''}). They would stop counting. Choose a start on or before ${impact.ignoredMeterReadings[0]}.`,
              error: 'bulk_meter_start_after_readings',
              earliest_reading: impact.ignoredMeterReadings[0],
              ignored_readings: impact.ignoredMeterReadings,
            },
          };
        }
        if (impact.newlyUnmetered > 0) {
          cutoverWarning = `${impact.newlyUnmetered} log(s) on or after the new start have no meter reading — they count no water until a reading is added.`;
        }
        const actor = await this.loadActor(jwt);
        cutoverAudit = this.cutoverLogRepo.create({
          id: uuidv4(),
          waterSystemId: String(system.id),
          previousSince,
          newSince: nextSince,
          newlyUnmeteredLogs: impact.newlyUnmetered,
          performedBy: actor?.id ?? jwt.sub ?? null,
          performedByName: actor?.name ?? null,
        });
      }
      system.bulkMeterSinceDate = since.value.date;
      system.bulkMeterSinceTime = since.value.time;
    }

    const activeMeter = await this.getActiveMeter(system);
    const meterPayload = this.currentMeterPayload(data, MeterType.TUBEWELL, {
      meter_model: activeMeter?.meterModel,
      meter_serial_number: activeMeter?.meterSerialNumber,
      meter_accuracy_class: activeMeter?.meterAccuracyClass,
      installation_date: activeMeter?.installationDate,
    });

    try {
      if ('ohr_tank_capacity' in data) {
        system.ohrTankCapacity = this.operatorHelpers.coerceOptionalFloat(
          data.ohr_tank_capacity,
        );
      }
      if ('ohr_fill_required' in data) {
        system.ohrFillRequired = this.operatorHelpers.coerceOptionalFloat(
          data.ohr_fill_required,
        );
      }
      if ('pump_head' in data) {
        system.pumpHead = this.operatorHelpers.coerceOptionalFloat(
          data.pump_head,
        );
      }
      if ('pump_horse_power' in data) {
        system.pumpHorsePower = this.operatorHelpers.coerceOptionalFloat(
          data.pump_horse_power,
        );
        system.pumpCapacity = pumpCapacityKwFromHp(system.pumpHorsePower);
      }
      if ('time_to_fill' in data) {
        system.timeToFill = this.operatorHelpers.coerceOptionalFloat(
          data.time_to_fill,
        );
      }
    } catch (exc) {
      return { statusCode: 400, body: { message: String(exc) } };
    }

    const validation = this.validateWaterSystemMeterLogic({
      bulk_meter_installed: system.bulkMeterInstalled,
      meter_model: meterPayload.meter_model,
      meter_serial_number: meterPayload.meter_serial_number,
      meter_accuracy_class: meterPayload.meter_accuracy_class,
      installation_date: this.isoDate(meterPayload.installation_date),
      ohr_tank_capacity: system.ohrTankCapacity,
      ohr_fill_required: system.ohrFillRequired,
      pump_head: system.pumpHead,
      pump_horse_power: system.pumpHorsePower,
      time_to_fill: system.timeToFill,
    });
    if (!validation.ok) {
      return { statusCode: 400, body: { message: validation.err } };
    }

    const meterRow = await this.upsertMeter({
      meterType: MeterType.TUBEWELL,
      waterSystemId: String(system.id),
      meterModel: system.bulkMeterInstalled
        ? (meterPayload.meter_model as string | null)
        : null,
      meterSerialNumber: system.bulkMeterInstalled
        ? (meterPayload.meter_serial_number as string | null)
        : null,
      meterAccuracyClass: system.bulkMeterInstalled
        ? (meterPayload.meter_accuracy_class as string | null)
        : null,
      installationDate: system.bulkMeterInstalled
        ? (meterPayload.installation_date as Date | null)
        : null,
      updateMode: this.meterUpdateMode(data),
    });
    if (meterRow) await this.systemMeterRepo.save(meterRow);

    try {
      await this.waterSystemRepo.save(system);
      if (cutoverAudit) await this.cutoverLogRepo.save(cutoverAudit);
      return {
        statusCode: 200,
        body: {
          message: cutoverWarning
            ? `Water system updated. ${cutoverWarning}`
            : 'Water system updated successfully',
          id: String(system.id),
          updated_at: system.updatedAt?.toISOString() ?? null,
          ...(cutoverWarning ? { warning: cutoverWarning } : {}),
        },
      };
    } catch (e) {
      return {
        statusCode: 500,
        body: { message: 'Error updating system', error: String(e) },
      };
    }
  }

  async getWaterSystem(
    jwt: JwtContext,
    systemId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.waterSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user!, system);
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this water system' },
      };
    }

    const activeMeter = await this.getActiveMeter(system);
    const meters = await this.meterHistoryPayload(system, MeterType.TUBEWELL);
    return {
      statusCode: 200,
      body: {
        id: String(system.id),
        tehsil: system.tehsil,
        village: system.village,
        settlement: system.settlement || '',
        unique_identifier: system.uniqueIdentifier,
        latitude: system.latitude,
        longitude: system.longitude,
        pump_model: system.pumpModel,
        pump_serial_number: system.pumpSerialNumber,
        start_of_operation: system.startOfOperation
          ? this.isoDate(system.startOfOperation)
          : null,
        depth_of_water_intake: system.depthOfWaterIntake,
        height_to_ohr: system.heightToOhr,
        pump_flow_rate: system.pumpFlowRate,
        bulk_meter_installed: system.bulkMeterInstalled,
        bulk_meter_since_date: system.bulkMeterSinceDate
          ? this.isoDate(system.bulkMeterSinceDate)
          : null,
        bulk_meter_since_time: system.bulkMeterSinceTime
          ? String(system.bulkMeterSinceTime).slice(0, 5)
          : null,
        ohr_tank_capacity: system.ohrTankCapacity,
        ohr_fill_required: system.ohrFillRequired,
        pump_capacity: pumpCapacityKwFromHp(system.pumpHorsePower),
        pump_head: system.pumpHead,
        pump_horse_power: system.pumpHorsePower,
        time_to_fill: system.timeToFill,
        meter_model: activeMeter?.meterModel ?? null,
        meter_serial_number: activeMeter?.meterSerialNumber ?? null,
        meter_accuracy_class: activeMeter?.meterAccuracyClass ?? null,
        installation_date: activeMeter?.installationDate
          ? this.isoDate(activeMeter.installationDate)
          : null,
        current_meter: this.operatorHelpers.meterToDict(activeMeter),
        meters,
        created_by: system.createdBy,
        created_at: system.createdAt?.toISOString() ?? null,
        updated_at: system.updatedAt?.toISOString() ?? null,
      },
    };
  }

  async getWaterSystemCalibrationCertificate(
    jwt: JwtContext,
    systemId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.waterSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user!, system);
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this water system' },
      };
    }

    const certs = await this.calibrationCertRepo.find({
      where: { waterSystemId: system.id },
      order: { uploadedAt: 'DESC' },
    });
    return {
      statusCode: 200,
      body: certs.map((c) => ({
        id: String(c.id),
        water_system_id: String(c.waterSystemId),
        file_url: c.fileUrl,
        uploaded_at: c.uploadedAt?.toISOString() ?? null,
        expiry_date: c.expiryDate ? this.isoDate(c.expiryDate) : null,
        is_active: Boolean(c.isActive),
        created_at: c.createdAt?.toISOString() ?? null,
        updated_at: c.updatedAt?.toISOString() ?? null,
      })) as unknown as Record<string, unknown>,
    };
  }

  async putWaterSystemCalibrationCertificate(
    jwt: JwtContext,
    systemId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.waterSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this water system' },
      };
    }

    const payload = data ?? {};
    const fileUrl = this.coerceString(payload.file_url).trim();
    if (!fileUrl) {
      return { statusCode: 400, body: { message: 'file_url is required' } };
    }
    const expiryRaw = this.coerceString(payload.expiry_date).trim();
    if (!expiryRaw) {
      return {
        statusCode: 400,
        body: { message: 'expiry_date is required (YYYY-MM-DD)' },
      };
    }
    const expiryDate = this.operatorHelpers.parseDate(expiryRaw);
    if (!expiryDate) {
      return {
        statusCode: 400,
        body: { message: 'Invalid expiry_date; use YYYY-MM-DD' },
      };
    }

    await this.calibrationCertRepo.update(
      { waterSystemId: system.id, isActive: true },
      { isActive: false },
    );

    const cert = this.calibrationCertRepo.create({
      waterSystemId: system.id,
      fileUrl,
      uploadedAt: new Date(),
      expiryDate,
      isActive: true,
    });
    await this.calibrationCertRepo.save(cert);

    return {
      statusCode: 200,
      body: {
        message: 'Calibration certificate saved',
        id: String(cert.id),
        water_system_id: String(cert.waterSystemId),
        uploaded_at: cert.uploadedAt?.toISOString() ?? null,
        expiry_date: cert.expiryDate ? this.isoDate(cert.expiryDate) : null,
      },
    };
  }

  async listActiveWaterSystemCalibrationCertificates(
    jwt: JwtContext,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const jwtScopeTehsils = this.scopeTehsilsFromJwt(jwt);
    const out: Record<string, unknown>[] = [];

    const certWhere: Record<string, unknown> = { isActive: true };
    const certs = await this.calibrationCertRepo.find({
      where: certWhere as never,
    });

    for (const cert of certs) {
      const ws = await this.waterSystemRepo.findOne({
        where: { id: cert.waterSystemId },
      });
      if (!ws) continue;
      if (jwtScopeTehsils.length && !jwtScopeTehsils.includes(ws.tehsil))
        continue;
      try {
        await this.tehsilAccess.assertUserMayAccessWaterSystem(user, ws);
      } catch {
        continue;
      }
      out.push({
        water_system: {
          id: String(ws.id),
          unique_identifier: ws.uniqueIdentifier,
          tehsil: ws.tehsil,
          village: ws.village,
          settlement: ws.settlement || '',
        },
        certificate: {
          id: String(cert.id),
          water_system_id: String(cert.waterSystemId),
          file_url: cert.fileUrl,
          uploaded_at: cert.uploadedAt?.toISOString() ?? null,
          expiry_date: cert.expiryDate ? this.isoDate(cert.expiryDate) : null,
        },
      });
    }

    out.sort((a, b) => {
      const wa = (
        a.water_system as Record<string, string>
      ).tehsil.localeCompare((b.water_system as Record<string, string>).tehsil);
      if (wa !== 0) return wa;
      const wv = (
        a.water_system as Record<string, string>
      ).village.localeCompare(
        (b.water_system as Record<string, string>).village,
      );
      if (wv !== 0) return wv;
      return (
        a.water_system as Record<string, string>
      ).unique_identifier.localeCompare(
        (b.water_system as Record<string, string>).unique_identifier,
      );
    });

    return { statusCode: 200, body: out as unknown as Record<string, unknown> };
  }

  /** Remove verification graph for energy-log `record_id`s (no DB FK). */
  private async purgeSubmissionsForRecordIds(
    recordIds: string[],
  ): Promise<void> {
    if (!recordIds.length) return;
    const submissions = await this.submissionRepo.find({
      where: { recordId: In(recordIds) },
    });
    if (!submissions.length) return;
    const submissionIds = submissions.map((s) => s.id);
    await this.verificationLogRepo.delete({
      submissionId: In(submissionIds),
    });
    await this.notificationRepo.delete({ submissionId: In(submissionIds) });
    await this.submissionRepo.delete({ id: In(submissionIds) });
  }

  private async notifyManagerOperationsForTehsil(
    tehsil: string,
    title: string,
    message: string,
  ): Promise<void> {
    const c = canonicalTehsil(tehsil);
    if (!c) return;

    const links = await this.managerOpRepo.find({ where: { tehsil: c } });
    const seen = new Set<string>();
    for (const row of links) {
      const uid = String(row.userId);
      if (seen.has(uid)) continue;
      seen.add(uid);
      const u = await this.userRepo.findOne({
        where: { id: uid },
        relations: { assignedRole: true },
      });
      if (!u || this.rbac.userRoleCode(u) !== SUPER_ADMIN) continue;
      await this.workflowService.createNotification(u.id, title, message);
    }
  }

  private serializeDeleteRequest(
    row: SiteDeleteRequest,
  ): Record<string, unknown> {
    return {
      id: row.id,
      resource_type: row.resourceType,
      resource_id: row.resourceId,
      tehsil: row.tehsil,
      village: row.village,
      settlement: row.settlement,
      unique_identifier: row.uniqueIdentifier,
      status: row.status,
      requested_by: row.requestedBy,
      requested_at: toIsoDateTimeString(row.requestedAt),
      request_reason: row.requestReason,
      reviewed_by: row.reviewedBy,
      reviewed_at: row.reviewedAt ? toIsoDateTimeString(row.reviewedAt) : null,
      review_remarks: row.reviewRemarks,
      created_at: toIsoDateTimeString(row.createdAt),
      updated_at: toIsoDateTimeString(row.updatedAt),
    };
  }

  private async executeWaterSystemHardDelete(systemId: string): Promise<void> {
    const dailyLogs = await this.waterDailyRepo.find({
      where: { waterSystemId: systemId },
    });
    for (const log of dailyLogs) {
      await this.storageService.tryDeletePublicObject(log.bulkMeterImageUrl);
    }
    await this.purgeSubmissionsForRecordIds(
      dailyLogs.map((log) => String(log.id)),
    );

    const certs = await this.calibrationCertRepo.find({
      where: { waterSystemId: systemId },
    });
    for (const cert of certs) {
      await this.storageService.tryDeletePublicObject(cert.fileUrl);
    }

    if (dailyLogs.length) {
      await this.waterDailyRepo.delete({ waterSystemId: systemId });
    }
    await this.waterSystemRepo.delete({ id: systemId });
  }

  private async executeSolarSystemHardDelete(systemId: string): Promise<void> {
    const monthlyLogs = await this.solarMonthlyRepo.find({
      where: { solarSystemId: systemId },
    });
    for (const log of monthlyLogs) {
      await this.storageService.tryDeletePublicObject(
        log.electricityBillImageUrl,
      );
    }
    await this.purgeSubmissionsForRecordIds(
      monthlyLogs.map((log) => String(log.id)),
    );
    if (monthlyLogs.length) {
      await this.solarMonthlyRepo.delete({ solarSystemId: systemId });
    }
    await this.solarSystemRepo.delete({ id: systemId });
  }

  private async createSiteDeleteRequest(params: {
    jwt: JwtContext;
    resourceType:
      typeof SITE_DELETE_RESOURCE_WATER | typeof SITE_DELETE_RESOURCE_SOLAR;
    resourceId: string;
    tehsil: string;
    village: string | null;
    settlement: string | null;
    uniqueIdentifier: string;
    reason?: string | null;
  }): Promise<ServiceResult> {
    const denied = this.assertMinRole(params.jwt, ADMIN);
    if (denied) return denied;

    const reason = (params.reason ?? '').trim();
    if (reason.length < 10) {
      return {
        statusCode: 400,
        body: {
          message:
            'A reason is required (at least 10 characters) so Manager Operations can understand this delete request.',
        },
      };
    }

    const user = await this.loadActor(params.jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };
    if (this.rbac.userRoleCode(user) !== ADMIN) {
      return {
        statusCode: 403,
        body: {
          message:
            'Only Tehsil Managers can request site deletion. Manager Operations approve requests.',
        },
      };
    }

    const existing = await this.siteDeleteRequestRepo.findOne({
      where: {
        resourceType: params.resourceType,
        resourceId: params.resourceId,
        status: SITE_DELETE_STATUS_PENDING,
      },
    });
    if (existing) {
      return {
        statusCode: 409,
        body: {
          message:
            'A delete request for this site is already pending Manager Operations approval.',
          request: this.serializeDeleteRequest(existing),
        },
      };
    }

    const tehsil = canonicalTehsil(params.tehsil) || params.tehsil;
    const row = this.siteDeleteRequestRepo.create({
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      tehsil,
      village: params.village,
      settlement: params.settlement,
      uniqueIdentifier: params.uniqueIdentifier,
      status: SITE_DELETE_STATUS_PENDING,
      requestedBy: String(user.id),
      requestedAt: new Date(),
      requestReason: reason,
    });
    const saved = await this.siteDeleteRequestRepo.save(row);

    const kind =
      params.resourceType === SITE_DELETE_RESOURCE_WATER
        ? 'water system'
        : 'solar site';
    const reasonPreview =
      reason.length > 180 ? `${reason.slice(0, 177)}…` : reason;
    await this.notifyManagerOperationsForTehsil(
      tehsil,
      'Site delete request',
      `Tehsil Manager requested deletion of ${kind} ${params.uniqueIdentifier} (${tehsil}${params.village ? ` · ${params.village}` : ''}).\nReason: ${reasonPreview}\nApprove or reject in HQ → Delete requests.`,
    );

    return {
      statusCode: 200,
      body: {
        message:
          'Delete request submitted. Manager Operations must approve before the site is removed.',
        request: this.serializeDeleteRequest(saved),
      },
    };
  }

  /** Tehsil Manager: request deletion (does not delete until MO approves). */
  async deleteWaterSystem(
    jwt: JwtContext,
    systemId: string,
    body?: { reason?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.waterSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Water system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessWaterSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this water system' },
      };
    }

    return this.createSiteDeleteRequest({
      jwt,
      resourceType: SITE_DELETE_RESOURCE_WATER,
      resourceId: String(system.id),
      tehsil: system.tehsil,
      village: system.village ?? null,
      settlement: system.settlement ?? null,
      uniqueIdentifier: system.uniqueIdentifier || String(system.id),
      reason: body?.reason,
    });
  }

  async getSolarSystems(
    jwt: JwtContext,
    query: { tehsil?: string; tehsils?: string; village?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const ts = [...(await this.rbac.userAssignedTehsils(user))];
    const filterTehsil = query.tehsil;
    const filterVillage = query.village;
    const tehsilsCsv = query.tehsils;

    let systems: SolarSystem[];
    if (ts.length) {
      const queryTehsils = intersectTehsilScope(ts, filterTehsil, tehsilsCsv);
      if (!queryTehsils.length) {
        return {
          statusCode: 200,
          body: [] as unknown as Record<string, unknown>,
        };
      }
      systems = await this.solarSystemRepo.find({
        where: { tehsil: In(queryTehsils) },
      });
    } else {
      return {
        statusCode: 200,
        body: [] as unknown as Record<string, unknown>,
      };
    }

    const tehsilScope = resolveTehsilScope(filterTehsil, tehsilsCsv);
    if (tehsilScope?.length) {
      const allowed = new Set(tehsilScope);
      systems = systems.filter(
        (s) => s.tehsil != null && allowed.has(s.tehsil),
      );
    } else if (filterTehsil && filterTehsil !== 'All Tehsils') {
      systems = systems.filter((s) => s.tehsil === filterTehsil);
    }
    if (filterVillage && filterVillage !== 'All Villages') {
      systems = systems.filter((s) => s.village === filterVillage);
    }

    const systemIds = systems.map((s) => s.id);
    const monthlyCounts: Record<string, number> = {};
    if (systemIds.length) {
      const counts = await this.solarMonthlyRepo
        .createQueryBuilder('m')
        .select('m.solar_system_id', 'systemId')
        .addSelect('COUNT(m.id)', 'total')
        .where('m.solar_system_id IN (:...ids)', { ids: systemIds })
        .groupBy('m.solar_system_id')
        .getRawMany<{ systemId: string; total: string }>();
      for (const row of counts) {
        monthlyCounts[String(row.systemId)] = parseInt(row.total, 10) || 0;
      }
    }

    const pendingDeletes = systemIds.length
      ? await this.siteDeleteRequestRepo.find({
          where: {
            resourceType: SITE_DELETE_RESOURCE_SOLAR,
            resourceId: In(systemIds),
            status: SITE_DELETE_STATUS_PENDING,
          },
        })
      : [];
    const pendingById = new Set(pendingDeletes.map((r) => r.resourceId));

    const result: Record<string, unknown>[] = [];
    for (const s of systems) {
      const activeMeter = await this.getActiveMeter(s);
      const meters = await this.meterHistoryPayload(s, MeterType.SOLAR);
      result.push({
        id: String(s.id),
        tehsil: s.tehsil,
        village: s.village,
        settlement: s.settlement,
        site_type: s.siteType ?? null,
        unique_identifier: s.uniqueIdentifier,
        latitude: s.latitude,
        longitude: s.longitude,
        installation_location: s.installationLocation,
        disco_info: s.discoInfo,
        bill_reference_number: s.billReferenceNumber,
        solar_panel_capacity: s.solarPanelCapacity,
        inverter_capacity: s.inverterCapacity,
        inverter_serial_number: s.inverterSerialNumber,
        solar_connection_date: s.solarConnectionDate
          ? this.isoDate(s.solarConnectionDate)
          : null,
        electricity_connection_date: s.electricityConnectionDate
          ? this.isoDate(s.electricityConnectionDate)
          : null,
        green_connection_date: s.greenConnectionDate
          ? this.isoDate(s.greenConnectionDate)
          : null,
        installation_date: s.installationDate
          ? this.isoDate(s.installationDate)
          : null,
        meter_model: activeMeter?.meterModel ?? null,
        meter_serial_number: activeMeter?.meterSerialNumber ?? null,
        green_meter_connection_date: s.greenMeterConnectionDate
          ? this.isoDate(s.greenMeterConnectionDate)
          : null,
        has_green_meter: s.hasGreenMeter !== false,
        current_meter: this.operatorHelpers.meterToDict(activeMeter),
        meters,
        remarks: s.remarks,
        created_by: s.createdBy,
        created_at: toIsoDateTimeString(s.createdAt),
        updated_at: toIsoDateTimeString(s.updatedAt),
        monthly_log_count: monthlyCounts[String(s.id)] || 0,
        delete_request_pending: pendingById.has(String(s.id)),
      });
    }

    return {
      statusCode: 200,
      body: result as unknown as Record<string, unknown>,
    };
  }

  /** Tehsil Manager: request deletion (does not delete until MO approves). */
  async deleteSolarSystem(
    jwt: JwtContext,
    systemId: string,
    body?: { reason?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.solarSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Solar system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar system' },
      };
    }

    return this.createSiteDeleteRequest({
      jwt,
      resourceType: SITE_DELETE_RESOURCE_SOLAR,
      resourceId: String(system.id),
      tehsil: system.tehsil,
      village: system.village ?? null,
      settlement: system.settlement ?? null,
      uniqueIdentifier: system.uniqueIdentifier || String(system.id),
      reason: body?.reason,
    });
  }

  async listSiteDeleteRequests(
    jwt: JwtContext,
    query: { status?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const role = this.rbac.userRoleCode(user);
    if (role !== ADMIN && role !== SUPER_ADMIN) {
      return { statusCode: 403, body: { message: 'Access denied' } };
    }

    const status = (query.status || SITE_DELETE_STATUS_PENDING).trim();

    // Prefer assigned tehsils from DB relations; fall back to JWT scope.
    const fromDb = [...(await this.rbac.userAssignedTehsils(user))];
    const fromJwt = this.scopeTehsilsFromJwt(jwt);
    const rawTehsils = fromDb.length ? fromDb : fromJwt;
    const tehsils = [
      ...new Set(
        rawTehsils
          .map((t) => canonicalTehsil(t) || String(t).trim())
          .filter(Boolean),
      ),
    ];
    if (!tehsils.length) {
      return {
        statusCode: 200,
        body: { requests: [] } as unknown as Record<string, unknown>,
      };
    }

    try {
      const rows = await this.siteDeleteRequestRepo.find({
        where: {
          status,
          tehsil: In(tehsils),
        },
        order: { requestedAt: 'DESC' },
      });

      return {
        statusCode: 200,
        body: {
          requests: rows.map((r) => this.serializeDeleteRequest(r)),
        } as unknown as Record<string, unknown>,
      };
    } catch (err) {
      return {
        statusCode: 500,
        body: {
          message: `Failed to load delete requests: ${
            err instanceof Error ? err.message : String(err)
          }`,
        },
      };
    }
  }

  async approveSiteDeleteRequest(
    jwt: JwtContext,
    requestId: string,
    body?: { remarks?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, SUPER_ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };
    if (this.rbac.userRoleCode(user) !== SUPER_ADMIN) {
      return {
        statusCode: 403,
        body: {
          message: 'Only Manager Operations can approve delete requests',
        },
      };
    }

    const row = await this.siteDeleteRequestRepo.findOne({
      where: { id: requestId },
    });
    if (!row) {
      return { statusCode: 404, body: { message: 'Delete request not found' } };
    }
    if (row.status !== SITE_DELETE_STATUS_PENDING) {
      return {
        statusCode: 409,
        body: { message: `Request is already ${row.status}` },
      };
    }

    const moTehsils = this.rbac.managerOperationTehsilSet(user);
    const tehsil = canonicalTehsil(row.tehsil) || row.tehsil;
    if (!moTehsils.has(tehsil)) {
      return {
        statusCode: 403,
        body: {
          message: 'You do not have Manager Operations access for this tehsil',
        },
      };
    }

    try {
      if (row.resourceType === SITE_DELETE_RESOURCE_WATER) {
        const stillThere = await this.waterSystemRepo.findOne({
          where: { id: row.resourceId },
        });
        if (stillThere) {
          await this.executeWaterSystemHardDelete(row.resourceId);
        }
      } else if (row.resourceType === SITE_DELETE_RESOURCE_SOLAR) {
        const stillThere = await this.solarSystemRepo.findOne({
          where: { id: row.resourceId },
        });
        if (stillThere) {
          await this.executeSolarSystemHardDelete(row.resourceId);
        }
      } else {
        return {
          statusCode: 400,
          body: { message: 'Unknown resource type on delete request' },
        };
      }
    } catch (err) {
      return {
        statusCode: 500,
        body: {
          message: `Failed to delete site: ${err instanceof Error ? err.message : String(err)}`,
        },
      };
    }

    row.status = SITE_DELETE_STATUS_APPROVED;
    row.reviewedBy = String(user.id);
    row.reviewedAt = new Date();
    row.reviewRemarks = body?.remarks?.trim() || null;
    const saved = await this.siteDeleteRequestRepo.save(row);

    await this.workflowService.notifyOperator(
      row.requestedBy,
      'Delete request approved',
      `Your delete request for ${row.uniqueIdentifier} (${row.tehsil}) was approved. The site and related submissions have been removed.`,
    );

    return {
      statusCode: 200,
      body: {
        message: 'Delete request approved and site removed.',
        request: this.serializeDeleteRequest(saved),
      },
    };
  }

  async rejectSiteDeleteRequest(
    jwt: JwtContext,
    requestId: string,
    body?: { remarks?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, SUPER_ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };
    if (this.rbac.userRoleCode(user) !== SUPER_ADMIN) {
      return {
        statusCode: 403,
        body: { message: 'Only Manager Operations can reject delete requests' },
      };
    }

    const row = await this.siteDeleteRequestRepo.findOne({
      where: { id: requestId },
    });
    if (!row) {
      return { statusCode: 404, body: { message: 'Delete request not found' } };
    }
    if (row.status !== SITE_DELETE_STATUS_PENDING) {
      return {
        statusCode: 409,
        body: { message: `Request is already ${row.status}` },
      };
    }

    const moTehsils = this.rbac.managerOperationTehsilSet(user);
    const tehsil = canonicalTehsil(row.tehsil) || row.tehsil;
    if (!moTehsils.has(tehsil)) {
      return {
        statusCode: 403,
        body: {
          message: 'You do not have Manager Operations access for this tehsil',
        },
      };
    }

    row.status = SITE_DELETE_STATUS_REJECTED;
    row.reviewedBy = String(user.id);
    row.reviewedAt = new Date();
    row.reviewRemarks = body?.remarks?.trim() || null;
    const saved = await this.siteDeleteRequestRepo.save(row);

    await this.workflowService.notifyOperator(
      row.requestedBy,
      'Delete request rejected',
      `Your delete request for ${row.uniqueIdentifier} (${row.tehsil}) was rejected${
        row.reviewRemarks ? `: ${row.reviewRemarks}` : '.'
      }`,
    );

    return {
      statusCode: 200,
      body: {
        message: 'Delete request rejected. Site was not deleted.',
        request: this.serializeDeleteRequest(saved),
      },
    };
  }

  async cancelSiteDeleteRequest(
    jwt: JwtContext,
    requestId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };
    if (this.rbac.userRoleCode(user) !== ADMIN) {
      return {
        statusCode: 403,
        body: { message: 'Only the requesting Tehsil Manager can cancel' },
      };
    }

    const row = await this.siteDeleteRequestRepo.findOne({
      where: { id: requestId },
    });
    if (!row) {
      return { statusCode: 404, body: { message: 'Delete request not found' } };
    }
    if (row.status !== SITE_DELETE_STATUS_PENDING) {
      return {
        statusCode: 409,
        body: { message: `Request is already ${row.status}` },
      };
    }
    if (row.requestedBy !== String(user.id)) {
      return {
        statusCode: 403,
        body: { message: 'You can only cancel your own delete requests' },
      };
    }

    row.status = SITE_DELETE_STATUS_CANCELLED;
    row.reviewedBy = String(user.id);
    row.reviewedAt = new Date();
    const saved = await this.siteDeleteRequestRepo.save(row);
    return {
      statusCode: 200,
      body: {
        message: 'Delete request cancelled.',
        request: this.serializeDeleteRequest(saved),
      },
    };
  }

  async getSolarSystem(
    jwt: JwtContext,
    systemId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.solarSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Solar system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system);
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar system' },
      };
    }

    const activeMeter = await this.getActiveMeter(system);
    const meters = await this.meterHistoryPayload(system, MeterType.SOLAR);
    const monthlyLogCount = await this.solarMonthlyRepo.count({
      where: { solarSystemId: system.id },
    });

    return {
      statusCode: 200,
      body: {
        id: String(system.id),
        tehsil: system.tehsil,
        village: system.village,
        settlement: system.settlement || '',
        site_type: system.siteType ?? null,
        unique_identifier: system.uniqueIdentifier,
        latitude: system.latitude,
        longitude: system.longitude,
        installation_location: system.installationLocation,
        disco_info: system.discoInfo,
        bill_reference_number: system.billReferenceNumber,
        solar_panel_capacity: system.solarPanelCapacity,
        inverter_capacity: system.inverterCapacity,
        inverter_serial_number: system.inverterSerialNumber,
        solar_connection_date: system.solarConnectionDate
          ? this.isoDate(system.solarConnectionDate)
          : null,
        electricity_connection_date: system.electricityConnectionDate
          ? this.isoDate(system.electricityConnectionDate)
          : null,
        green_connection_date: system.greenConnectionDate
          ? this.isoDate(system.greenConnectionDate)
          : null,
        installation_date: system.installationDate
          ? this.isoDate(system.installationDate)
          : null,
        meter_model: activeMeter?.meterModel ?? null,
        meter_serial_number: activeMeter?.meterSerialNumber ?? null,
        green_meter_connection_date: system.greenMeterConnectionDate
          ? this.isoDate(system.greenMeterConnectionDate)
          : null,
        has_green_meter: system.hasGreenMeter !== false,
        current_meter: this.operatorHelpers.meterToDict(activeMeter),
        meters,
        remarks: system.remarks,
        created_at: system.createdAt?.toISOString() ?? null,
        updated_at: system.updatedAt?.toISOString() ?? null,
        monthly_log_count: monthlyLogCount,
      },
    };
  }

  async updateSolarSystem(
    jwt: JwtContext,
    systemId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const system = await this.solarSystemRepo.findOne({
      where: { id: systemId },
    });
    if (!system) {
      return { statusCode: 404, body: { message: 'Solar system not found' } };
    }
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar system' },
      };
    }

    if ('tehsil' in data) {
      const ctNew = canonicalTehsil(data.tehsil as string);
      if (!ctNew || ctNew !== system.tehsil) {
        return {
          statusCode: 400,
          body: { message: 'Cannot change tehsil on an existing solar site' },
        };
      }
    }
    if (
      'village' in data &&
      this.coerceString(data.village).trim() !==
        this.coerceString(system.village).trim()
    ) {
      return {
        statusCode: 400,
        body: { message: 'Cannot change village on an existing solar site' },
      };
    }
    if ('settlement' in data) {
      const incoming = this.coerceString(data.settlement).trim();
      const current = this.coerceString(system.settlement).trim();
      if (incoming !== current) {
        try {
          if (incoming) {
            await this.locationsService.assertSettlementExists(
              system.tehsil,
              system.village,
              incoming,
            );
          }
          system.settlement = incoming || null;
        } catch (e) {
          if (e instanceof BadRequestException) {
            const resp = e.getResponse();
            return {
              statusCode: 400,
              body:
                typeof resp === 'string'
                  ? { message: resp }
                  : (resp as Record<string, unknown>),
            };
          }
          throw e;
        }
      }
    }

    if ('site_type' in data) {
      const raw = this.coerceString(data.site_type).trim();
      if (!raw) {
        system.siteType = null;
      } else {
        const normalized = normalizeSolarSiteType(raw);
        if (!normalized) {
          return {
            statusCode: 400,
            body: {
              message: `Invalid site_type. Allowed: ${SOLAR_SITE_TYPES.join(', ')} (or leave empty)`,
            },
          };
        }
        system.siteType = normalized;
      }
    }

    if ('installation_location' in data) {
      system.installationLocation = this.operatorHelpers.coerceOptionalStr(
        data.installation_location,
      );
    }
    if ('disco_info' in data) {
      system.discoInfo = this.operatorHelpers.coerceOptionalStr(
        data.disco_info,
      );
    }
    if ('bill_reference_number' in data) {
      system.billReferenceNumber = this.operatorHelpers.coerceOptionalStr(
        data.bill_reference_number,
      );
    }
    if (!this.operatorHelpers.coerceOptionalStr(system.billReferenceNumber)) {
      return {
        statusCode: 400,
        body: { message: 'bill_reference_number is required' },
      };
    }

    try {
      if ('latitude' in data) {
        system.latitude = this.operatorHelpers.coerceOptionalFloat(
          data.latitude,
        );
      }
      if ('longitude' in data) {
        system.longitude = this.operatorHelpers.coerceOptionalFloat(
          data.longitude,
        );
      }
      if ('solar_panel_capacity' in data) {
        system.solarPanelCapacity = this.operatorHelpers.coerceOptionalFloat(
          data.solar_panel_capacity,
        );
      }
      if ('inverter_capacity' in data) {
        system.inverterCapacity = this.operatorHelpers.coerceOptionalFloat(
          data.inverter_capacity,
        );
      }
    } catch (exc) {
      return { statusCode: 400, body: { message: String(exc) } };
    }

    if ('inverter_serial_number' in data) {
      system.inverterSerialNumber = this.operatorHelpers.coerceOptionalStr(
        data.inverter_serial_number,
      );
    }

    let solarConnectionDate: Date | null = null;
    if ('solar_connection_date' in data) {
      solarConnectionDate = this.operatorHelpers.parseDate(
        this.coerceString(data.solar_connection_date),
      );
    }
    if (solarConnectionDate === null && 'installation_date' in data) {
      solarConnectionDate = this.operatorHelpers.parseDate(
        this.coerceString(data.installation_date),
      );
    }
    if (solarConnectionDate !== null) {
      system.solarConnectionDate = solarConnectionDate;
      system.installationDate = solarConnectionDate;
    }
    if ('electricity_connection_date' in data) {
      system.electricityConnectionDate = this.operatorHelpers.parseDate(
        this.coerceString(data.electricity_connection_date),
      );
    }
    // ── Green meter status / date ──────────────────────────────────────────
    const flag = parseHasGreenMeter(data.has_green_meter);
    if (!flag.ok) return { statusCode: 400, body: { message: flag.error } };
    let incomingGreenDate: Date | null | undefined = undefined;
    if ('green_connection_date' in data) {
      incomingGreenDate = this.operatorHelpers.parseDate(
        this.coerceString(data.green_connection_date),
      );
    }
    if (
      (incomingGreenDate === null || incomingGreenDate === undefined) &&
      'green_meter_connection_date' in data
    ) {
      incomingGreenDate = this.operatorHelpers.parseDate(
        this.coerceString(data.green_meter_connection_date),
      );
    }
    const activeMeterBefore = await this.getActiveMeter(system);
    const effectiveMeter = this.currentMeterPayload(data, MeterType.SOLAR, {
      meter_model: activeMeterBefore?.meterModel,
      meter_serial_number: activeMeterBefore?.meterSerialNumber,
    });
    const logs = await this.solarMonthlyRepo.find({
      where: { solarSystemId: system.id },
      select: { year: true, month: true, meterPhase: true },
    });
    const plan = planGreenMeterUpdate({
      current: {
        hasGreenMeter: system.hasGreenMeter !== false,
        greenDate: system.greenMeterConnectionDate ?? null,
      },
      hasGreenMeter: flag.value,
      greenDate: incomingGreenDate,
      meterModel: effectiveMeter.meter_model as string | null,
      meterSerial: effectiveMeter.meter_serial_number as string | null,
      logs: logs.map((l) => ({
        year: l.year,
        month: l.month,
        phase: l.meterPhase ?? 'green',
      })),
    });
    if (!plan.ok) {
      return {
        statusCode: plan.status,
        body: {
          message: plan.error,
          ...(plan.code ? { error: plan.code } : {}),
          ...(plan.conflicts
            ? {
                conflicts: plan.conflicts.map((c) => ({
                  year: c.year,
                  month: c.month,
                  meter_phase: c.phase,
                })),
              }
            : {}),
        },
      };
    }
    const greenTransition = plan.transition;
    system.hasGreenMeter = plan.hasGreenMeter;
    if (plan.transition === 'deactivate') {
      system.greenConnectionDate = null;
      system.greenMeterConnectionDate = null;
    } else if (plan.greenDate) {
      system.greenConnectionDate = plan.greenDate;
      system.greenMeterConnectionDate = plan.greenDate;
    }
    if ('remarks' in data) {
      system.remarks = this.operatorHelpers.coerceOptionalStr(data.remarks);
    }

    const activeMeter = activeMeterBefore;
    const meterPayload = this.currentMeterPayload(data, MeterType.SOLAR, {
      meter_model: activeMeter?.meterModel,
      meter_serial_number: activeMeter?.meterSerialNumber,
      installation_date:
        activeMeter?.installationDate ?? system.greenConnectionDate,
    });
    const meterRow = await this.upsertMeter({
      meterType: MeterType.SOLAR,
      solarSystemId: String(system.id),
      meterModel: meterPayload.meter_model as string | null,
      meterSerialNumber: meterPayload.meter_serial_number as string | null,
      installationDate:
        (meterPayload.installation_date as Date | null) ??
        system.greenConnectionDate,
      updateMode: this.meterUpdateMode(data),
    });
    if (meterRow) await this.systemMeterRepo.save(meterRow);

    try {
      await this.solarSystemRepo.save(system);
      if (greenTransition !== 'none') {
        this.logger.log(
          `Solar site ${system.uniqueIdentifier} green meter ${greenTransition} by ${jwt.sub}` +
            (system.greenMeterConnectionDate
              ? ` (date ${this.isoDate(system.greenMeterConnectionDate)})`
              : ''),
        );
      }
      return {
        statusCode: 200,
        body: {
          message:
            greenTransition === 'activate'
              ? 'Green meter marked as installed'
              : greenTransition === 'deactivate'
                ? 'Site marked as having no green meter'
                : 'Solar system updated successfully',
          has_green_meter: system.hasGreenMeter,
          id: String(system.id),
          updated_at: system.updatedAt?.toISOString() ?? null,
        },
      };
    } catch (e) {
      return {
        statusCode: 500,
        body: { message: 'Error updating system', error: String(e) },
      };
    }
  }

  async getSolarSystemConfig(
    jwt: JwtContext,
    query: { tehsil?: string; village?: string; settlement?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const tehsil = query.tehsil;
    const village = query.village;
    const settlement = query.settlement || '';

    if (!tehsil || !village) {
      return {
        statusCode: 400,
        body: { message: 'Tehsil and village are required' },
      };
    }

    const ct = canonicalTehsil(tehsil);
    if (!ct) return { statusCode: 400, body: { message: 'Invalid tehsil' } };
    try {
      await this.tehsilAccess.assertUserMayAccessTehsil(user!, ct);
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this tehsil' },
      };
    }

    const system = await this.operatorHelpers.findSolarSystemByLocation(
      ct,
      village,
      settlement,
      this.solarSystemRepo,
    );

    if (system) {
      const activeMeter = await this.getActiveMeter(system);
      const meters = await this.meterHistoryPayload(system, MeterType.SOLAR);
      const monthlyLogCount = await this.solarMonthlyRepo.count({
        where: { solarSystemId: system.id },
      });
      return {
        statusCode: 200,
        body: {
          exists: true,
          config: {
            id: String(system.id),
            installation_location: system.installationLocation,
            site_type: system.siteType ?? null,
            disco_info: system.discoInfo,
            bill_reference_number: system.billReferenceNumber,
            solar_panel_capacity: system.solarPanelCapacity,
            inverter_capacity: system.inverterCapacity,
            inverter_serial_number: system.inverterSerialNumber,
            solar_connection_date: system.solarConnectionDate
              ? this.isoDate(system.solarConnectionDate)
              : null,
            electricity_connection_date: system.electricityConnectionDate
              ? this.isoDate(system.electricityConnectionDate)
              : null,
            green_connection_date: system.greenConnectionDate
              ? this.isoDate(system.greenConnectionDate)
              : null,
            installation_date: system.installationDate
              ? this.isoDate(system.installationDate)
              : null,
            meter_model: activeMeter?.meterModel ?? null,
            meter_serial_number: activeMeter?.meterSerialNumber ?? null,
            green_meter_connection_date: system.greenMeterConnectionDate
              ? this.isoDate(system.greenMeterConnectionDate)
              : null,
            has_green_meter: system.hasGreenMeter !== false,
            current_meter: this.operatorHelpers.meterToDict(activeMeter),
            meters,
            remarks: system.remarks,
            created_at: system.createdAt?.toISOString() ?? null,
            updated_at: system.updatedAt?.toISOString() ?? null,
            monthly_log_count: monthlyLogCount,
          },
        },
      };
    }

    return { statusCode: 200, body: { exists: false, config: null } };
  }

  async getSolarSupplyData(
    jwt: JwtContext,
    query: {
      solar_system_id?: string;
      tehsil?: string;
      village?: string;
      settlement?: string;
      year?: string;
    },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const solarSystemId = (query.solar_system_id || '').trim();
    const tehsil = query.tehsil;
    const village = query.village;
    const settlement = query.settlement || '';
    const year = query.year ? parseInt(query.year, 10) : undefined;

    let system: Awaited<ReturnType<typeof this.solarSystemRepo.findOne>> = null;

    if (solarSystemId) {
      system = await this.solarSystemRepo.findOne({
        where: { id: solarSystemId },
      });
      if (!system) {
        return {
          statusCode: 200,
          body: [] as unknown as Record<string, unknown>,
        };
      }
      try {
        await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system);
      } catch {
        return {
          statusCode: 403,
          body: { message: 'Access denied for this solar site' },
        };
      }
    } else {
      // Legacy location lookup — ambiguous when multiple sites share a village.
      if (!tehsil || !village) {
        return {
          statusCode: 400,
          body: {
            message: 'solar_system_id is required (or tehsil + village)',
          },
        };
      }

      const ct = canonicalTehsil(tehsil);
      if (!ct) return { statusCode: 400, body: { message: 'Invalid tehsil' } };
      try {
        await this.tehsilAccess.assertUserMayAccessTehsil(user!, ct);
      } catch {
        return {
          statusCode: 403,
          body: { message: 'Access denied for this tehsil' },
        };
      }

      system = await this.operatorHelpers.findSolarSystemByLocation(
        ct,
        village,
        settlement,
        this.solarSystemRepo,
      );
      if (!system) {
        return {
          statusCode: 200,
          body: [] as unknown as Record<string, unknown>,
        };
      }
    }

    const where: Record<string, unknown> = { solarSystemId: system.id };
    if (year) where.year = year;
    const records = await this.solarMonthlyRepo.find({
      where: where as never,
      order: { month: 'ASC' },
    });

    const out = records.map((r) => ({
      id: String(r.id),
      solar_system_id: String(system.id),
      year: r.year,
      month: r.month,
      export_off_peak: r.exportOffPeak,
      export_peak: r.exportPeak,
      import_off_peak: r.importOffPeak,
      import_peak: r.importPeak,
      net_off_peak: r.netOffPeak,
      net_peak: r.netPeak,
      remarks: r.remarks,
      electricity_bill_image_url: r.electricityBillImageUrl,
      created_at: r.createdAt?.toISOString() ?? null,
      updated_at: r.updatedAt?.toISOString() ?? null,
      ...this.solarMonthlyResponseFields(r),
    }));

    return { statusCode: 200, body: out as unknown as Record<string, unknown> };
  }

  /**
   * Bulk endpoint: returns ALL solar monthly log records for every solar system
   * the user can access, optionally scoped to a single year. This replaces the
   * frontend N+1 pattern of calling getSolarSupplyData once per site.
   */
  async getSolarMonthlyLogsByYear(
    jwt: JwtContext,
    query: { year?: string },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const allowedTehsilsSet = await this.rbac.userAssignedTehsils(user);
    const allowedTehsils = [...allowedTehsilsSet];
    if (!allowedTehsils.length) {
      return { statusCode: 200, body: { records: [], sites: [] } };
    }

    const year = query.year ? parseInt(query.year, 10) : undefined;

    // Fetch all accessible solar systems in one query.
    const systems = await this.solarSystemRepo.find({
      where: { tehsil: In(allowedTehsils) },
      select: {
        id: true,
        tehsil: true,
        village: true,
        settlement: true,
        uniqueIdentifier: true,
        siteType: true,
      },
    });

    if (!systems.length) {
      return { statusCode: 200, body: { records: [], sites: [] } };
    }

    const systemIds = systems.map((s) => s.id);
    const siteById = new Map(systems.map((s) => [s.id, s]));

    // Fetch all monthly logs for those systems + year in one query.
    const logWhere: Record<string, unknown> = { solarSystemId: In(systemIds) };
    if (year) logWhere['year'] = year;

    const logs = await this.solarMonthlyRepo.find({
      where: logWhere as never,
      order: { solarSystemId: 'ASC', year: 'ASC', month: 'ASC' },
    });

    const records = logs.map((r) => ({
      id: String(r.id),
      solar_system_id: String(r.solarSystemId),
      tehsil: siteById.get(r.solarSystemId)?.tehsil ?? null,
      village: siteById.get(r.solarSystemId)?.village ?? null,
      settlement: siteById.get(r.solarSystemId)?.settlement ?? null,
      site_type: siteById.get(r.solarSystemId)?.siteType ?? null,
      unique_identifier:
        siteById.get(r.solarSystemId)?.uniqueIdentifier ?? null,
      year: r.year,
      month: r.month,
      export_off_peak: r.exportOffPeak,
      export_peak: r.exportPeak,
      import_off_peak: r.importOffPeak,
      import_peak: r.importPeak,
      net_off_peak: r.netOffPeak,
      net_peak: r.netPeak,
      remarks: r.remarks,
      electricity_bill_image_url: r.electricityBillImageUrl,
      created_at: r.createdAt?.toISOString() ?? null,
      updated_at: r.updatedAt?.toISOString() ?? null,
      ...this.solarMonthlyResponseFields(r),
    }));

    const sites = systems.map((s) => ({
      id: s.id,
      tehsil: s.tehsil,
      village: s.village,
      settlement: s.settlement,
      unique_identifier: s.uniqueIdentifier,
      site_type: s.siteType,
    }));

    return { statusCode: 200, body: { records, sites } };
  }

  async getSolarSupplyDataRecord(
    jwt: JwtContext,
    recordId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const record = await this.solarMonthlyRepo.findOne({
      where: { id: recordId },
    });
    if (!record) {
      return {
        statusCode: 404,
        body: { message: 'Monthly solar record not found' },
      };
    }
    const system = await this.solarSystemRepo.findOne({
      where: { id: record.solarSystemId },
    });
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system);
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar site' },
      };
    }

    const derived = this.solarMonthlyResponseFields(record);
    return {
      statusCode: 200,
      body: {
        id: String(record.id),
        solar_system_id: String(record.solarSystemId),
        tehsil: system!.tehsil,
        village: system!.village,
        settlement: system!.settlement || '',
        green_meter_connection_date: system!.greenMeterConnectionDate
          ? this.isoDate(system!.greenMeterConnectionDate)
          : null,
        has_green_meter: system!.hasGreenMeter !== false,
        year: record.year,
        month: record.month,
        export_off_peak: record.exportOffPeak,
        export_peak: record.exportPeak,
        import_off_peak: record.importOffPeak,
        import_peak: record.importPeak,
        net_off_peak: record.netOffPeak,
        net_peak: record.netPeak,
        remarks: record.remarks,
        electricity_bill_image_url: record.electricityBillImageUrl,
        created_at: record.createdAt?.toISOString() ?? null,
        updated_at: record.updatedAt?.toISOString() ?? null,
        ...derived,
      },
    };
  }

  async updateSolarSupplyDataRecord(
    jwt: JwtContext,
    recordId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    if (!user) return { statusCode: 404, body: { message: 'User not found' } };

    const record = await this.solarMonthlyRepo.findOne({
      where: { id: recordId },
    });
    if (!record) {
      return {
        statusCode: 404,
        body: { message: 'Monthly solar record not found' },
      };
    }
    const system = await this.solarSystemRepo.findOne({
      where: { id: record.solarSystemId },
    });
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar site' },
      };
    }

    const payload = data ?? {};
    // Period is fixed on edit; the phase rules still apply to it.
    // No meter_phase → inferred from the fields sent (see normalizeSolarLog).
    const v = this.validateSolarLog(
      system!,
      record.year,
      record.month,
      payload,
    );
    if (!v.ok) return { statusCode: 400, body: { message: v.message } };
    this.applySolarFields(record, v.phase, v.fields);

    if ('remarks' in payload) {
      record.remarks = payload.remarks as string;
    }

    const newUrl = (payload.image_url || payload.image_path) as
      string | undefined;
    if (
      newUrl &&
      String(newUrl).trim() !== (record.electricityBillImageUrl || '')
    ) {
      await this.storageService.tryDeletePublicObject(
        record.electricityBillImageUrl,
      );
      record.electricityBillImageUrl = String(newUrl).trim() || null;
    }

    await this.solarMonthlyRepo.save(record);
    return {
      statusCode: 200,
      body: {
        message: 'Monthly solar record updated',
        id: String(record.id),
        updated_at: record.updatedAt?.toISOString() ?? null,
      },
    };
  }

  async deleteSolarSupplyDataRecord(
    jwt: JwtContext,
    recordId: string,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const user = await this.loadActor(jwt);
    const record = await this.solarMonthlyRepo.findOne({
      where: { id: recordId },
    });
    if (!record) {
      return {
        statusCode: 404,
        body: { message: 'Monthly solar record not found' },
      };
    }
    const system = await this.solarSystemRepo.findOne({
      where: { id: record.solarSystemId },
    });
    try {
      await this.tehsilAccess.assertUserMayAccessSolarSystem(user!, system, {
        forWrite: true,
      });
    } catch {
      return {
        statusCode: 403,
        body: { message: 'Access denied for this solar site' },
      };
    }

    await this.storageService.tryDeletePublicObject(
      record.electricityBillImageUrl,
    );
    const legacySub = await this.submissionRepo.findOne({
      where: { recordId: String(record.id) },
    });
    if (legacySub) {
      await this.verificationLogRepo.delete({ submissionId: legacySub.id });
      await this.notificationRepo.delete({ submissionId: legacySub.id });
      await this.submissionRepo.delete({ id: legacySub.id });
    }
    await this.solarMonthlyRepo.delete({ id: record.id });
    return {
      statusCode: 200,
      body: { message: 'Monthly solar record deleted' },
    };
  }

  async saveSolarSupplyData(
    jwt: JwtContext,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const rows = Array.isArray(data.data)
      ? (data.data as Record<string, unknown>[])
      : [];
    const year = data.year ?? pakistanYearMonth().year;
    const imageUrl = (data.image_url || data.image_path) as string | undefined;

    if (!rows.length) {
      return { statusCode: 400, body: { message: 'No data provided' } };
    }

    const opUser = await this.loadActor(jwt);
    if (!opUser)
      return { statusCode: 404, body: { message: 'User not found' } };

    type Planned = {
      system: SolarSystem;
      period: YearMonth;
      phase: MeterPhase;
      fields: SolarLogFields;
      remarks: unknown;
      hasRemarks: boolean;
    };
    const planned: Planned[] = [];
    const errors: string[] = [];
    const seen = new Set<string>();

    // Pass 1 — validate everything; nothing is written if any row fails.
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] ?? {};
      const ct = canonicalTehsil(row.tehsil as string);
      if (!ct) {
        errors.push(`Row ${i + 1}: invalid tehsil`);
        continue;
      }
      try {
        await this.tehsilAccess.assertUserMayAccessTehsil(opUser, ct, {
          forWrite: true,
        });
      } catch {
        errors.push(`Row ${i + 1}: tehsil not permitted for your account`);
        continue;
      }

      const rowSystemId = this.coerceString(row.solar_system_id).trim();
      let system = rowSystemId
        ? await this.solarSystemRepo.findOne({ where: { id: rowSystemId } })
        : null;

      if (system) {
        try {
          await this.tehsilAccess.assertUserMayAccessSolarSystem(
            opUser,
            system,
            { forWrite: true },
          );
        } catch {
          errors.push(
            `Row ${i + 1}: solar site not permitted for your account`,
          );
          continue;
        }
        if (canonicalTehsil(system.tehsil) !== ct) {
          errors.push(`Row ${i + 1}: solar_system_id does not match tehsil`);
          continue;
        }
      } else if (rowSystemId) {
        errors.push(
          `Row ${i + 1}: No solar system for solar_system_id — register the site first`,
        );
        continue;
      } else {
        // Legacy: location-only lookup (ambiguous when ABR + Tubewell share a village).
        system = await this.operatorHelpers.findSolarSystemByLocation(
          ct,
          row.village as string,
          row.settlement as string,
          this.solarSystemRepo,
        );
        if (!system) {
          errors.push(
            `Row ${i + 1}: No solar system for this location — your tehsil manager must register it first`,
          );
          continue;
        }
      }

      const monthlyData = Array.isArray(row.monthlyData)
        ? (row.monthlyData as Record<string, unknown>[])
        : [];
      if (!monthlyData.length) {
        errors.push(`Row ${i + 1}: no monthly data`);
        continue;
      }
      for (const monthRecord of monthlyData) {
        const mr = monthRecord ?? {};
        const v = this.validateSolarLog(system, year, mr.month, mr);
        if (!v.ok) {
          errors.push(
            `Row ${i + 1}, month ${this.coerceString(mr.month)}: ${v.message}`,
          );
          continue;
        }
        const key = `${system.id}|${v.period.year}|${v.period.month}`;
        if (seen.has(key)) {
          errors.push(
            `Row ${i + 1}: ${formatYearMonth(v.period)} appears more than once`,
          );
          continue;
        }
        seen.add(key);
        planned.push({
          system,
          period: v.period,
          phase: v.phase,
          fields: v.fields,
          remarks: mr.remarks,
          hasRemarks: 'remarks' in mr,
        });
      }
    }

    if (errors.length) {
      return {
        statusCode: 400,
        body: { message: errors[0] ?? 'Validation errors', errors },
      };
    }

    // Pass 2 — upsert (one log per site per month).
    const savedIds = new Set<string>();
    for (const p of planned) {
      const existing = await this.solarMonthlyRepo.findOne({
        where: {
          solarSystemId: p.system.id,
          year: p.period.year,
          month: p.period.month,
        },
      });
      const record =
        existing ??
        this.solarMonthlyRepo.create({
          solarSystemId: p.system.id,
          year: p.period.year,
          month: p.period.month,
        });
      this.applySolarFields(record, p.phase, p.fields);
      if (p.hasRemarks) {
        record.remarks = typeof p.remarks === 'string' ? p.remarks : null;
      }
      if (
        imageUrl &&
        (record.electricityBillImageUrl || '') !== String(imageUrl).trim()
      ) {
        if (existing) {
          await this.storageService.tryDeletePublicObject(
            existing.electricityBillImageUrl,
          );
        }
        record.electricityBillImageUrl = String(imageUrl).trim();
      }
      await this.solarMonthlyRepo.save(record);
      savedIds.add(String(p.system.id));
    }

    return {
      statusCode: 201,
      body: {
        message: `Saved solar data for ${savedIds.size} location(s)`,
        ids: [...savedIds],
      },
    };
  }

  async getPendingSubmissions(jwt: JwtContext): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const currentUser = await this.loadActor(jwt);
    const statuses = [
      SUBMISSION_STATUS_SUBMITTED,
      SUBMISSION_STATUS_REJECTED,
      SUBMISSION_STATUS_ACCEPTED,
      SUBMISSION_STATUS_REVERTED_BACK,
    ];

    // Resolve tehsil scope for this user — used to filter in-DB instead of
    // looping post-fetch through rbac.canAccessTehsil() (eliminates N+1).
    const allowedTehsils = [
      ...(await this.rbac.userAssignedTehsils(currentUser!)),
    ];

    // Single query: JOIN submissions → water_daily_log → water_system,
    // plus LEFT JOINs for operator and reviewer users.
    const qb = this.submissionRepo
      .createQueryBuilder('sub')
      .select([
        'sub.id                   AS id',
        'sub.record_id            AS record_id',
        'sub.submission_type      AS submission_type',
        'sub.status               AS status',
        'sub.submitted_at         AS submitted_at',
        'sub.reviewed_at          AS reviewed_at',
        'sub.reviewed_by          AS reviewed_by',
        'sub.approved_by          AS approved_by',
        'sub.remarks              AS remarks',
        'op.name                  AS operator_name',
        'op.email                 AS operator_email',
        'rv.name                  AS reviewed_by_name',
        'log.id                   AS log_id',
        'log.log_date             AS log_date',
        'log.pump_start_time      AS pump_start_time',
        'log.pump_end_time        AS pump_end_time',
        'log.pump_operating_hours AS pump_operating_hours',
        'log.total_water_pumped   AS total_water_pumped',
        'log.bulk_meter_image_url AS bulk_meter_image_url',
        'log.updated_at           AS log_updated_at',
        'ws.id                    AS ws_id',
        'ws.unique_identifier     AS ws_uid',
        'ws.village               AS ws_village',
        'ws.tehsil                AS ws_tehsil',
      ])
      .innerJoin('water_energy_logging_daily', 'log', 'log.id = sub.record_id')
      .innerJoin('water_systems', 'ws', 'ws.id = log.water_system_id')
      .leftJoin('users', 'op', 'op.id = sub.operator_id')
      .leftJoin('users', 'rv', 'rv.id = sub.reviewed_by')
      .where('sub.status IN (:...statuses)', { statuses })
      .andWhere('sub.submission_type = :type', { type: 'water_system' })
      .orderBy('sub.submitted_at', 'ASC');

    // Restrict to the user's assigned tehsils directly in the DB query.
    if (allowedTehsils.length > 0) {
      qb.andWhere('ws.tehsil IN (:...tehsils)', { tehsils: allowedTehsils });
    } else {
      // User has no tehsil assignments — return empty list.
      return { statusCode: 200, body: { submissions: [] } };
    }

    const rows = await qb.getRawMany<Record<string, unknown>>();

    const result = rows.map((r) => {
      const logDateIso = r.log_date != null ? this.isoDate(r.log_date) : null;
      const logParts = logDateIso?.match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? null;

      const systemInfo: Record<string, unknown> = r.ws_id
        ? {
            id: r.ws_id,
            uid: r.ws_uid,
            village: r.ws_village,
            tehsil: r.ws_tehsil,
            log_date: logDateIso,
            year: logParts ? Number(logParts[1]) : null,
            month: logParts ? Number(logParts[2]) : null,
            day: logParts ? Number(logParts[3]) : null,
            last_edited_at:
              r.log_updated_at != null
                ? new Date(r.log_updated_at as string).toISOString()
                : null,
            pump_start_time:
              r.pump_start_time != null
                ? `${r.pump_start_time as string}`.slice(0, 8)
                : null,
            pump_end_time:
              r.pump_end_time != null
                ? `${r.pump_end_time as string}`.slice(0, 8)
                : null,
            pump_operating_hours: r.pump_operating_hours,
            total_water_pumped: r.total_water_pumped,
            bulk_meter_image_url: r.bulk_meter_image_url,
          }
        : {};

      return {
        id: r.id,
        record_id: r.record_id,
        submission_type: r.submission_type,
        status: r.status,
        operator_name: (r.operator_name as string | null) ?? 'Unknown',
        operator_email: (r.operator_email as string | null) ?? 'Unknown',
        submitted_at:
          r.submitted_at != null
            ? new Date(r.submitted_at as string).toISOString()
            : null,
        reviewed_at:
          r.reviewed_at != null
            ? new Date(r.reviewed_at as string).toISOString()
            : null,
        remarks: r.remarks,
        system_info: systemInfo,
        reviewed_by: r.reviewed_by,
        reviewed_by_name: (r.reviewed_by_name as string | null) ?? null,
        approved_by: r.approved_by,
      };
    });

    return { statusCode: 200, body: { submissions: result } };
  }

  async acceptSubmission(
    jwt: JwtContext,
    submissionId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const currentUser = await this.loadActor(jwt);
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });
    if (!submission) {
      return { statusCode: 404, body: { error: 'Submission not found' } };
    }
    if (!(await this.rbac.userCanVerifySubmission(currentUser!, submission))) {
      return {
        statusCode: 403,
        body: { error: 'Only tehsil managers can accept submissions' },
      };
    }
    if (submission.status !== SUBMISSION_STATUS_SUBMITTED) {
      return {
        statusCode: 400,
        body: {
          error: `Can only accept submissions in '${SUBMISSION_STATUS_SUBMITTED}' status`,
        },
      };
    }

    const remarks = (data?.remarks as string) || '';
    submission.status = SUBMISSION_STATUS_ACCEPTED;
    submission.reviewedAt = new Date();
    submission.reviewedBy = jwt.sub;
    submission.remarks = remarks;

    if (submission.submissionType === 'water_system') {
      const record = await this.waterDailyRepo.findOne({
        where: { id: submission.recordId },
      });
      if (record) record.status = SUBMISSION_STATUS_ACCEPTED;
      if (record) await this.waterDailyRepo.save(record);
    }

    await this.workflowService.logVerificationAction(
      submission.id,
      'accept',
      jwt.sub,
      this.rbac.userRoleCode(currentUser!),
      remarks || 'Submission accepted',
    );
    await this.workflowService.notifyOperator(
      submission.operatorId,
      'Submission accepted',
      `Your water submission was accepted by ${currentUser!.name}.`,
      submission.id,
    );
    await this.submissionRepo.save(submission);

    return {
      statusCode: 200,
      body: {
        message: 'Submission accepted',
        submission: {
          id: submission.id,
          status: submission.status,
          reviewed_at: submission.reviewedAt.toISOString(),
        },
      },
    };
  }

  async rejectSubmission(
    jwt: JwtContext,
    submissionId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const currentUser = await this.loadActor(jwt);
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });
    if (!submission) {
      return { statusCode: 404, body: { error: 'Submission not found' } };
    }
    if (!(await this.rbac.userCanVerifySubmission(currentUser!, submission))) {
      return {
        statusCode: 403,
        body: { error: 'Only tehsil managers can reject submissions' },
      };
    }
    if (submission.status !== SUBMISSION_STATUS_SUBMITTED) {
      return {
        statusCode: 400,
        body: {
          error: `Can only reject submissions in '${SUBMISSION_STATUS_SUBMITTED}' status`,
        },
      };
    }

    const remarks = (data?.remarks as string) || '';
    if (!remarks) {
      return {
        statusCode: 400,
        body: { error: 'Rejection reason is required' },
      };
    }

    submission.status = SUBMISSION_STATUS_REJECTED;
    submission.reviewedAt = new Date();
    submission.reviewedBy = jwt.sub;
    submission.remarks = remarks;

    if (submission.submissionType === 'water_system') {
      const record = await this.waterDailyRepo.findOne({
        where: { id: submission.recordId },
      });
      if (record) {
        record.status = SUBMISSION_STATUS_REJECTED;
        await this.waterDailyRepo.save(record);
      }
    }

    await this.workflowService.logVerificationAction(
      submission.id,
      'reject',
      jwt.sub,
      this.rbac.userRoleCode(currentUser!),
      remarks,
    );
    await this.workflowService.notifyOperator(
      submission.operatorId,
      'Submission rejected',
      `Your ${submission.submissionType} submission was rejected: ${remarks}`,
      submission.id,
    );
    await this.submissionRepo.save(submission);

    return {
      statusCode: 200,
      body: {
        message: 'Submission rejected',
        submission: {
          id: submission.id,
          status: submission.status,
          remarks: submission.remarks,
        },
      },
    };
  }

  async revertSubmission(
    jwt: JwtContext,
    submissionId: string,
    data: Record<string, unknown>,
  ): Promise<ServiceResult> {
    const currentUser = await this.loadActor(jwt);
    const submission = await this.submissionRepo.findOne({
      where: { id: submissionId },
    });
    if (!submission) {
      return { statusCode: 404, body: { error: 'Submission not found' } };
    }
    if (!(await this.rbac.userCanVerifySubmission(currentUser!, submission))) {
      return {
        statusCode: 403,
        body: { error: 'Only tehsil managers can revert submissions' },
      };
    }
    if (submission.status !== SUBMISSION_STATUS_SUBMITTED) {
      return {
        statusCode: 400,
        body: {
          error:
            'Can only revert submissions that are pending review (submitted)',
        },
      };
    }

    if (submission.submissionType === 'water_system') {
      const record = await this.waterDailyRepo.findOne({
        where: { id: submission.recordId },
      });
      if (!record || record.status !== SUBMISSION_STATUS_SUBMITTED) {
        return {
          statusCode: 400,
          body: { error: 'Water record is not in submitted state' },
        };
      }
    }

    const remarks = (data?.remarks as string) || '';
    submission.status = SUBMISSION_STATUS_REVERTED_BACK;
    submission.reviewedAt = new Date();
    submission.reviewedBy = jwt.sub;
    submission.remarks = remarks || null;

    if (submission.submissionType === 'water_system') {
      const record = await this.waterDailyRepo.findOne({
        where: { id: submission.recordId },
      });
      if (record) {
        record.status = SUBMISSION_STATUS_REVERTED_BACK;
        await this.waterDailyRepo.save(record);
      }
    }

    await this.workflowService.logVerificationAction(
      submission.id,
      'revert',
      jwt.sub,
      this.rbac.userRoleCode(currentUser!),
      remarks || 'Returned to operator for corrections',
    );
    await this.workflowService.notifyOperator(
      submission.operatorId,
      'Submission returned',
      `Your submission was returned by ${currentUser!.name} for corrections.` +
        (remarks ? ` Note: ${remarks}` : ''),
      submission.id,
    );
    await this.submissionRepo.save(submission);

    return {
      statusCode: 200,
      body: {
        message: 'Submission reverted to operator',
        submission: {
          id: submission.id,
          status: submission.status,
          remarks: submission.remarks,
        },
      },
    };
  }

  async getVerificationAuditLogs(
    jwt: JwtContext,
    query: {
      submission_id?: string;
      action_type?: string;
      user_id?: string;
    },
  ): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const currentUser = await this.loadActor(jwt);
    const qb = this.verificationLogRepo.createQueryBuilder('log');

    if (query.submission_id) {
      qb.andWhere('log.submission_id = :sid', { sid: query.submission_id });
    }
    if (query.action_type) {
      qb.andWhere('log.action_type = :at', { at: query.action_type });
    }
    if (query.user_id) {
      qb.andWhere('log.performed_by = :uid', { uid: query.user_id });
    }

    let logs = await qb.orderBy('log.created_at', 'DESC').limit(100).getMany();

    if (this.rbac.userRoleCode(currentUser!) === ADMIN) {
      // Batch-load all referenced submissions to avoid N+1 per log entry.
      const subIds = [
        ...new Set(logs.map((lg) => lg.submissionId).filter(Boolean)),
      ];
      const subsForFilter = subIds.length
        ? await this.submissionRepo.findBy({ id: In(subIds) })
        : [];
      const subMapForFilter = new Map(subsForFilter.map((s) => [s.id, s]));

      const allowedTehsilsForAudit = [
        ...(await this.rbac.userAssignedTehsils(currentUser!)),
      ];
      const allowedSet = new Set(
        allowedTehsilsForAudit.map((t) => t.toLowerCase()),
      );

      const filtered: VerificationLog[] = [];
      for (const lg of logs) {
        const sub = subMapForFilter.get(lg.submissionId);
        if (!sub) continue;
        const tehsil = await this.rbac.submissionTehsil(sub);
        if (!tehsil || allowedSet.has(tehsil.toLowerCase())) {
          filtered.push(lg);
        }
      }
      logs = filtered;
    }

    // Batch-load all performer users in one query.
    const performerIds = [
      ...new Set(logs.map((lg) => lg.performedBy).filter(Boolean)),
    ];
    const performerById = new Map<string, User>();
    if (performerIds.length) {
      const users = await this.userRepo.findBy({ id: In(performerIds) });
      for (const u of users) performerById.set(u.id, u);
    }

    const result: Record<string, unknown>[] = [];
    for (const log of logs) {
      const u = performerById.get(log.performedBy) ?? null;
      result.push({
        id: log.id,
        submission_id: log.submissionId,
        action_type: log.actionType,
        performed_by_name: u?.name ?? 'Unknown',
        role: log.role,
        comment: log.comment,
        created_at: log.createdAt?.toISOString() ?? null,
      });
    }

    return { statusCode: 200, body: { audit_logs: result } };
  }

  async getVerificationStats(jwt: JwtContext): Promise<ServiceResult> {
    const denied = this.assertMinRole(jwt, ADMIN);
    if (denied) return denied;

    const currentUser = await this.loadActor(jwt);

    let total: number;
    let pending: number;
    let accepted: number;
    let rejected: number;
    let reverted: number;
    let acceptedSubs: Submission[];

    if (this.rbac.userRoleCode(currentUser!) === ADMIN) {
      // Resolve tehsils once and push the filter into the DB query — no per-row awaits.
      const statsAllowedTehsils = [
        ...(await this.rbac.userAssignedTehsils(currentUser!)),
      ];
      // Join submissions → water_daily_log → water_system to filter by tehsil.
      const scopedSubs = await this.submissionRepo
        .createQueryBuilder('sub')
        .innerJoin(
          'water_energy_logging_daily',
          'log',
          'log.id = sub.record_id',
        )
        .innerJoin('water_systems', 'ws', 'ws.id = log.water_system_id')
        .where('sub.submission_type = :type', { type: 'water_system' })
        .andWhere('ws.tehsil IN (:...tehsils)', {
          tehsils: statsAllowedTehsils.length
            ? statsAllowedTehsils
            : ['__none__'],
        })
        .select(['sub.id', 'sub.status', 'sub.submittedAt', 'sub.reviewedAt'])
        .getMany();
      const scoped: Submission[] = scopedSubs;
      total = scoped.length;
      pending = scoped.filter(
        (s) => s.status === SUBMISSION_STATUS_SUBMITTED,
      ).length;
      accepted = scoped.filter(
        (s) => s.status === SUBMISSION_STATUS_ACCEPTED,
      ).length;
      rejected = scoped.filter(
        (s) => s.status === SUBMISSION_STATUS_REJECTED,
      ).length;
      reverted = scoped.filter(
        (s) => s.status === SUBMISSION_STATUS_REVERTED_BACK,
      ).length;
      acceptedSubs = scoped.filter(
        (s) =>
          s.status === SUBMISSION_STATUS_ACCEPTED &&
          s.submittedAt &&
          s.reviewedAt,
      );
    } else {
      const water = await this.submissionRepo.find({
        where: { submissionType: 'water_system' },
      });
      total = water.length;
      pending = water.filter(
        (s) => s.status === SUBMISSION_STATUS_SUBMITTED,
      ).length;
      accepted = water.filter(
        (s) => s.status === SUBMISSION_STATUS_ACCEPTED,
      ).length;
      rejected = water.filter(
        (s) => s.status === SUBMISSION_STATUS_REJECTED,
      ).length;
      reverted = water.filter(
        (s) => s.status === SUBMISSION_STATUS_REVERTED_BACK,
      ).length;
      acceptedSubs = water.filter(
        (s) =>
          s.status === SUBMISSION_STATUS_ACCEPTED &&
          s.submittedAt &&
          s.reviewedAt,
      );
    }

    let avgReviewTimeHours = 0;
    if (acceptedSubs.length) {
      const totalHours = acceptedSubs.reduce((sum, sub) => {
        if (sub.reviewedAt && sub.submittedAt) {
          return (
            sum +
            (sub.reviewedAt.getTime() - sub.submittedAt.getTime()) / 3600000
          );
        }
        return sum;
      }, 0);
      avgReviewTimeHours =
        Math.round((totalHours / acceptedSubs.length) * 100) / 100;
    }

    return {
      statusCode: 200,
      body: {
        total_submissions: total,
        pending_review: pending,
        accepted,
        rejected,
        reverted_back: reverted,
        avg_review_time_hours: avgReviewTimeHours,
      },
    };
  }

  async getNotifications(jwt: JwtContext): Promise<ServiceResult> {
    const result = await this.notificationsService.getNotificationsResponse(
      jwt.sub,
    );
    return { statusCode: 200, body: result };
  }

  async markNotificationRead(
    jwt: JwtContext,
    notificationId: string,
  ): Promise<ServiceResult> {
    const result = await this.notificationsService.markNotificationReadResponse(
      jwt.sub,
      notificationId,
    );
    return { statusCode: 200, body: result };
  }

  async markAllNotificationsRead(
    jwt: JwtContext,
    type?: string,
  ): Promise<ServiceResult> {
    const result =
      await this.notificationsService.markAllNotificationsReadResponse(
        jwt.sub,
        type,
      );
    return { statusCode: 200, body: result };
  }
}
