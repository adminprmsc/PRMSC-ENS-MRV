/**
 * Tubewell operator (USER) endpoints:
 * - `POST /operator/water-supply-data` (`save_water_supply_data`): JSON must include non-empty `data[]`;
 *   each item has `tehsil`, `village`, `settlement`, `monthlyData[]` with `month`, optional `day` (calendar day),
 *   `total_water_pumped`, and `pump_start_time` / `pump_end_time` (server derives `pump_operating_hours`);
 *   top-level `year`, `status`, optional `image_url` / `image_path`. Empty `data` → 400 "No data provided".
 * - `POST /operator/upload` (`upload_image`): multipart `file` + `record_type=water`. Returns `image_url` / `path`.
 * - `GET /operator/water-systems` assigned systems.
 * - `GET /operator/my-submissions` and `GET /operator/tubewell/submission/<id>`.
 */
import { getPakistanDay, getPakistanMonth, getPakistanYear } from '../utils/pakistanTime';
import { apiClient } from './client';
import type { AnyRecord } from './types';
import type { EvidenceAsset, WaterLogInput } from '../types/operator';
import type { AuthUser } from '../types/auth';
import { STORAGE_KEYS } from '../storage/keys';
import { getJson } from '../storage/jsonStorage';

type SubmitOptions = {
  idempotencyKey?: string;
  /** Public URL from `/operator/upload`, applied as `image_url` / `image_path` on the save body (same as web). */
  imageUrl?: string;
};

function isSupplyPostBody(p: unknown): p is AnyRecord {
  return (
    p != null && typeof p === 'object' && Array.isArray((p as AnyRecord).data)
  );
}

/** Matches `WaterSupplyDataForm` payload: `{ data: [{ tehsil, village, settlement, monthlyData }], year, status }`. */
function safeInt(n: unknown, fallback: number): number {
  const v = Number(n);
  return Number.isFinite(v) ? Math.trunc(v) : fallback;
}

function buildWaterSupplyBody(
  input: WaterLogInput,
  opts: { status?: 'draft' | 'submitted'; imageUrl?: string },
): AnyRecord {
  const status = opts.status ?? 'submitted';
  const meterEnd =
    input.meterReadingEnd != null && Number.isFinite(Number(input.meterReadingEnd))
      ? Number(input.meterReadingEnd)
      : input.totalWaterPumping != null &&
          Number.isFinite(Number(input.totalWaterPumping))
        ? Number(input.totalWaterPumping)
        : null;
  const meterStart =
    input.meterReadingStart != null &&
    Number.isFinite(Number(input.meterReadingStart))
      ? Number(input.meterReadingStart)
      : null;
  const hasTimes =
    typeof input.pumpStartTime === 'string' &&
    input.pumpStartTime.trim() &&
    typeof input.pumpEndTime === 'string' &&
    input.pumpEndTime.trim();

  const monthRow: AnyRecord = {
    month: safeInt(input.month, getPakistanMonth()),
    day: safeInt(input.day, getPakistanDay()),
    meter_reading_end: meterEnd,
  };
  if (meterStart != null) {
    monthRow.meter_reading_start = meterStart;
  }
  if (hasTimes) {
    monthRow.pump_start_time = input.pumpStartTime!.trim();
    monthRow.pump_end_time = input.pumpEndTime!.trim();
  }

  const row: AnyRecord = {
    tehsil: String(input.tehsil ?? '').trim(),
    village: String(input.village ?? '').trim(),
    settlement: String(input.settlement ?? '').trim(),
    monthlyData: [monthRow],
  };
  if (input.systemId != null && String(input.systemId).trim()) {
    row.system_id = String(input.systemId).trim();
  }

  const body: AnyRecord = {
    data: [row],
    year: safeInt(input.year, getPakistanYear()),
    status,
  };
  if (opts.imageUrl) {
    body.image_url = opts.imageUrl;
    body.image_path = opts.imageUrl;
  }
  return body;
}

function idempotencyHeaders(idempotencyKey?: string) {
  if (!idempotencyKey) return undefined;
  return {
    'Idempotency-Key': idempotencyKey,
    'X-Idempotency-Key': idempotencyKey,
  };
}

export async function getWaterSystems() {
  const res = await apiClient.get('operator/water-systems');
  const raw = res.data as unknown[];

  // Extra safety: only expose systems assigned to this USER.
  const user = await getJson<AuthUser>(STORAGE_KEYS.user);
  const ids = Array.isArray(user?.water_system_ids)
    ? user!.water_system_ids.map(String).filter(Boolean)
    : [];
  if (ids.length === 0) return raw;
  const allowed = new Set(ids);

  return raw.filter(row => {
    if (!row || typeof row !== 'object') return false;
    const id = (row as Record<string, unknown>).id;
    return id != null && allowed.has(String(id));
  });
}

