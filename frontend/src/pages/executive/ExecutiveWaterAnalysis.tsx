import { useCallback, useMemo } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { ChevronRight, Droplets } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";
import DataGrid from "@/components/DataGrid";
import { PageHeader, PageShell } from "@/components/layout";
import { Alert, AlertDescription } from "@/components/ui/alert";
import DataGridSkeleton from "@/components/DataGridSkeleton";
import { hqRoutes } from "@/constants/routes";
import { getApiErrorMessage } from "@/lib/api-error";
import ExecutiveScopeFiltersCard from "./ExecutiveScopeFiltersCard";
import { useWaterAnalysisColumns } from "./executiveAnalysisColumns";
import type { WaterSystemDetailRow } from "./executiveAnalysisTypes";
import { useExecutiveScopeFilters } from "./useExecutiveScopeFilters";
import { HQ_NEW_TAB_LINK_PROPS, withHqReturnPath } from "@/lib/hqDetailLink";
import { useExecutiveWaterSystemsDetail } from "./useExecutiveAnalysisQueries";
import {
  executivePeriodExportSlug,
  executivePeriodLabel,
  withPeriodQuery,
} from "./executivePeriodFilters";
import AggregatedTotalsCard, {
  type AggregatedTotal,
} from "./AggregatedTotalsCard";
import {
  estimatedTotalM3,
  isWaterTotalIncomplete,
  hasHourlyData,
  hasMeterData,
  meterTotalM3,
  type WaterSourceFilter,
} from "./waterAnalysisVolume";
import { cn } from "@/lib/utils";

const SOURCE_OPTIONS: Array<{
  value: WaterSourceFilter;
  label: string;
  hint: string;
}> = [
  { value: "all", label: "All sources", hint: "Bulk meter + pump-hours estimate" },
  { value: "bulk", label: "Bulk meter only", hint: "Meter readings from each site's bulk cutover" },
  { value: "hourly", label: "Estimate only", hint: "η × flow × pump hours before the cutover / without a meter" },
];

type ReviewScope = "accepted" | "all";

const REVIEW_OPTIONS: Array<{ value: ReviewScope; label: string; hint: string }> = [
  {
    value: "accepted",
    label: "Accepted only",
    hint: "Only logs a tehsil manager has reviewed and accepted",
  },
  {
    value: "all",
    label: "Include pending review",
    hint: "Accepted logs plus logs still waiting for review (rejected logs never count)",
  },
];

