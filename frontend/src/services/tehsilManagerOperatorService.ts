/**
 * API calls for the tehsil manager operator portal and shared `/operator/*` + `/dashboard/*` resources.
 */
import api from "../api/api";
import { buildQueryString, type AnyRecord, type QueryFilters } from "./types";
import type {
  SolarMonthlyYearPayload,
  WaterDailyRangePayload,
} from "../pages/tehsil/logging/loggingComplianceTypes";

export const createWaterSystem = async (formData: AnyRecord) => {
  const response = await api.post("/operator/water-system", formData);
  return response.data;
};

export const updateWaterSystem = async (
  systemId: string | number,
  formData: AnyRecord,
) => {
  const response = await api.put(`/operator/water-system/${systemId}`, formData);
  return response.data;
};

export const getWaterSystem = async (systemId: string | number) => {
  const response = await api.get(`/operator/water-system/${systemId}`);
  return response.data;
};

export const getWaterSystemCalibrationCertificate = async (
  systemId: string | number,
) => {
  const response = await api.get(
    `/operator/water-system/${systemId}/calibration-certificate`,
  );
  return response.data;
};

export const putWaterSystemCalibrationCertificate = async (
  systemId: string | number,
  payload: AnyRecord,
) => {
  const response = await api.put(
    `/operator/water-system/${systemId}/calibration-certificate`,
    payload,
  );
  return response.data;
};

export const getActiveWaterSystemCalibrationCertificates = async () => {
  const response = await api.get(
    "/operator/water-system-calibration-certificates/active",
  );
  return response.data;
};

export const getWaterSystemConfig = async (
  tehsil: string,
  village: string,
  settlement: string,
) => {
  const params = new URLSearchParams({ tehsil, village, settlement }).toString();
  const response = await api.get(`/operator/water-system-config?${params}`);
  return response.data;
};

export const getWaterSystems = async (filters: QueryFilters = {}) => {
  const response = await api.get(`/operator/water-systems${buildQueryString(filters)}`);
  return response.data;
};

export const getSolarSystemConfig = async (
  tehsil: string,
  village: string,
  settlement: string,
) => {
  const params = new URLSearchParams({ tehsil, village, settlement }).toString();
  const response = await api.get(`/operator/solar-system-config?${params}`);
  return response.data;
};

export const createSolarSystem = async (formData: AnyRecord) => {
  const response = await api.post("/operator/solar-system", formData);
  return response.data;
};

export const getSolarSystem = async (systemId: string | number) => {
  const response = await api.get(`/operator/solar-system/${systemId}`);
  return response.data;
};

export const updateSolarSystem = async (
  systemId: string | number,
  formData: AnyRecord,
) => {
  const response = await api.put(`/operator/solar-system/${systemId}`, formData);
  return response.data;
};

export const submitSolarMonthlyData = async (formData: AnyRecord) => {
  const response = await api.post("/operator/solar-data", formData);
  return response.data;
};

/**
 * Upload meter/bill evidence. If `recordId` is omitted, the file is stored and `image_url`
 * is returned — pass that URL into save payloads (e.g. solar-supply-data).
 */
export const uploadImage = async (
  file: File,
  recordType: string,
  recordId?: string | number | null,
) => {
  const formData = new FormData();
  formData.append("file", file);
  if (recordId != null && String(recordId).trim() !== "") {
    formData.append("record_id", String(recordId));
  }
  formData.append("record_type", recordType);
  const response = await api.post("/operator/upload", formData, {
    headers: { "Content-Type": "multipart/form-data" },
  });
  return response.data as AnyRecord;
};

export const getMySubmissions = async (status?: string) => {
  const params = status ? `?status=${encodeURIComponent(status)}` : "";
  const response = await api.get(`/operator/my-submissions${params}`);
  return response.data;
};

/** Years that have logged water / solar data in scope (desc). */
export const getDashboardDataYears = async (filters: QueryFilters = {}) => {
  const response = await api.get<{
    years: number[];
    water_years: number[];
    solar_years: number[];
  }>(`/dashboard/data-years${buildQueryString(filters)}`);
  return response.data;
};

export const getDashboardProgramSummary = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/program-summary${buildQueryString(filters)}`,
  );
  return response.data;
};

/** Bulk-meter water: monthly sums of daily `total_water_pumped` (all rows except rejected). */
export const getDashboardWaterSupplied = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/water-supplied${buildQueryString(filters)}`,
  );
  return response.data;
};

/** Monthly sum of daily `pump_operating_hours` for all water systems (all rows except rejected). */
export const getDashboardPumpHours = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/pump-hours${buildQueryString(filters)}`,
  );
  return response.data;
};

export const getDashboardSolarGeneration = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/solar-generation${buildQueryString(filters)}`,
  );
  return response.data;
};