/** Fetches PDF bytes; use `react-native-share` or file save in UI if needed. */
export async function downloadWaterReportPDF(
  systemId: string | number,
  year: string | number,
) {
  const res = await apiClient.get(
    `operator/water-report-pdf/${systemId}/${year}`,
    {
      responseType: 'arraybuffer',
    },
  );
  return res.data as ArrayBuffer;
}

export async function getMySubmissions(status?: string) {
  const params = status ? `?status=${encodeURIComponent(status)}` : '';
  const res = await apiClient.get(`operator/my-submissions${params}`);
  return res.data as { submissions?: Array<Record<string, unknown>> };
}

/** Full submission + record_data + audit_trail (tubewell operator’s own submission). */
export async function getSubmissionDetail(submissionId: string) {
  const res = await apiClient.get(
    `operator/tubewell/submission/${encodeURIComponent(submissionId)}`,
  );
  return res.data as {
    submission?: Record<string, unknown>;
    record_data?: Record<string, unknown>;
    audit_trail?: Array<Record<string, unknown>>;
  };
}

export async function getWaterSupplyData(filters: {
  tehsil?: string;
  village?: string;
  settlement?: string;
  year?: number | string;
  systemId?: string | number;
}): Promise<unknown[]> {
  const params = new URLSearchParams();
  if (filters.systemId != null) {
    params.set('system_id', String(filters.systemId));
  } else {
    if (!filters.tehsil || !filters.village) {
      throw new Error('tehsil and village are required when systemId is omitted');
    }
    params.set('tehsil', filters.tehsil);
    params.set('village', filters.village);
    params.set('settlement', filters.settlement ?? '');
  }
  if (filters.year != null) {
    params.set('year', String(filters.year));
  }
  const res = await apiClient.get(`operator/water-supply-data?${params.toString()}`);
  return (res.data as unknown[]) ?? [];
}

export async function saveWaterSupplyData(
  payload: WaterLogInput | AnyRecord,
  options?: SubmitOptions,
) {
  let body: AnyRecord;
  if (isSupplyPostBody(payload)) {
    body = { ...payload };
    if (options?.imageUrl) {
      body.image_url = options.imageUrl;
      body.image_path = options.imageUrl;
    }
  } else {
    body = buildWaterSupplyBody(payload as WaterLogInput, {
      status: 'submitted',
      imageUrl: options?.imageUrl,
    });
  }
  const res = await apiClient.post('operator/water-supply-data', body, {
    headers: idempotencyHeaders(options?.idempotencyKey),
  });
  return res.data as Record<string, unknown>;
}

type SaveDraftResult = {
  message?: string;
  ids?: string[];
  record_ids?: string[];
};

export async function getMySignature(): Promise<{
  signature_svg?: string | null;
}> {
  const res = await apiClient.get('/operator/signature');
  return res.data as { signature_svg?: string | null };
}

export async function saveMySignature(signatureSvg: string) {
  const res = await apiClient.put('/operator/signature', {
    signature_svg: signatureSvg,
  });
  return res.data as Record<string, unknown>;
}

export async function deleteMySignature() {
  const res = await apiClient.delete('/operator/signature');
  return res.data as Record<string, unknown>;
}

export type WaterDraftSummary = {
  id: string;
  system_id?: string;
  tehsil?: string;
  village?: string;
  year?: number | null;
  month?: number | null;
  day?: number | null;
  bulk_meter_image_url?: string | null;
  status?: string;
  created_at?: string | null;
};

export type WaterDraftDetail = {
  id: string;
  water_system_id?: string;
  bulk_meter_installed?: boolean | null;
  year?: number | null;
  month?: number | null;
  day?: number | null;
  pump_start_time?: string | null;
  pump_end_time?: string | null;
  pump_operating_hours?: number | null;
  meter_reading_start?: number | null;
  meter_reading_end?: number | null;
  total_water_pumped?: number | null;
  bulk_meter_image_url?: string | null;
  status?: string;
  tehsil?: string | null;
  village?: string | null;
  settlement?: string | null;
};

export type WaterMeterContext = {
  bulk_meter_installed?: boolean;
  /** When false, log date is before bulk-meter readings — pump times only (OHR-style backfill). */
  requires_bulk_meter_log?: boolean;
  /** Reading of the log just before this date and time. */
  previous_meter_reading_end?: number | null;
  /** Reading of the log just after it; this log must stay below. */
  next_meter_reading_end?: number | null;
  has_submitted_meter_end?: boolean;
  /** Largest plausible rise since the previous reading; ask to confirm above it. */
  max_expected_increase_m3?: number | null;
  is_first_bulk_meter_log?: boolean;
  prior_log_count?: number;
  water_system_id?: string;
};