function SegmentedChoice<T extends string>({
  label,
  hint,
  value,
  options,
  onChange,
}: {
  label: string;
  hint: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (next: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <p className="text-sm font-semibold">{label}</p>
        <p className="text-xs text-muted-foreground">{hint}</p>
      </div>
      <div
        className="grid shrink-0 overflow-hidden rounded-lg border"
        style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "px-3 py-2 text-xs font-medium transition-colors sm:text-sm [&:not(:first-child)]:border-l",
              value === o.value
                ? "bg-primary text-primary-foreground"
                : "bg-background hover:bg-muted",
            )}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const ExecutiveWaterAnalysis = () => {
  const scope = useExecutiveScopeFilters();
  const location = useLocation();

  // Data source / review views — kept in the URL so links/exports are reproducible.
  const [searchParams, setSearchParams] = useSearchParams();
  const review: ReviewScope =
    searchParams.get("review") === "all" ? "all" : "accepted";
  const setReview = (next: ReviewScope) =>
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === "accepted") p.delete("review");
        else p.set("review", next);
        return p;
      },
      { replace: true },
    );

  const detailFilters = useMemo(
    () =>
      review === "all" ? { ...scope.apiFilters, review: "all" } : scope.apiFilters,
    [scope.apiFilters, review],
  );

  const {
    data: allRows = [],
    isLoading,
    error,
  } = useExecutiveWaterSystemsDetail(detailFilters, scope.allowedTehsils);

  const rawSource = searchParams.get("source");
  const source: WaterSourceFilter =
    rawSource === "bulk" || rawSource === "hourly" ? rawSource : "all";
  const setSource = (next: WaterSourceFilter) =>
    setSearchParams(
      (prev) => {
        const p = new URLSearchParams(prev);
        if (next === "all") p.delete("source");
        else p.set("source", next);
        return p;
      },
      { replace: true },
    );

  // Bulk-only / estimate-only views list just the sites with that data.
  const rows = useMemo(
    () =>
      source === "bulk"
        ? allRows.filter(hasMeterData)
        : source === "hourly"
          ? allRows.filter(hasHourlyData)
          : allRows,
    [allRows, source],
  );

  const baseColumns = useWaterAnalysisColumns(rows, source);

  const columns = useMemo<Array<ColumnDef<WaterSystemDetailRow>>>(
    () => [
      ...baseColumns,
      {
        id: "actions",
        header: "Actions",
        meta: { filterVariant: "none" },
        cell: ({ row }) => {
          const systemId = row.original.water_system_id;
          const navState = {
            from: location.pathname + location.search,
            metrics: row.original,
          };

          const explorePath = withPeriodQuery(
            hqRoutes.waterSystem(systemId),
            scope.activeFilters,
          );
          return (
            <Link
              to={withHqReturnPath(
                review === "all"
                  ? `${explorePath}${explorePath.includes("?") ? "&" : "?"}logs=all`
                  : explorePath,
                location.pathname + location.search,
              )}
              state={navState}
              {...HQ_NEW_TAB_LINK_PROPS}
              className="inline-flex items-center gap-1 rounded-md border border-input bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
            >
              Explore
              <ChevronRight className="size-3.5" />
            </Link>
          );
        },
      },
    ],
    [baseColumns, scope.activeFilters, location.pathname, location.search, review],
  );

  const aggregatedTotals = useMemo<AggregatedTotal[]>(() => {
    let bulk = 0;
    let calculated = 0;
    let bulkShort = 0;
    let calcShort = 0;
    let anyShort = 0;
    for (const row of rows) {
      bulk += meterTotalM3(row) ?? 0;
      calculated += estimatedTotalM3(row) ?? 0;
      if (isWaterTotalIncomplete(row, "bulk")) bulkShort += 1;
      if (isWaterTotalIncomplete(row, "hourly")) calcShort += 1;
      if (isWaterTotalIncomplete(row, "all")) anyShort += 1;
    }
    // Totals only add what could be counted: say so when sites leave some out.
    const shortNote = (n: number) =>
      n > 0
        ? ` Incomplete: ${n} ${n === 1 ? "site leaves" : "sites leave"} out some pumping — filter "Total status" to see which.`
        : "";
    const bulkTotal: AggregatedTotal = {
      label: "Total water supply (bulk meter)",
      value: bulk,
      unit: "m³",
      hint: `Metered intervals from each site's bulk cutover onward.${shortNote(bulkShort)}`,
    };
    const calcTotal: AggregatedTotal = {
      label: "Total calculated water supply (pump hours)",
      value: calculated,
      unit: "m³",
      hint: `η × pump flow rate × pump hours — sites without a bulk meter, and days before a site's bulk cutover.${shortNote(calcShort)}`,
    };
    if (source === "bulk") return [{ ...bulkTotal, emphasis: true }];
    if (source === "hourly") return [{ ...calcTotal, emphasis: true }];
    return [
      bulkTotal,
      calcTotal,
      {
        label: "Total aggregated water supply",
        value: bulk + calculated,
        unit: "m³",
        hint: `Bulk meter + calculated. Each log uses one source, so no date is counted twice.${shortNote(anyShort)}`,
        emphasis: true,
      },
    ];
  }, [rows, source]);

  const sourceSlug =
    (source === "all" ? "" : `-${source === "bulk" ? "bulk-meter" : "estimate"}-only`) +
    (review === "all" ? "-incl-pending" : "-accepted");

  const getRowId = useCallback(
    (row: WaterSystemDetailRow) => row.water_system_id,
    [],
  );

  const errorMessage = error
    ? getApiErrorMessage(error, "Failed to load water system analysis")
    : "";

  return (
    <PageShell>
      <PageHeader
        icon={<Droplets className="text-blue-600" />}
        title="Water analysis"
        description="Without bulk meter: calculated m³ (η × flow × runtime). With bulk meter: pumped m³ from logged meter intervals."
      />

      <ExecutiveScopeFiltersCard
        dataKind="water"
        filters={scope.filters}
        activeScopeLabel={scope.activeScopeLabel}
        tehsilOptions={scope.tehsilOptions}
        villageOptions={scope.villageOptions}
        settlementOptions={scope.settlementOptions}
        villageEnabled={scope.villageEnabled}
        settlementEnabled={scope.settlementEnabled}
        locationMeta={scope.locationMeta}
        locationsLoading={scope.catalogLoading}
        onUpdate={scope.updateFilter}
        onUpdateMany={scope.updateFilters}
        onApply={scope.applyFilters}
      />

      <div className="flex flex-col gap-3 rounded-xl border border-border/70 bg-card p-3 shadow-sm">
        <SegmentedChoice
          label="Review status"
          hint={`${REVIEW_OPTIONS.find((o) => o.value === review)?.hint}.`}
          value={review}
          options={REVIEW_OPTIONS}
          onChange={setReview}
        />
        <div className="border-t border-border/60" />
        <SegmentedChoice
          label="Data source"
          hint={`${SOURCE_OPTIONS.find((o) => o.value === source)?.hint}. The table, totals and Excel export follow both choices.`}
          value={source}
          options={SOURCE_OPTIONS}
          onChange={setSource}
        />
      </div>

      {isLoading ? (
        <DataGridSkeleton rows={10} columns={12} />
      ) : errorMessage ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage}</AlertDescription>
        </Alert>
      ) : (
        <>
          <AggregatedTotalsCard
            title="Aggregated water supply"
            exportTitle="Water analysis — aggregated totals"
            exportFileName={`water-aggregated${sourceSlug}-${executivePeriodExportSlug(scope.activeFilters)}-${scope.activeFilters.tehsil}`}
            scopeLabel={`${scope.activeScopeLabel} · ${review === "all" ? "accepted + pending review" : "accepted logs only"}`}
            periodLabel={executivePeriodLabel(scope.activeFilters)}
            siteCount={rows.length}
            totals={aggregatedTotals}
          />
          <DataGrid
            key={`${source}-${review}`}
            title="Sites"
            rows={rows}
            columns={columns}
            exportFileName={`water-systems${sourceSlug}-${executivePeriodExportSlug(scope.activeFilters)}-${scope.activeFilters.tehsil}`}
            getRowId={getRowId}
            initialPageSize={25}
          />
        </>
      )}
    </PageShell>
  );
};

export default ExecutiveWaterAnalysis;
