import type {
  WaterEstimateInput,
  WaterSystemDetailRow,
  WaterTotalIssue,
} from "./executiveAnalysisTypes";

/**
 * Water volumes per source. The API assigns every log to exactly one source:
 * bulk meter (at/after the site's bulk cutover) or hourly estimate (before it,
 * or always when there is no bulk meter). Helpers read the per-source values
 * the API returns — never the `bulk_meter_installed` flag alone, which says
 * nothing about which dates were metered.
 */

const num = (v: unknown): number | null => {
  const n = v == null ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};

export type WaterSourceFilter = "all" | "bulk" | "hourly";

export function hasMeterData(row: WaterSystemDetailRow): boolean {
  return Number(row.bulk_logs_count ?? 0) > 0 || num(row.total_water_pumped_m3) != null;
}

export function hasHourlyData(row: WaterSystemDetailRow): boolean {
  return Number(row.hourly_logs_count ?? 0) > 0 || num(row.estimated_water_m3) != null;
}

export function waterVolumeBasisLabel(
  row: WaterSystemDetailRow,
): "Bulk meter" | "Estimated (pump hours)" | "Mixed" {
  if (row.volume_basis === "mixed") return "Mixed";
  if (row.volume_basis === "bulk_meter") return "Bulk meter";
  if (row.volume_basis === "estimated") return "Estimated (pump hours)";
  return hasMeterData(row) ? "Bulk meter" : "Estimated (pump hours)";
}

/** Every source combined (meter era + estimate era). */
export function calculatedTotalM3(row: WaterSystemDetailRow): number | null {
  const c = num(row.calculated_total_m3);
  if (c != null) return c;
  const m = meterTotalM3(row);
  const e = estimatedTotalM3(row);
  return m == null && e == null ? null : (m ?? 0) + (e ?? 0);
}

export function calculatedAvgDailyM3(row: WaterSystemDetailRow): number | null {
  const c = num(row.calculated_avg_daily_m3);
  if (c != null) return c;
  const t = calculatedTotalM3(row);
  return t != null && row.days_logged ? t / row.days_logged : null;
}

export function calculatedAvgHourlyM3(row: WaterSystemDetailRow): number | null {
  const c = num(row.calculated_avg_hourly_m3);
  if (c != null) return c;
  const t = calculatedTotalM3(row);
  return t != null && row.total_pump_hours_h ? t / row.total_pump_hours_h : null;
}

/** Hourly estimate (η × flow × runtime) for the estimate-era logs only. */
export function estimatedTotalM3(row: WaterSystemDetailRow): number | null {
  return num(row.estimated_water_m3);
}

export function estimatedAvgDailyM3(row: WaterSystemDetailRow): number | null {
  const a = num(row.estimated_avg_daily_m3);
  if (a != null) return a;
  const t = estimatedTotalM3(row);
  const d = Number(row.hourly_days_logged ?? 0);
  return t != null && d > 0 ? t / d : null;
}

export function estimatedAvgHourlyM3(row: WaterSystemDetailRow): number | null {
  const a = num(row.estimated_avg_hourly_m3);
  if (a != null) return a;
  const t = estimatedTotalM3(row);
  const h = Number(row.hourly_pump_hours_h ?? 0);
  return t != null && h > 0 ? t / h : null;
}

/** Bulk meter — sum of metered interval volumes in the meter era. */
export function meterTotalM3(row: WaterSystemDetailRow): number | null {
  return num(row.total_water_pumped_m3);
}

export function meterAvgDailyM3(row: WaterSystemDetailRow): number | null {
  const a = num(row.avg_m3_per_day_logged);
  if (a != null) return a;
  const t = meterTotalM3(row);
  const d = Number(row.bulk_days_logged ?? 0);
  return t != null && d > 0 ? t / d : null;
}

export function meterAvgHourlyM3(row: WaterSystemDetailRow): number | null {
  const a = num(row.avg_m3_per_hour);
  if (a != null) return a;
  const t = meterTotalM3(row);
  const h = Number(row.bulk_pump_hours_h ?? 0);
  return t != null && h > 0 ? t / h : null;
}

const INPUT_LABEL: Record<WaterEstimateInput, string> = {
  design_fill_time: "design fill time",
  actual_fill_time: "actual fill time",
  flow_rate: "pump flow rate",
};

function joinWords(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function logsAndHours(logs: number, hours: number): string {
  const h = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(hours);
  return `${logs} ${logs === 1 ? "log" : "logs"} (${h} h)`;
}

/**
 * Reasons the total leaves out logged pumping, limited to the sources the
 * current view shows (bulk view: meter only; hourly view: estimate only).
 */
export function waterTotalIssues(
  row: WaterSystemDetailRow,
  source: WaterSourceFilter = "all",
): WaterTotalIssue[] {
  let issues: WaterTotalIssue[] = row.total_issues ?? [];
  // Older API without total_issues: rebuild the estimate issue from the flag.
  if (!row.total_issues && row.estimate_inputs_missing) {
    issues = [
      {
        code: "estimate_inputs_missing",
        missing: row.estimate_missing_inputs ?? [],
        logs: Number(row.hourly_logs_count ?? 0),
        hours: Number(row.hourly_pump_hours_h ?? 0),
      },
    ];
  }
  if (source === "bulk")
    return issues.filter((i) => i.code !== "estimate_inputs_missing");
  if (source === "hourly")
    return issues.filter((i) => i.code === "estimate_inputs_missing");
  return issues;
}

export function isWaterTotalIncomplete(
  row: WaterSystemDetailRow,
  source: WaterSourceFilter = "all",
): boolean {
  return waterTotalIssues(row, source).length > 0;
}

/** Plain-words explanation of one issue, for tooltips and the export. */
export function describeWaterTotalIssue(
  issue: WaterTotalIssue,
  row: WaterSystemDetailRow,
): string {
  const what = logsAndHours(issue.logs, issue.hours);
  if (issue.code === "estimate_inputs_missing") {
    const fields = issue.missing.length
      ? joinWords(issue.missing.map((m) => INPUT_LABEL[m]))
      : "fill times or pump flow rate";
    const when = row.bulk_meter_since ? " before the bulk meter start" : "";
    return `${what}${when} not counted: the site has no ${fields}`;
  }
  if (issue.code === "meter_reading_missing") {
    return `${what} after the bulk meter start not counted: no meter reading`;
  }
  return `${what} not counted: meter reading is not above the previous one, or has no earlier reading to compare with`;
}

export function waterTotalIssuesText(
  row: WaterSystemDetailRow,
  source: WaterSourceFilter = "all",
): string {
  return waterTotalIssues(row, source)
    .map((i) => describeWaterTotalIssue(i, row))
    .join("; ");
}

/** Short label for the estimate cell, naming what the site is missing. */
export function estimateMissingLabel(row: WaterSystemDetailRow): string {
  const missing = row.estimate_missing_inputs ?? [];
  const fill =
    missing.includes("design_fill_time") || missing.includes("actual_fill_time");
  const flow = missing.includes("flow_rate");
  if (fill && flow) return "Needs fill times and flow rate";
  if (flow) return "Needs flow rate";
  return "Needs fill times";
}
