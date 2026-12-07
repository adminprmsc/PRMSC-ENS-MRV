import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  SUBMISSION_STATUS_ACCEPTED,
  SUBMISSION_STATUS_REVERTED_BACK,
  SUBMISSION_STATUS_SUBMITTED,
} from '../../domain/constants/submission.constants';
import {
  getCalendarMonth,
  getCalendarYear,
} from '../../domain/utils/date.util';
import { WaterEnergyLoggingDaily } from '../../infrastructure/database/entities/water-energy-logging-daily.entity';
import {
  findMeterNeighbours,
  MeterNeighbours,
} from '../../domain/constants/meter-chain.rules';
import { wallClockKey } from '../../domain/utils/water-source.util';

export class MeterReadingOrderError extends Error {
  readonly code = 'meter_reading_order';
  readonly endVal: number;
  readonly baseVal: number;

  constructor(
    endVal: number,
    baseVal: number,
    side: 'previous' | 'next' = 'previous',
  ) {
    super(
      side === 'previous'
        ? `Meter reading at pump stop (${endVal} m³) must be greater than the previous ` +
            `submitted reading (${baseVal} m³) for this water system.`
        : `Meter reading at pump stop (${endVal} m³) must be less than the next ` +
            `submitted reading (${baseVal} m³), from a later log of this water system.`,
    );
    this.name = 'MeterReadingOrderError';
    this.endVal = endVal;
    this.baseVal = baseVal;
  }
}

@Injectable()
export class WaterMeterVolumeService {
  constructor(
    @InjectRepository(WaterEnergyLoggingDaily)
    private readonly waterLogRepo: Repository<WaterEnergyLoggingDaily>,
  ) {}

  private dateToMs(value: Date | string | null | undefined): number {
    if (value == null) {
      return 0;
    }
    if (value instanceof Date) {
      return value.getTime();
    }
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? 0 : parsed.getTime();
  }

  waterLogSortKey(
    record: WaterEnergyLoggingDaily,
  ): [number, string, string, number, string] {
    const logD = this.dateToMs(record.logDate);
    const endT = record.pumpEndTime ?? '00:00:00';
    const startT = record.pumpStartTime ?? '00:00:00';
    const created = this.dateToMs(record.createdAt);
    return [logD, endT, startT, created, String(record.id)];
  }

  sortWaterLogs(logs: WaterEnergyLoggingDaily[]): WaterEnergyLoggingDaily[] {
    return [...logs].sort((a, b) => this.compareWaterLogSort(a, b));
  }

  compareWaterLogSort(
    a: WaterEnergyLoggingDaily,
    b: WaterEnergyLoggingDaily,
  ): number {
    const ak = this.waterLogSortKey(a);
    const bk = this.waterLogSortKey(b);
    for (let i = 0; i < ak.length; i++) {
      if (ak[i] < bk[i]) return -1;
      if (ak[i] > bk[i]) return 1;
    }
    return 0;
  }

  /**
   * Bulk-meter sites may backfill pre-meter-era days with pump times only (no readings).
   * Meter capture is required once a submitted meter chain exists and this log is on/after
   * the earliest log in that chain (by log date + pump end time).
   */
  async logRequiresBulkMeterCapture(options: {
    bulkMeterInstalled: boolean;
    waterSystemId: string;
    logDate: Date;
    pumpEndTime?: string | null;
    excludeRecordId?: string | null;
    /** Configured bulk-meter start; when set it decides, not the meter chain. */
    bulkMeterSinceDate?: Date | string | null;
    bulkMeterSinceTime?: string | null;
  }): Promise<boolean> {
    if (!options.bulkMeterInstalled) {
      return false;
    }
    const cutover = wallClockKey(
      options.bulkMeterSinceDate,
      options.bulkMeterSinceTime,
    );
    if (cutover) {
      const key = wallClockKey(options.logDate, options.pumpEndTime);
      return key !== null && key >= cutover;
    }
    const earliest = await this.getEarliestSubmittedMeterLog(
      options.waterSystemId,
      options.excludeRecordId,
    );
    if (!earliest) {
      return false;
    }
    const candidate = new WaterEnergyLoggingDaily();
    candidate.logDate = options.logDate;
    candidate.pumpEndTime = options.pumpEndTime ?? '00:00:00';
    candidate.pumpStartTime = '00:00:00';
    candidate.createdAt = new Date(0);
    candidate.id = '';
    return this.compareWaterLogSort(candidate, earliest) >= 0;
  }