export const getDashboardGridImport = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/grid-import${buildQueryString(filters)}`,
  );
  return response.data;
};

export const getDashboardWaterSystemsDetail = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/water-systems-detail${buildQueryString(filters)}`,
  );
  return response.data;
};

export const getDashboardSolarSystemsDetail = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/dashboard/solar-systems-detail${buildQueryString(filters)}`,
  );
  return response.data;
};

/** Last-3-days anomaly scan for water logging (scoped server-side by role + tehsils). */
export const getWaterAnomalies = async (filters: QueryFilters = {}) => {
  const response = await api.get(`/operator/water-anomalies${buildQueryString(filters)}`);
  return response.data;
};

export const deleteWaterSystem = async (
  systemId: string | number,
  reason: string,
) => {
  const response = await api.delete(`/operator/water-system/${systemId}`, {
    data: { reason },
  });
  return response.data;
};

export const deleteSolarSystem = async (
  systemId: string | number,
  reason: string,
) => {
  const response = await api.delete(`/operator/solar-system/${systemId}`, {
    data: { reason },
  });
  return response.data;
};

export type SiteDeleteRequestRow = {
  id: string;
  resource_type: "water" | "solar" | string;
  resource_id: string;
  tehsil: string;
  village?: string | null;
  settlement?: string | null;
  unique_identifier: string;
  status: string;
  requested_by: string;
  requested_at?: string | null;
  request_reason?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  review_remarks?: string | null;
};

export const listSiteDeleteRequests = async (status = "pending") => {
  const response = await api.get(
    `/operator/site-delete-requests${buildQueryString({ status })}`,
  );
  return response.data as { requests: SiteDeleteRequestRow[] };
};

export const approveSiteDeleteRequest = async (
  requestId: string,
  remarks?: string,
) => {
  const response = await api.post(
    `/operator/site-delete-requests/${encodeURIComponent(requestId)}/approve`,
    remarks ? { remarks } : {},
  );
  return response.data;
};

export const rejectSiteDeleteRequest = async (
  requestId: string,
  remarks?: string,
) => {
  const response = await api.post(
    `/operator/site-delete-requests/${encodeURIComponent(requestId)}/reject`,
    remarks ? { remarks } : {},
  );
  return response.data;
};

export const cancelSiteDeleteRequest = async (requestId: string) => {
  const response = await api.post(
    `/operator/site-delete-requests/${encodeURIComponent(requestId)}/cancel`,
  );
  return response.data;
};

export const getSolarSystems = async (filters: QueryFilters = {}) => {
  const response = await api.get(`/operator/solar-systems${buildQueryString(filters)}`);
  return response.data;
};

/** Tehsil manager: daily water log + monthly solar log compliance for assigned tehsils. */
export const getLoggingCompliance = async (params: QueryFilters = {}) => {
  const response = await api.get(
    `/operator/logging-compliance${buildQueryString(params)}`,
  );
  return response.data;
};

/** One water system: daily log status for each day in [date_from, date_to]. */
export const getWaterDailyLoggingRange = async (params: {
  water_system_id: string;
  date_from: string;
  date_to: string;
}) => {
  const response = await api.get(
    `/operator/logging-compliance/water-daily-range${buildQueryString({
      water_system_id: params.water_system_id,
      date_from: params.date_from,
      date_to: params.date_to,
    })}`,
  );
  return response.data as WaterDailyRangePayload;
};

/** One solar site: monthly log status for months 1–12 in the given year. */
export const getSolarMonthlyYearRange = async (params: {
  solar_system_id: string;
  year: number;
}) => {
  const response = await api.get(
    `/operator/logging-compliance/solar-monthly-year${buildQueryString({
      solar_system_id: params.solar_system_id,
      year: params.year,
    })}`,
  );
  return response.data as SolarMonthlyYearPayload;
};

/** Tehsil manager: list tubewell operators and water-system assignments in scope. */
export const getWaterOperatorAssignments = async () => {
  const response = await api.get("/operator/water-operator-assignments");
  return response.data;
};

/** Tehsil manager: replace one operator's assignments within tehsil scope (`[]` revokes all in scope). */
export const replaceWaterOperatorAssignments = async (
  operatorId: string,
  waterSystemIds: string[],
) => {
  const response = await api.put(
    `/operator/water-operator-assignments/${encodeURIComponent(operatorId)}`,
    { water_system_ids: waterSystemIds },
  );
  return response.data;
};

export const getSolarSupplyData = async (filters: QueryFilters = {}) => {
  const response = await api.get(
    `/operator/solar-supply-data${buildQueryString(filters)}`,
  );
  return response.data;
};

/** Bulk: all monthly logs for every accessible solar site for a given year (single request). */
/** `year` null = every year (the API omits the filter). */
export const getSolarMonthlyLogsBulk = async (year: number | null) => {
  const response = await api.get<{
    records: import("../types/api").SolarMonthlyLogTableRow[];
    sites: unknown[];
  }>(
    `/operator/solar-monthly-logs-bulk${buildQueryString(year == null ? {} : { year: String(year) })}`,
  );
  return response.data;
};

export const saveSolarSupplyData = async (payload: AnyRecord) => {
  const response = await api.post("/operator/solar-supply-data", payload);
  return response.data;
};

export const getSolarSupplyRecord = async (recordId: string | number) => {
  const response = await api.get(`/operator/solar-supply-data/record/${recordId}`);
  return response.data;
};

export const updateSolarSupplyRecord = async (
  recordId: string | number,
  payload: AnyRecord,
) => {
  const response = await api.put(
    `/operator/solar-supply-data/record/${recordId}`,
    payload,
  );
  return response.data;
};

export const deleteSolarSupplyRecord = async (recordId: string | number) => {
  const response = await api.delete(`/operator/solar-supply-data/record/${recordId}`);
  return response.data;
};

/** Tehsil manager (ADMIN): water submission verification queue (tubewell operator daily logs). */
export const getWaterVerificationQueue = async () => {
  const response = await api.get("/operator/verification/pending");
  return response.data;
};

export const getWaterSubmissionDetailForTehsilManager = async (
  submissionId: string | number,
) => {
  const response = await api.get(
    `/operator/tehsil-manager/submission/${encodeURIComponent(String(submissionId))}`,
  );
  return response.data;
};

export const acceptWaterSubmission = async (
  submissionId: string | number,
  payload: AnyRecord = {},
) => {
  const response = await api.post(
    `/operator/verification/${encodeURIComponent(String(submissionId))}/verify`,
    payload,
  );
  return response.data;
};

export const rejectWaterSubmission = async (
  submissionId: string | number,
  payload: AnyRecord,
) => {
  const response = await api.post(
    `/operator/verification/${encodeURIComponent(String(submissionId))}/reject`,
    payload,
  );
  return response.data;
};

export const revertWaterSubmission = async (
  submissionId: string | number,
  payload: AnyRecord = {},
) => {
  const response = await api.post(
    `/operator/verification/${encodeURIComponent(String(submissionId))}/revert`,
    payload,
  );
  return response.data;
};

// ── Manager Operations overrides on approved entries ─────────────────────────

export type EntryChangeLogRow = {
  id: string;
  entry_type: "water_log" | "solar_log";
  entry_id: string;
  action: "reject" | "delete";
  reason: string;
  previous_status: string | null;
  new_status: string | null;
  performed_by: string | null;
  performed_by_name: string | null;
  performed_by_role: string;
  system_id: string | null;
  system_uid: string | null;
  tehsil: string;
  village: string | null;
  settlement: string | null;
  /** Water: YYYY-MM-DD log day. Solar: YYYY-MM billing month. */
  entry_period: string | null;
  submission_id: string | null;
  snapshot: Record<string, unknown> | null;
  created_at: string | null;
};

export type EntryChangeLogFilters = {
  entry_type?: "water_log" | "solar_log";
  action?: "reject" | "delete";
  entry_id?: string;
  tehsil?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
};

export const listEntryChangeLogs = async (filters: EntryChangeLogFilters = {}) => {
  const clean: QueryFilters = {};
  for (const [k, v] of Object.entries(filters)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") clean[k] = v;
  }
  const response = await api.get(
    `/operator/manager-ops/change-logs${buildQueryString(clean)}`,
  );
  return response.data as {
    change_logs: EntryChangeLogRow[];
    total?: number;
    limit?: number;
    offset?: number;
  };
};

export const managerOpsRejectWaterLog = async (recordId: string, reason: string) => {
  const response = await api.post(
    `/operator/manager-ops/water-logs/${encodeURIComponent(recordId)}/reject`,
    { reason },
  );
  return response.data as { message: string; change_log: EntryChangeLogRow };
};

export const managerOpsDeleteWaterLog = async (recordId: string, reason: string) => {
  const response = await api.post(
    `/operator/manager-ops/water-logs/${encodeURIComponent(recordId)}/delete`,
    { reason },
  );
  return response.data as { message: string; change_log: EntryChangeLogRow };
};

export const managerOpsDeleteSolarLog = async (recordId: string, reason: string) => {
  const response = await api.post(
    `/operator/manager-ops/solar-logs/${encodeURIComponent(recordId)}/delete`,
    { reason },
  );
  return response.data as { message: string; change_log: EntryChangeLogRow };
};