export async function getWaterMeterContext(filters: {
  tehsil?: string;
  village?: string;
  settlement?: string;
  systemId?: string | number;
  logDate?: string;
  pumpStartTime?: string;
  pumpEndTime?: string;
  excludeRecordId?: string;
}): Promise<WaterMeterContext> {
  const params = new URLSearchParams();
  if (filters.systemId != null) {
    params.set('system_id', String(filters.systemId));
  } else {
    if (filters.tehsil) params.set('tehsil', filters.tehsil);
    if (filters.village) params.set('village', filters.village);
    if (filters.settlement) params.set('settlement', filters.settlement);
  }
  if (filters.logDate) params.set('log_date', filters.logDate);
  if (filters.pumpStartTime) params.set('pump_start_time', filters.pumpStartTime);
  if (filters.pumpEndTime) params.set('pump_end_time', filters.pumpEndTime);
  if (filters.excludeRecordId) {
    params.set('exclude_record_id', filters.excludeRecordId);
  }
  const res = await apiClient.get(`operator/water-meter-context?${params.toString()}`);
  return res.data as WaterMeterContext;
}

export async function getWaterDrafts(): Promise<WaterDraftSummary[]> {
  const res = await apiClient.get('operator/water-data/drafts');
  const raw = res.data as { drafts?: unknown[] };
  return (raw?.drafts as WaterDraftSummary[]) ?? [];
}

export async function getWaterDraftById(
  recordId: string,
): Promise<WaterDraftDetail> {
  const res = await apiClient.get(
    `operator/water-data/draft/${encodeURIComponent(recordId)}`,
  );
  return res.data as WaterDraftDetail;
}

export async function submitWaterDraftById(recordId: string) {
  const res = await apiClient.post(
    `operator/water-data/draft/${encodeURIComponent(recordId)}/submit`,
  );
  return res.data as Record<string, unknown>;
}

export async function updateWaterDraftById(
  recordId: string,
  input: WaterLogInput,
) {
  const body: AnyRecord = {
    year: safeInt(input.year, getPakistanYear()),
    month: safeInt(input.month, getPakistanMonth()),
    day: safeInt(input.day, getPakistanDay()),
    meter_reading_end:
      input.meterReadingEnd != null &&
      Number.isFinite(Number(input.meterReadingEnd))
        ? Number(input.meterReadingEnd)
        : input.totalWaterPumping != null &&
            Number.isFinite(Number(input.totalWaterPumping))
          ? Number(input.totalWaterPumping)
          : null,
  };
  if (
    input.meterReadingStart != null &&
    Number.isFinite(Number(input.meterReadingStart))
  ) {
    body.meter_reading_start = Number(input.meterReadingStart);
  }
  if (typeof input.pumpStartTime === 'string' && input.pumpStartTime.trim()) {
    body.pump_start_time = input.pumpStartTime.trim();
  }
  if (typeof input.pumpEndTime === 'string' && input.pumpEndTime.trim()) {
    body.pump_end_time = input.pumpEndTime.trim();
  }
  const res = await apiClient.put(
    `operator/water-data/draft/${encodeURIComponent(recordId)}`,
    body,
  );
  return res.data as Record<string, unknown>;
}

export async function deleteWaterDraftById(recordId: string) {
  const res = await apiClient.delete(
    `operator/water-data/draft/${encodeURIComponent(recordId)}`,
  );
  return res.data as Record<string, unknown>;
}

export async function saveWaterSupplyDraft(
  input: WaterLogInput,
  options?: SubmitOptions,
) {
  const body = buildWaterSupplyBody(input, {
    status: 'draft',
    imageUrl: options?.imageUrl,
  });
  const res = await apiClient.post('operator/water-supply-data', body, {
    headers: idempotencyHeaders(options?.idempotencyKey),
  });
  return res.data as SaveDraftResult;
}

/** Upload first, then pass returned URL as `imageUrl` on `save*SupplyData` (matches web `WaterSupplyDataForm`). */
export async function uploadEvidenceFile(
  recordType: 'water',
  asset: EvidenceAsset,
  recordId?: string,
): Promise<Record<string, unknown>> {
  const formData = new FormData();
  formData.append('record_type', recordType);
  if (recordId?.trim()) {
    formData.append('record_id', recordId.trim());
  }
  formData.append('file', {
    uri: asset.uri,
    name: asset.fileName || `${recordType}-evidence.jpg`,
    type: asset.type || 'image/jpeg',
  } as unknown as Blob);

  const res = await apiClient.post('operator/upload', formData, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  return res.data as Record<string, unknown>;
}