  /**
   * Earliest submitted metered log per site as a wall-clock key
   * ("YYYY-MM-DD HH:MM:SS", pump start → end) — the fallback bulk cutover.
   */
  async earliestMeterLogKeys(
    waterSystemIds: string[],
    opts?: { acceptedOnly?: boolean },
  ): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!waterSystemIds.length) return out;
    const rows = await this.waterLogRepo
      .createQueryBuilder('log')
      .select('log.water_system_id', 'sid')
      .addSelect(
        `MIN(TO_CHAR(log.log_date, 'YYYY-MM-DD') || ' ' || TO_CHAR(COALESCE(log.pump_start_time, log.pump_end_time, TIME '00:00'), 'HH24:MI:SS'))`,
        'k',
      )
      .where('log.water_system_id IN (:...ids)', { ids: waterSystemIds })
      .andWhere('log.meter_reading_end IS NOT NULL')
      .andWhere(
        opts?.acceptedOnly
          ? 'log.status IN (:...statuses)'
          : '(log.status IS NULL OR log.status IN (:...statuses))',
        {
          statuses: opts?.acceptedOnly
            ? [SUBMISSION_STATUS_ACCEPTED, 'approved', 'verified']
            : [
                SUBMISSION_STATUS_SUBMITTED,
                SUBMISSION_STATUS_ACCEPTED,
                SUBMISSION_STATUS_REVERTED_BACK,
              ],
        },
      )
      .groupBy('log.water_system_id')
      .getRawMany<{ sid: string; k: string | null }>();
    for (const r of rows) if (r.k) out.set(String(r.sid), r.k);
    return out;
  }

  async getEarliestSubmittedMeterLog(
    waterSystemId: string,
    excludeRecordId?: string | null,
  ): Promise<WaterEnergyLoggingDaily | null> {
    const qb = this.waterLogRepo
      .createQueryBuilder('log')
      .where('log.water_system_id = :waterSystemId', { waterSystemId })
      .andWhere('(log.status IS NULL OR log.status IN (:...statuses))', {
        statuses: [
          SUBMISSION_STATUS_SUBMITTED,
          SUBMISSION_STATUS_ACCEPTED,
          SUBMISSION_STATUS_REVERTED_BACK,
        ],
      })
      .andWhere('log.meter_reading_end IS NOT NULL');

    if (excludeRecordId) {
      qb.andWhere('log.id != :excludeId', { excludeId: excludeRecordId });
    }

    const rows = await qb.getMany();
    if (!rows.length) {
      return null;
    }
    return this.sortWaterLogs(rows)[0];
  }

  private readingEndValue(record: WaterEnergyLoggingDaily): number | null {
    if (record.meterReadingEnd != null) {
      return Number(record.meterReadingEnd);
    }
    if (record.totalWaterPumped != null) {
      return Number(record.totalWaterPumped);
    }
    return null;
  }

  intervalVolumeFromLog(
    record: WaterEnergyLoggingDaily,
    previousEnd: number | null,
  ): [number | null, number | null] {
    if (record.meterReadingEnd != null) {
      const endVal = Number(record.meterReadingEnd);
      if (record.meterReadingStart != null) {
        const delta = endVal - Number(record.meterReadingStart);
        return [delta > 0 ? delta : null, endVal];
      }
      if (previousEnd != null) {
        const delta = endVal - previousEnd;
        return [delta > 0 ? delta : null, endVal];
      }
      if (record.totalWaterPumped != null) {
        return [Number(record.totalWaterPumped), endVal];
      }
      return [null, endVal];
    }

    if (record.totalWaterPumped == null) {
      return [null, previousEnd];
    }
    const cumulative = Number(record.totalWaterPumped);
    if (previousEnd == null) {
      return [null, cumulative];
    }
    const delta = cumulative - previousEnd;
    return [delta > 0 ? delta : null, cumulative];
  }

  computeIntervalVolumes(
    logs: WaterEnergyLoggingDaily[],
  ): Record<string, number> {
    const volumes: Record<string, number> = {};
    let prevEnd: number | null = null;
    for (const record of this.sortWaterLogs(logs)) {
      const [vol, newPrev] = this.intervalVolumeFromLog(record, prevEnd);
      prevEnd = newPrev;
      if (vol != null) {
        volumes[String(record.id)] = vol;
      }
    }
    return volumes;
  }

  sumEffectivePumpedM3(logs: WaterEnergyLoggingDaily[]): number {
    return Object.values(this.computeIntervalVolumes(logs)).reduce(
      (a, b) => a + b,
      0,
    );
  }

  /**
   * Readings either side of a log, by pump-stop time. Reverted-back logs are
   * left out (sent back for correction, so their reading must not block other
   * logs), as are rejected logs and drafts. Without a date: the latest reading.
   */
  async getMeterNeighbours(
    waterSystemId: string,
    at: {
      logDate: Date | string | null;
      pumpStartTime?: string | null;
      pumpEndTime?: string | null;
    },
    excludeRecordId?: string | null,
    repo: Repository<WaterEnergyLoggingDaily> = this.waterLogRepo,
  ): Promise<MeterNeighbours<WaterEnergyLoggingDaily>> {
    const rows = await this.meterBaselineQb(
      waterSystemId,
      excludeRecordId,
      repo,
    ).getMany();
    return findMeterNeighbours(
      { ...at, logDate: at.logDate ?? '9999-12-30' },
      rows,
    );
  }

  /**
   * After a late or corrected log joins the chain, the following log may still
   * start from an older reading and so count the same water again. Move its
   * start up to this log's reading. Only ever removes an overlap: a following
   * log's volume is never increased.
   */
  async removeOverlapWithNextLog(
    record: WaterEnergyLoggingDaily,
    repo: Repository<WaterEnergyLoggingDaily> = this.waterLogRepo,
  ): Promise<{
    log: WaterEnergyLoggingDaily;
    oldStart: number | null;
    newStart: number;
  } | null> {
    if (record.meterReadingEnd == null) return null;
    const end = Number(record.meterReadingEnd);
    const { next } = await this.getMeterNeighbours(
      record.waterSystemId,
      record,
      record.id,
      repo,
    );
    if (!next || Number(next.meterReadingEnd) <= end) return null;
    const oldStart =
      next.meterReadingStart != null ? Number(next.meterReadingStart) : null;
    if (oldStart != null && oldStart >= end) return null;
    next.meterReadingStart = end;
    next.totalWaterPumped = Number(next.meterReadingEnd) - end;
    await repo.save(next);
    return { log: next, oldStart, newStart: end };
  }

  async countMeterChainLogs(
    waterSystemId: string,
    excludeRecordId?: string | null,
  ): Promise<number> {
    return this.meterBaselineQb(waterSystemId, excludeRecordId).getCount();
  }

  private meterBaselineQb(
    waterSystemId: string,
    excludeRecordId?: string | null,
    repo: Repository<WaterEnergyLoggingDaily> = this.waterLogRepo,
  ) {
    const qb = repo
      .createQueryBuilder('log')
      .where('log.water_system_id = :waterSystemId', { waterSystemId })
      .andWhere('(log.status IS NULL OR log.status IN (:...statuses))', {
        statuses: [SUBMISSION_STATUS_SUBMITTED, SUBMISSION_STATUS_ACCEPTED],
      })
      .andWhere('log.meter_reading_end IS NOT NULL');
    if (excludeRecordId) {
      qb.andWhere('log.id != :excludeId', { excludeId: excludeRecordId });
    }
    return qb;
  }

  async resolveBulkMeterVolumes(options: {
    waterSystemId: string;
    logDate: Date;
    pumpStartTime?: string | null;
    pumpEndTime: string;
    repo?: Repository<WaterEnergyLoggingDaily>;
    meterReadingEnd?: number | null;
    meterReadingStart?: number | null;
    legacyTotalWaterPumped?: number | null;
    excludeRecordId?: string | null;
  }): Promise<{
    meter_reading_start: number;
    meter_reading_end: number;
    total_water_pumped: number;
  }> {
    let endReading = options.meterReadingEnd;
    if (endReading == null && options.legacyTotalWaterPumped != null) {
      endReading = options.legacyTotalWaterPumped;
    }
    if (endReading == null) {
      throw new Error(
        'meter_reading_end is required (cumulative bulk-meter reading at pump stop)',
      );
    }

    const { previousEnd, nextEnd } = await this.getMeterNeighbours(
      options.waterSystemId,
      options,
      options.excludeRecordId,
      options.repo,
    );

    // With a previous reading it is always the start: a start value sent by the
    // client may be left over from before the log was sent back.
    let base: number;
    if (previousEnd != null) {
      base = previousEnd;
    } else if (options.meterReadingStart != null) {
      base = Number(options.meterReadingStart);
    } else {
      throw new Error(
        'meter_reading_start is required for the first bulk-meter log on this system',
      );
    }

    const endVal = Number(endReading);
    if (endVal <= base) {
      throw new MeterReadingOrderError(endVal, base);
    }
    if (nextEnd != null && endVal >= nextEnd) {
      throw new MeterReadingOrderError(endVal, nextEnd, 'next');
    }

    return {
      meter_reading_start: base,
      meter_reading_end: endVal,
      total_water_pumped: endVal - base,
    };
  }

  async applyBulkMeterFields(options: {
    record: WaterEnergyLoggingDaily;
    waterSystemId: string;
    noBulkMeterInstalled: boolean;
    repo?: Repository<WaterEnergyLoggingDaily>;
    meterReadingEnd?: number | null;
    meterReadingStart?: number | null;
    legacyTotalWaterPumped?: number | null;
    excludeRecordId?: string | null;
  }): Promise<void> {
    const { record } = options;
    if (options.noBulkMeterInstalled) {
      record.meterReadingStart = null;
      record.meterReadingEnd = null;
      record.totalWaterPumped = null;
      return;
    }
    if (!record.logDate || !record.pumpEndTime) {
      throw new Error(
        'log_date and pump_end_time are required to compute meter volume',
      );
    }
    const resolved = await this.resolveBulkMeterVolumes({
      waterSystemId: options.waterSystemId,
      logDate: record.logDate,
      pumpStartTime: record.pumpStartTime,
      pumpEndTime: record.pumpEndTime,
      repo: options.repo,
      meterReadingEnd: options.meterReadingEnd,
      meterReadingStart: options.meterReadingStart,
      legacyTotalWaterPumped: options.legacyTotalWaterPumped,
      excludeRecordId: options.excludeRecordId,
    });
    record.meterReadingStart = resolved.meter_reading_start;
    record.meterReadingEnd = resolved.meter_reading_end;
    record.totalWaterPumped = resolved.total_water_pumped;
  }

  aggregateMonthlyEffectiveVolumes(
    logs: WaterEnergyLoggingDaily[],
  ): Record<string, number> {
    const bySystem = new Map<string, WaterEnergyLoggingDaily[]>();
    for (const log of logs) {
      const sid = String(log.waterSystemId);
      if (!bySystem.has(sid)) {
        bySystem.set(sid, []);
      }
      bySystem.get(sid)!.push(log);
    }

    const monthly: Record<string, number> = {};
    for (const systemLogs of bySystem.values()) {
      const volumes = this.computeIntervalVolumes(systemLogs);
      for (const log of systemLogs) {
        const vol = volumes[String(log.id)];
        if (vol != null && log.logDate) {
          const year = getCalendarYear(log.logDate);
          const month = getCalendarMonth(log.logDate);
          if (year == null || month == null) {
            continue;
          }
          const key = `${year}-${month}`;
          monthly[key] = (monthly[key] ?? 0) + vol;
        }
      }
    }
    return monthly;
  }

  aggregateSystemEffectiveVolumesInRange(
    logs: WaterEnergyLoggingDaily[],
    options?: { startDate?: string | null; endDateExclusive?: string | null },
  ): Record<string, number> {
    const bySystem = new Map<string, WaterEnergyLoggingDaily[]>();
    for (const log of logs) {
      const sid = String(log.waterSystemId);
      if (!bySystem.has(sid)) {
        bySystem.set(sid, []);
      }
      bySystem.get(sid)!.push(log);
    }

    const totals: Record<string, number> = {};
    for (const [sid, systemLogs] of bySystem) {
      const volumes = this.computeIntervalVolumes(systemLogs);
      let total = 0;
      for (const log of systemLogs) {
        if (!this.logInDateRange(log, options)) {
          continue;
        }
        const vol = volumes[String(log.id)];
        if (vol != null) {
          total += vol;
        }
      }
      totals[sid] = total;
    }
    return totals;
  }

  aggregateSystemMeterSnapshotsInRange(
    logs: WaterEnergyLoggingDaily[],
    options?: { startDate?: string | null; endDateExclusive?: string | null },
  ): Record<
    string,
    {
      latest_meter_reading_end: number | null;
      period_meter_net_m3: number | null;
    }
  > {
    const bySystem = new Map<string, WaterEnergyLoggingDaily[]>();
    for (const log of logs) {
      const sid = String(log.waterSystemId);
      if (!bySystem.has(sid)) {
        bySystem.set(sid, []);
      }
      bySystem.get(sid)!.push(log);
    }

    const snapshots: Record<
      string,
      {
        latest_meter_reading_end: number | null;
        period_meter_net_m3: number | null;
      }
    > = {};

    for (const [sid, systemLogs] of bySystem) {
      const inRange = this.sortWaterLogs(systemLogs).filter((log) =>
        this.logInDateRange(log, options),
      );
      if (!inRange.length) {
        snapshots[sid] = {
          latest_meter_reading_end: null,
          period_meter_net_m3: null,
        };
        continue;
      }
      const firstLog = inRange[0];
      const lastLog = inRange[inRange.length - 1];
      const latestEnd = this.readingEndValue(lastLog);

      let firstBaseline: number | null = null;
      if (firstLog.meterReadingStart != null) {
        firstBaseline = Number(firstLog.meterReadingStart);
      } else if (firstLog.meterReadingEnd != null) {
        firstBaseline = Number(firstLog.meterReadingEnd);
      }

      let periodNet: number | null = null;
      if (
        latestEnd != null &&
        firstBaseline != null &&
        latestEnd > firstBaseline
      ) {
        periodNet = latestEnd - firstBaseline;
      }

      snapshots[sid] = {
        latest_meter_reading_end: latestEnd,
        period_meter_net_m3: periodNet,
      };
    }
    return snapshots;
  }

  private logInDateRange(
    log: WaterEnergyLoggingDaily,
    options?: {
      startDate?: Date | string | null;
      endDateExclusive?: Date | string | null;
    },
  ): boolean {
    if (!log.logDate) {
      return false;
    }
    const logTime = log.logDate.getTime();
    if (options?.startDate) {
      const start =
        options.startDate instanceof Date
          ? options.startDate.getTime()
          : new Date(options.startDate).getTime();
      if (logTime < start) {
        return false;
      }
    }
    if (options?.endDateExclusive) {
      const end =
        options.endDateExclusive instanceof Date
          ? options.endDateExclusive.getTime()
          : new Date(options.endDateExclusive).getTime();
      if (logTime >= end) {
        return false;
      }
    }
    return true;
  }
}
