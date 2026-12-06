import { useState, useEffect, useMemo, useRef, useCallback, type ReactNode } from "react";
import {
  useNavigate,
  useSearchParams,
  useParams,
  useLocation,
} from "react-router-dom";
import { tehsilRoutes } from "../../../constants/routes";
import { useTehsilManagerOperatorApi } from "../../../hooks";
import { useAuth } from "../../../contexts/AuthContext";
import Toast from "../../../components/Toast";
import { PageHeader, PageShell } from "../../../components/layout";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "../../../components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../components/ui/select";
import { Input } from "../../../components/ui/input";
import { Textarea } from "../../../components/ui/textarea";
import { Separator } from "../../../components/ui/separator";
import { getApiErrorMessage } from "../../../lib/api-error";
import { cn } from "../../../lib/utils";
import {
  Sun,
  ArrowLeft,
  Send,
  MapPin,
  Camera,
  CheckCircle2,
  Zap,
  AlertCircle,
  Loader2,
  Calendar,
  Trash2,
  ExternalLink,
} from "lucide-react";
import {
  formatPakistanDateTime,
  getPakistanMonth,
  getPakistanYear,
  nowIsoTimestamp,
} from "../../../utils/pakistanTime";
import { useLocationCatalog } from "../../../hooks/useLocationCatalog";
import {
  MeterPhaseSelector,
  PreGreenConsumptionFields,
} from "../../../components/solar/MeterPhaseFields";
import {
  SOLAR_LOG_MIN_YEAR,
  formatYearMonth,
  isFutureMonth,
  kwhError,
  phaseWindow,
  type MeterPhase,
} from "../../../lib/solarMeterPhase";

type RegisteredSolarSystem = {
  id: string | number;
  tehsil: string;
  village: string;
  settlement?: string | undefined;
  site_type?: string | null;
  solar_panel_capacity?: number | null;
  /** YYYY-MM-DD; decides which months are "before green meter". */
  green_meter_connection_date?: string | null;
  /** false = no green meter yet → "before green meter" logs only. */
  has_green_meter?: boolean;
};

function FormField({
  label,
  description,
  children,
  className,
}: {
  label: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Field className={className}>
      <FieldLabel>{label}</FieldLabel>
      {children}
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}

const inputClass = "h-10 bg-background w-full";

function formatSiteLabel(s: RegisteredSolarSystem): string {
  const parts = [s.village];
  if (s.settlement?.trim()) parts.push(s.settlement.trim());
  const siteType = s.site_type?.trim();
  if (siteType) parts.push(siteType);
  const loc = parts.join(" · ");
  const cap =
    s.solar_panel_capacity != null &&
    !Number.isNaN(Number(s.solar_panel_capacity))
      ? ` · ${s.solar_panel_capacity} kWp`
      : "";
  return `${loc}${cap}`;
}

type ToastType = "success" | "error";

type SolarSupplyRow = {
  id?: string;
  month: number;
  meter_phase?: MeterPhase | null;
  units_consumed_peak?: string | number | null;
  units_consumed_off_peak?: string | number | null;
  tou_required?: boolean | null;
  export_off_peak?: string | number | null;
  export_peak?: string | number | null;
  import_off_peak?: string | number | null;
  import_peak?: string | number | null;
  net_off_peak?: string | number | null;
  net_peak?: string | number | null;
  export_total?: string | number | null;
  import_total?: string | number | null;
  net_total?: string | number | null;
  remarks?: string | null;
  electricity_bill_image_url?: string | null;
  updated_at?: string | null;
};

const MONTHS = [
  { name: "January", num: 1 },
  { name: "February", num: 2 },
  { name: "March", num: 3 },
  { name: "April", num: 4 },
  { name: "May", num: 5 },
  { name: "June", num: 6 },
  { name: "July", num: 7 },
  { name: "August", num: 8 },
  { name: "September", num: 9 },
  { name: "October", num: 10 },
  { name: "November", num: 11 },
  { name: "December", num: 12 },
];

const currentMonth = getPakistanMonth();
const currentYear = getPakistanYear();

const SolarSupplyDataForm = () => {
  const { user } = useAuth();
  const { matchTehsil, tehsils: catalogTehsils } = useLocationCatalog();
  const {
    getSolarSupplyData,
    saveSolarSupplyData,
    getSolarSystems,
    uploadImage,
    getSolarSupplyRecord,
    updateSolarSupplyRecord,
    deleteSolarSupplyRecord,
  } = useTehsilManagerOperatorApi();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { recordId: recordIdFromPath } = useParams<{ recordId?: string }>();
  /** Dedicated route: only POST new rows; never pre-fill or PUT an existing monthly log. */
  const isAddOnlyRoute =
    location.pathname === "/tehsil/solar-energy-data/add" ||
    location.pathname.endsWith("/solar-energy-data/add");
  const navigateBack = useCallback(() => {
    const from = (location.state as { from?: string } | null)?.from;
    if (typeof from === "string" && from.trim()) {
      navigate(from, { replace: true });
      return;
    }
    navigate(-1);
  }, [location.state, navigate]);
  const systemIdParam = searchParams.get("system");
  /** Path `/tehsil/solar-energy-data/:recordId` or legacy `?record=` */
  const recordIdParam = recordIdFromPath ?? searchParams.get("record");
  const isDedicatedRecordEdit = Boolean(recordIdFromPath);

  const [registeredSystems, setRegisteredSystems] = useState<
    RegisteredSolarSystem[]
  >([]);
  const [selectedSystemId, setSelectedSystemId] = useState<string>("");
  const [siteSearch, setSiteSearch] = useState("");
  const [year, setYear] = useState(currentYear);
  const [month, setMonth] = useState(currentMonth);
  const [exportOffPeak, setExportOffPeak] = useState("");
  const [exportPeak, setExportPeak] = useState("");
  const [importOffPeak, setImportOffPeak] = useState("");
  const [importPeak, setImportPeak] = useState("");
  const [netOffPeak, setNetOffPeak] = useState("");
  const [netPeak, setNetPeak] = useState("");
  const [exportTotal, setExportTotal] = useState("");
  const [importTotal, setImportTotal] = useState("");
  const [netTotal, setNetTotal] = useState("");
  const [touRequired, setTouRequired] = useState<"yes" | "no">("yes");
  const [meterPhase, setMeterPhase] = useState<MeterPhase>("green");
  const [consumedPeak, setConsumedPeak] = useState("");
  const [consumedOffPeak, setConsumedOffPeak] = useState("");
  const [remarks, setRemarks] = useState("");
  const [attachment, setAttachment] = useState<File | null>(null);
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null);
  const [existingEvidenceUrl, setExistingEvidenceUrl] = useState<string | null>(
    null,
  );
  const [recordUpdatedAt, setRecordUpdatedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingSystems, setLoadingSystems] = useState(true);
  /** When path has `:recordId`, site/period come from GET record (no list dependency). */
  const [pinnedSystemFromRecord, setPinnedSystemFromRecord] =
    useState<RegisteredSolarSystem | null>(null);
  const [recordLoadError, setRecordLoadError] = useState<string | null>(null);
  const [loadingDedicatedRecord, setLoadingDedicatedRecord] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: ToastType }>({
    message: "",
    type: "success",
  });

  const skipNextPrefillRef = useRef(false);
  const recordDeepLinkHandledRef = useRef(false);
  /** Add-only flow: preloaded monthly list for (system, year) to block duplicates. */
  const [existingMonthlyByMonth, setExistingMonthlyByMonth] = useState<
    Record<number, string>
  >({});
  const [loadingExistingForAdd, setLoadingExistingForAdd] = useState(false);

  const tehsilSelectOptions = useMemo(() => {
    const fromUser = (user?.tehsils ?? [])
      .map(matchTehsil)
      .filter((x): x is string => Boolean(x));
    const unique = [...new Set(fromUser)];
    if (unique.length > 0) return unique;
    return catalogTehsils;
  }, [user?.tehsils, matchTehsil, catalogTehsils]);

  const hasResolvedProfileTehsils = useMemo(() => {
    const fromUser = (user?.tehsils ?? [])
      .map(matchTehsil)
      .filter((x): x is string => Boolean(x));
    return new Set(fromUser).size > 0;
  }, [user?.tehsils, matchTehsil]);

  const tehsilSelectLocked = tehsilSelectOptions.length === 1;

  const scopedRegisteredSystems = useMemo(() => {
    if (!hasResolvedProfileTehsils) return registeredSystems;
    const allowed = new Set(tehsilSelectOptions);
    return registeredSystems.filter((s) => {
      const c = matchTehsil(s.tehsil);
      return c !== null && allowed.has(c);
    });
  }, [registeredSystems, hasResolvedProfileTehsils, tehsilSelectOptions]);

  const tehsilScopeLabel = hasResolvedProfileTehsils
    ? tehsilSelectOptions.length === 1
      ? tehsilSelectOptions[0]
      : tehsilSelectOptions.join(" · ")
    : null;

  const singleSiteLocked = scopedRegisteredSystems.length === 1;

  useEffect(() => {
    if (isDedicatedRecordEdit || systemIdParam) return;
    if (scopedRegisteredSystems.length !== 1) return;
    const id = String(scopedRegisteredSystems[0]?.id ?? "");
    if (!id) return;
    setSelectedSystemId((prev) => (prev === id ? prev : id));
  }, [scopedRegisteredSystems, isDedicatedRecordEdit, systemIdParam]);

  const selectedSystem = useMemo(() => {
    const fromList = scopedRegisteredSystems.find(
      (s) => String(s.id) === selectedSystemId,
    );
    if (fromList) return fromList;
    if (
      pinnedSystemFromRecord &&
      String(pinnedSystemFromRecord.id) === selectedSystemId
    ) {
      return pinnedSystemFromRecord;
    }
    return null;
  }, [scopedRegisteredSystems, selectedSystemId, pinnedSystemFromRecord]);

  const filteredScopedSystems = useMemo(() => {
    const query = siteSearch.trim().toLowerCase();
    const base = !query
      ? scopedRegisteredSystems
      : scopedRegisteredSystems.filter((s) => {
          const label = formatSiteLabel(s).toLowerCase();
          const tehsil = String(matchTehsil(s.tehsil) ?? s.tehsil).toLowerCase();
          return label.includes(query) || tehsil.includes(query);
        });
    // Keep the selected site visible so SelectValue does not fall back to raw UUID.
    if (
      selectedSystemId &&
      !base.some((s) => String(s.id) === selectedSystemId)
    ) {
      const selected = scopedRegisteredSystems.find(
        (s) => String(s.id) === selectedSystemId,
      );
      if (selected) return [selected, ...base];
    }
    return base;
  }, [scopedRegisteredSystems, siteSearch, selectedSystemId, matchTehsil]);

  const noSitesInScope =
    !isDedicatedRecordEdit && scopedRegisteredSystems.length === 0;

  /** Add-only route: load existing months once per (site, year). */
  useEffect(() => {
    if (!isAddOnlyRoute) return;
    if (!selectedSystem) {
      setExistingMonthlyByMonth({});
      return;
    }
    let cancelled = false;
    (async () => {
      setLoadingExistingForAdd(true);
      try {
        const data = (await getSolarSupplyData({
          solar_system_id: String(selectedSystem.id),
          year,
        })) as SolarSupplyRow[];
        if (cancelled) return;
        const map: Record<number, string> = {};
        for (const row of Array.isArray(data) ? data : []) {
          const m = Number(row.month);
          const id = row.id ? String(row.id) : "";
          if (m >= 1 && m <= 12 && id) map[m] = id;
        }
        setExistingMonthlyByMonth(map);
      } catch {
        // If list load fails, do not block add — server will still validate.
        if (!cancelled) setExistingMonthlyByMonth({});
      } finally {
        if (!cancelled) setLoadingExistingForAdd(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isAddOnlyRoute, selectedSystem, year, getSolarSupplyData]);

  const existingRecordIdForMonth = isAddOnlyRoute
    ? (existingMonthlyByMonth[month] ?? null)
    : null;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadingSystems(true);
        const systems = await getSolarSystems({});
        if (!cancelled)
          setRegisteredSystems(systems as RegisteredSolarSystem[]);
      } catch (err: unknown) {
        if (!cancelled)
          setToast({
            message: getApiErrorMessage(err, "Failed to load solar sites"),
            type: "error",
          });
      } finally {
        if (!cancelled) setLoadingSystems(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getSolarSystems]);

  useEffect(() => {
    if (!systemIdParam || scopedRegisteredSystems.length === 0) return;
    const found = scopedRegisteredSystems.some(
      (s) => String(s.id) === systemIdParam,
    );
    if (found) setSelectedSystemId(systemIdParam);
  }, [systemIdParam, scopedRegisteredSystems]);

  useEffect(() => {
    if (!recordIdFromPath) {
      setPinnedSystemFromRecord(null);
      setRecordLoadError(null);
      recordDeepLinkHandledRef.current = false;
    }
  }, [recordIdFromPath]);

  const applyRecordPayload = useCallback(
    (
      rec: {
        id?: string;
        solar_system_id?: string;
        year?: number;
        month?: number;
        meter_phase?: MeterPhase | null;
        units_consumed_peak?: number | string | null;
        units_consumed_off_peak?: number | string | null;
        tou_required?: boolean | null;
        export_off_peak?: number | string | null;
        export_peak?: number | string | null;
        import_off_peak?: number | string | null;
        import_peak?: number | string | null;
        net_off_peak?: number | string | null;
        net_peak?: number | string | null;
        export_total?: number | string | null;
        import_total?: number | string | null;
        net_total?: number | string | null;
        remarks?: string | null;
        electricity_bill_image_url?: string | null;
        updated_at?: string | null;
      },
      recordKey: string,
    ) => {
      recordDeepLinkHandledRef.current = true;
      skipNextPrefillRef.current = true;
      setSelectedSystemId(String(rec.solar_system_id));
      if (rec.year != null) setYear(rec.year);
      if (rec.month != null) setMonth(rec.month);
      setEditingRecordId(String(rec.id ?? recordKey));
      setExistingEvidenceUrl(
        rec.electricity_bill_image_url?.trim()
          ? String(rec.electricity_bill_image_url)
          : null,
      );
      setRecordUpdatedAt(rec.updated_at ?? null);
      const requiresTou =
        rec.tou_required != null
          ? Boolean(rec.tou_required)
          : [rec.export_peak, rec.import_peak, rec.net_peak].some(
              (v) => v != null && String(v).trim() !== "",
            );
      setTouRequired(requiresTou ? "yes" : "no");
      setMeterPhase(rec.meter_phase === "pre_green" ? "pre_green" : "green");
      setConsumedPeak(
        rec.units_consumed_peak != null ? String(rec.units_consumed_peak) : "",
      );
      setConsumedOffPeak(
        rec.units_consumed_off_peak != null
          ? String(rec.units_consumed_off_peak)
          : "",
      );
      setExportOffPeak(
        rec.export_off_peak != null && String(rec.export_off_peak) !== ""
          ? String(rec.export_off_peak)
          : "",
      );
      setExportPeak(
        rec.export_peak != null && String(rec.export_peak) !== ""
          ? String(rec.export_peak)
          : "",
      );
      setImportOffPeak(
        rec.import_off_peak != null && String(rec.import_off_peak) !== ""
          ? String(rec.import_off_peak)
          : "",
      );
      setImportPeak(
        rec.import_peak != null && String(rec.import_peak) !== ""
          ? String(rec.import_peak)
          : "",
      );
      setNetOffPeak(
        rec.net_off_peak != null && String(rec.net_off_peak) !== ""
          ? String(rec.net_off_peak)
          : "",
      );
      setNetPeak(
        rec.net_peak != null && String(rec.net_peak) !== ""
          ? String(rec.net_peak)
          : "",
      );
      setExportTotal(
        rec.export_total != null && String(rec.export_total) !== ""
          ? String(rec.export_total)
          : rec.export_off_peak != null && String(rec.export_off_peak) !== ""
            ? String(rec.export_off_peak)
            : "",
      );
      setImportTotal(
        rec.import_total != null && String(rec.import_total) !== ""
          ? String(rec.import_total)
          : rec.import_off_peak != null && String(rec.import_off_peak) !== ""
            ? String(rec.import_off_peak)
            : "",
      );
      setNetTotal(
        rec.net_total != null && String(rec.net_total) !== ""
          ? String(rec.net_total)
          : rec.net_off_peak != null && String(rec.net_off_peak) !== ""
            ? String(rec.net_off_peak)
            : "",
      );
      setRemarks(rec.remarks?.trim() ? String(rec.remarks) : "");
      setAttachment(null);
    },
    [],
  );

  /** `/tehsil/solar-energy-data/:recordId` — load by id without waiting for sites list. */
  useEffect(() => {
    if (!recordIdFromPath) return;
    let cancelled = false;
    setRecordLoadError(null);
    setPinnedSystemFromRecord(null);
    (async () => {
      setLoadingDedicatedRecord(true);
      try {
        const rec = (await getSolarSupplyRecord(recordIdFromPath)) as {
          id?: string;
          solar_system_id?: string;
          tehsil?: string;
          village?: string;
          settlement?: string;
          green_meter_connection_date?: string | null;
          has_green_meter?: boolean;
          year?: number;
          month?: number;
          export_off_peak?: number | string | null;
          export_peak?: number | string | null;
          import_off_peak?: number | string | null;
          import_peak?: number | string | null;
          net_off_peak?: number | string | null;
          net_peak?: number | string | null;
          remarks?: string | null;
          electricity_bill_image_url?: string | null;
          updated_at?: string | null;
        };
        if (!rec || cancelled) return;

        if (hasResolvedProfileTehsils) {
          const c = matchTehsil(String(rec.tehsil ?? ""));
          const allowed = new Set(tehsilSelectOptions);
          if (!c || !allowed.has(c)) {
            setRecordLoadError("This record belongs to another tehsil.");
            setPinnedSystemFromRecord(null);
            return;
          }
        }

        setPinnedSystemFromRecord({
          id: String(rec.solar_system_id),
          tehsil: String(rec.tehsil ?? ""),
          village: String(rec.village ?? ""),
          settlement: (rec.settlement ?? "").trim() || undefined,
          solar_panel_capacity: null,
          green_meter_connection_date: rec.green_meter_connection_date ?? null,
          has_green_meter: rec.has_green_meter !== false,
        });
        applyRecordPayload(rec, recordIdFromPath);
      } catch (e: unknown) {
        if (!cancelled)
          setRecordLoadError(
            getApiErrorMessage(e, "Failed to load monthly record"),
          );
      } finally {
        if (!cancelled) setLoadingDedicatedRecord(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    recordIdFromPath,
    getSolarSupplyRecord,
    hasResolvedProfileTehsils,
    tehsilSelectOptions,
    applyRecordPayload,
  ]);

  /** `?record=` deep link — needs sites list to resolve the solar system row. */
  useEffect(() => {
    if (recordIdFromPath) return;
    if (!recordIdParam || registeredSystems.length === 0) return;
    if (recordDeepLinkHandledRef.current) return;
    let cancelled = false;

    (async () => {
      try {
        const rec = (await getSolarSupplyRecord(recordIdParam)) as {
          id?: string;
          solar_system_id?: string;
          year?: number;
          month?: number;
          export_off_peak?: number | string | null;
          export_peak?: number | string | null;
          import_off_peak?: number | string | null;
          import_peak?: number | string | null;
          net_off_peak?: number | string | null;
          net_peak?: number | string | null;
          remarks?: string | null;
          electricity_bill_image_url?: string | null;
          updated_at?: string | null;
        };
        if (!rec || cancelled) return;

        const sys = registeredSystems.find(
          (s) => String(s.id) === String(rec.solar_system_id),
        );
        if (!sys) {
          setToast({
            message: "Solar site for this record was not found in your list.",
            type: "error",
          });
          return;
        }

        if (hasResolvedProfileTehsils) {
          const c = matchTehsil(sys.tehsil);
          const allowed = new Set(tehsilSelectOptions);
          if (!c || !allowed.has(c)) {
            setToast({
              message: "This record belongs to another tehsil.",
              type: "error",
            });
            return;
          }
        }

        applyRecordPayload(rec, recordIdParam);
      } catch (e: unknown) {
        if (!cancelled)
          setToast({
            message: getApiErrorMessage(e, "Failed to load monthly record"),
            type: "error",
          });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    recordIdFromPath,
    recordIdParam,
    registeredSystems,
    getSolarSupplyRecord,
    hasResolvedProfileTehsils,
    tehsilSelectOptions,
    applyRecordPayload,
  ]);

  useEffect(() => {
    if (recordIdFromPath) return;
    if (isAddOnlyRoute) return;
    if (!selectedSystem) return;
    if (skipNextPrefillRef.current) {
      skipNextPrefillRef.current = false;
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const data = (await getSolarSupplyData({
          solar_system_id: String(selectedSystem.id),
          year,
        })) as SolarSupplyRow[];
        if (cancelled) return;
        const row = data.find((d) => d.month === month);
        if (row) {
          setEditingRecordId(row.id ? String(row.id) : null);
          setExistingEvidenceUrl(
            row.electricity_bill_image_url?.trim()
              ? String(row.electricity_bill_image_url)
              : null,
          );
          setRecordUpdatedAt(row.updated_at ?? null);
          const requiresTou =
            row.tou_required != null
              ? Boolean(row.tou_required)
              : [row.export_peak, row.import_peak, row.net_peak].some(
                  (v) => v != null && String(v).trim() !== "",
                );
          setTouRequired(requiresTou ? "yes" : "no");
          setMeterPhase(row.meter_phase === "pre_green" ? "pre_green" : "green");
          setConsumedPeak(
            row.units_consumed_peak != null ? String(row.units_consumed_peak) : "",
          );
          setConsumedOffPeak(
            row.units_consumed_off_peak != null
              ? String(row.units_consumed_off_peak)
              : "",
          );
          setExportOffPeak(
            row.export_off_peak != null && String(row.export_off_peak) !== ""
              ? String(row.export_off_peak)
              : "",
          );
          setExportPeak(
            row.export_peak != null && String(row.export_peak) !== ""
              ? String(row.export_peak)
              : "",
          );
          setImportOffPeak(
            row.import_off_peak != null && String(row.import_off_peak) !== ""
              ? String(row.import_off_peak)
              : "",
          );
          setImportPeak(
            row.import_peak != null && String(row.import_peak) !== ""
              ? String(row.import_peak)
              : "",
          );
          setNetOffPeak(
            row.net_off_peak != null && String(row.net_off_peak) !== ""
              ? String(row.net_off_peak)
              : "",
          );
          setNetPeak(
            row.net_peak != null && String(row.net_peak) !== ""
              ? String(row.net_peak)
              : "",
          );
          setExportTotal(
            row.export_total != null && String(row.export_total) !== ""
              ? String(row.export_total)
              : row.export_off_peak != null && String(row.export_off_peak) !== ""
                ? String(row.export_off_peak)
                : "",
          );
          setImportTotal(
            row.import_total != null && String(row.import_total) !== ""
              ? String(row.import_total)
              : row.import_off_peak != null && String(row.import_off_peak) !== ""
                ? String(row.import_off_peak)
                : "",
          );
          setNetTotal(
            row.net_total != null && String(row.net_total) !== ""
              ? String(row.net_total)
              : row.net_off_peak != null && String(row.net_off_peak) !== ""
                ? String(row.net_off_peak)
                : "",
          );
          setRemarks(row.remarks?.trim() ? String(row.remarks) : "");
        } else {
          setEditingRecordId(null);
          setExistingEvidenceUrl(null);
          setRecordUpdatedAt(null);
          setTouRequired("yes");
          setConsumedPeak("");
          setConsumedOffPeak("");
          setExportOffPeak("");
          setExportPeak("");
          setImportOffPeak("");
          setImportPeak("");
          setNetOffPeak("");
          setNetPeak("");
          setExportTotal("");
          setImportTotal("");
          setNetTotal("");
          setRemarks("");
        }
        setAttachment(null);
      } catch {
        /* keep current fields */
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    recordIdFromPath,
    isAddOnlyRoute,
    selectedSystem,
    selectedSystemId,
    year,
    month,
    getSolarSupplyData,
  ]);

  const applyRowFromList = async () => {
    if (!selectedSystem) return;
    try {
      const data = (await getSolarSupplyData({
        solar_system_id: String(selectedSystem.id),
        year,
      })) as SolarSupplyRow[];
      const row = data.find((d) => d.month === month);
      if (row) {
        setEditingRecordId(row.id ? String(row.id) : null);
        setExistingEvidenceUrl(
          row.electricity_bill_image_url?.trim()
            ? String(row.electricity_bill_image_url)
            : null,
        );
        setRecordUpdatedAt(row.updated_at ?? null);
      }
    } catch {
      /* ignore */
    }
  };

  /** Which log types this site + month allows (green meter date rules). */
  const phaseWin = useMemo(
    () =>
      phaseWindow(
        selectedSystem?.green_meter_connection_date ?? null,
        { year, month },
        { hasGreenMeter: selectedSystem?.has_green_meter },
      ),
    [
      selectedSystem?.green_meter_connection_date,
      selectedSystem?.has_green_meter,
      year,
      month,
    ],
  );
  // Keep the selected type valid when the site or period changes.
  useEffect(() => {
    if (!phaseWin.allowed.includes(meterPhase)) {
      setMeterPhase(phaseWin.defaultPhase);
    }
  }, [phaseWin, meterPhase]);
  // Fresh (unsaved) month: start on the type the dates suggest.
  useEffect(() => {
    if (!editingRecordId) setMeterPhase(phaseWin.defaultPhase);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phaseWin.defaultPhase, selectedSystemId, year, month]);

  /** Energy fields for the API, shaped by log type. */
  const energyPayload = (): Record<string, unknown> =>
    meterPhase === "pre_green"
      ? {
          meter_phase: "pre_green",
          units_consumed_peak: consumedPeak,
          units_consumed_off_peak: consumedOffPeak,
        }
      : {
          meter_phase: "green",
          tou_required: touRequired === "yes",
          export_off_peak: touRequired === "yes" ? exportOffPeak : null,
          export_peak: touRequired === "yes" ? exportPeak : null,
          import_off_peak: touRequired === "yes" ? importOffPeak : null,
          import_peak: touRequired === "yes" ? importPeak : null,
          net_off_peak: touRequired === "yes" ? netOffPeak : null,
          net_peak: touRequired === "yes" ? netPeak : null,
          export_total: touRequired === "no" ? exportTotal : null,
          import_total: touRequired === "no" ? importTotal : null,
          net_total: touRequired === "no" ? netTotal : null,
        };

  const save = async () => {
    if (!selectedSystem) {
      setToast({ message: "Select a solar site.", type: "error" });
      return;
    }
    if (isAddOnlyRoute && existingRecordIdForMonth) {
      setToast({
        message:
          "A monthly log already exists for this site, year, and month. Open it from Solar Monthly Logging to edit.",
        type: "error",
      });
      return;
    }
    if (isFutureMonth({ year, month })) {
      setToast({
        message: `${formatYearMonth({ year, month })} is in the future — logs can only be entered for past or current months.`,
        type: "error",
      });
      return;
    }
    if (!phaseWin.allowed.includes(meterPhase)) {
      setToast({
        message:
          "This log type isn't allowed for the selected month — check the site's green meter connection date.",
        type: "error",
      });
      return;
    }
    const fieldErrors =
      meterPhase === "pre_green"
        ? [
            kwhError(consumedPeak, "Units consumed (peak)"),
            kwhError(consumedOffPeak, "Units consumed (off-peak)"),
          ]
        : touRequired === "yes"
          ? [
              kwhError(exportOffPeak, "Export (off-peak)"),
              kwhError(exportPeak, "Export (peak)"),
              kwhError(importOffPeak, "Import (off-peak)"),
              kwhError(importPeak, "Import (peak)"),
              kwhError(netOffPeak, "Net (off-peak)", { allowNegative: true }),
              kwhError(netPeak, "Net (peak)", { allowNegative: true }),
            ]
          : [
              kwhError(exportTotal, "Export"),
              kwhError(importTotal, "Import"),
              kwhError(netTotal, "Net", { allowNegative: true }),
            ];
    const firstError = fieldErrors.find(Boolean);
    if (firstError) {
      setToast({ message: firstError, type: "error" });
      return;
    }
    if (meterPhase === "green" && touRequired === "yes") {
      const values = [
        exportOffPeak,
        exportPeak,
        importOffPeak,
        importPeak,
        netOffPeak,
        netPeak,
      ];
      const nums = values.map((v) => parseFloat(v));
      if (
        values.some((v) => v.trim() === "") ||
        nums.some((n) => Number.isNaN(n))
      ) {
        setToast({
          message:
            "Enter Import/Export/Net values (Peak & Off-Peak) in kWh (numbers; 0 is allowed).",
          type: "error",
        });
        return;
      }
    } else if (meterPhase === "green") {
      const values = [exportTotal, importTotal, netTotal];
      const nums = values.map((v) => parseFloat(v));
      if (
        values.some((v) => v.trim() === "") ||
        nums.some((n) => Number.isNaN(n))
      ) {
        setToast({
          message:
            "Enter Import, Export, and Net values in kWh (numbers; 0 is allowed).",
          type: "error",
        });
        return;
      }
    }

    setLoading(true);
    try {
      let imagePath: string | null = null;
      if (attachment) {
        const uploadRes = await uploadImage(
          attachment,
          "solar",
          isAddOnlyRoute ? undefined : (editingRecordId ?? undefined),
        );
        const raw = uploadRes.image_url ?? uploadRes.path;
        imagePath = typeof raw === "string" ? raw : null;
      }

      if (isAddOnlyRoute) {
        await saveSolarSupplyData({
          data: [
            {
              tehsil: selectedSystem.tehsil,
              village: selectedSystem.village,
              settlement: selectedSystem.settlement || "",
              solar_system_id: String(selectedSystem.id),
              monthlyData: [
                {
                  month,
                  ...energyPayload(),
                  remarks: remarks.trim() || null,
                },
              ],
            },
          ],
          year,
          image_url: imagePath,
          image_path: imagePath,
        });
        setToast({ message: "Monthly log saved.", type: "success" });
        setAttachment(null);
        setEditingRecordId(null);
        setExistingEvidenceUrl(null);
        setRecordUpdatedAt(null);
        setTouRequired("yes");
        setConsumedPeak("");
        setConsumedOffPeak("");
        setExportOffPeak("");
        setExportPeak("");
        setImportOffPeak("");
        setImportPeak("");
        setNetOffPeak("");
        setNetPeak("");
        setExportTotal("");
        setImportTotal("");
        setNetTotal("");
        setRemarks("");
        navigateBack();
        return;
      }

      if (editingRecordId) {
        const payload: Record<string, unknown> = {
          ...energyPayload(),
          remarks: remarks.trim() || null,
        };
        if (imagePath) {
          payload.image_url = imagePath;
          payload.image_path = imagePath;
        }
        const res = (await updateSolarSupplyRecord(
          editingRecordId,
          payload,
        )) as {
          updated_at?: string;
        };
        if (res?.updated_at) setRecordUpdatedAt(res.updated_at);
        setToast({ message: "Monthly log saved.", type: "success" });
        setAttachment(null);
        if (recordIdFromPath) {
          navigateBack();
          return;
        }
        await applyRowFromList();
      } else {
        await saveSolarSupplyData({
          data: [
            {
              tehsil: selectedSystem.tehsil,
              village: selectedSystem.village,
              settlement: selectedSystem.settlement || "",
              solar_system_id: String(selectedSystem.id),
              monthlyData: [
                {
                  month,
                  ...energyPayload(),
                  remarks: remarks.trim() || null,
                },
              ],
            },
          ],
          year,
          image_url: imagePath,
          image_path: imagePath,
        });
        setToast({ message: "Monthly log saved.", type: "success" });
        setAttachment(null);
        await applyRowFromList();
      }
    } catch (err: unknown) {
      setToast({
        message: getApiErrorMessage(err, "Save failed"),
        type: "error",
      });
    } finally {
      setLoading(false);
    }
  };

  const removeMonthlyRecord = async () => {
    if (!editingRecordId) return;
    if (
      !window.confirm(
        "Delete this monthly log for the selected site and period? This cannot be undone.",
      )
    )
      return;
    setLoading(true);
    try {
      await deleteSolarSupplyRecord(editingRecordId);
      setToast({ message: "Monthly log deleted.", type: "success" });
      if (recordIdFromPath) {
        navigate(tehsilRoutes.solarMonthlyLogging);
        return;
      }
      setEditingRecordId(null);
      setExistingEvidenceUrl(null);
      setRecordUpdatedAt(null);
      setTouRequired("yes");
      setConsumedPeak("");
      setConsumedOffPeak("");
      setExportOffPeak("");
      setExportPeak("");
      setImportOffPeak("");
      setImportPeak("");
      setNetOffPeak("");
      setNetPeak("");
      setExportTotal("");
      setImportTotal("");
      setNetTotal("");
      setRemarks("");
      setAttachment(null);
    } catch (err: unknown) {
      setToast({
        message: getApiErrorMessage(err, "Delete failed"),
        type: "error",
      });
    } finally {
      setLoading(false);
    }
  };

  const isEditingExisting = Boolean(editingRecordId);

  const monthLabel =
    MONTHS.find((m) => m.num === month)?.name ?? `Month ${month}`;

  const showSystemsSpinner = loadingSystems && !isDedicatedRecordEdit;

  return (
    <PageShell>
      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: "", type: "success" })}
      />

      <PageHeader
        icon={<Sun />}
        title={
          isDedicatedRecordEdit
            ? "Edit monthly solar log"
            : isAddOnlyRoute
              ? "Add monthly solar log"
              : "Monthly solar energy log"
        }
        description={
          isDedicatedRecordEdit
            ? "Update import, export, and evidence for this month."
            : "Grid import/export for a registered site."
        }
        badge={
          tehsilScopeLabel ? (
            <Badge variant="secondary" className="gap-1 font-normal">
              <MapPin className="size-3" />
              {tehsilScopeLabel}
            </Badge>
          ) : null
        }
        actions={
          <Button variant="outline" size="icon" onClick={() => navigateBack()}>
            <ArrowLeft className="size-4" />
          </Button>
        }
      />

        {isDedicatedRecordEdit && loadingDedicatedRecord ? (
          <div className="flex justify-center py-16">
            <Loader2 className="size-10 animate-spin text-amber-500" />
          </div>
        ) : isDedicatedRecordEdit && recordLoadError ? (
          <Card className="rounded-2xl border-rose-200 bg-rose-50/50">
            <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
              <AlertCircle className="size-12 text-rose-600" />
              <p className="text-base font-semibold text-slate-900">
                Could not load this log
              </p>
              <p className="max-w-md text-sm text-slate-600">
                {recordLoadError}
              </p>
              <Button
                variant="outline"
                onClick={() => navigate(tehsilRoutes.solarMonthlyLogging)}
              >
                Back to Solar Monthly Logging
              </Button>
            </CardContent>
          </Card>
        ) : showSystemsSpinner ? (
          <div className="flex justify-center py-16">
            <Loader2 className="size-10 animate-spin text-amber-500" />
          </div>
        ) : noSitesInScope ? (
          <Card className="border-dashed border-slate-300">
            <CardContent className="flex flex-col items-center gap-4 py-10 text-center">
              <AlertCircle className="size-12 text-amber-500" />
              <p className="text-base font-semibold text-slate-800">
                {hasResolvedProfileTehsils
                  ? "No solar sites in your tehsil yet"
                  : "No registered solar sites"}
              </p>
              <p className="text-sm text-slate-600">
                Register a site first, then log grid import and export here.
              </p>
              <Button onClick={() => navigate(tehsilRoutes.solarForm)}>
                Register solar site
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader className="border-b border-border/60 pb-4">
              <CardTitle className="text-base">Entry</CardTitle>
              <CardDescription>
                Site, period, energy values, and bill evidence.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6 pt-6">
              {isAddOnlyRoute ? (
                loadingExistingForAdd ? (
                  <Alert>
                    <Loader2 className="size-4 animate-spin" />
                    <AlertTitle>Checking existing logs…</AlertTitle>
                    <AlertDescription>
                      Validating whether this month already exists for the
                      selected site and year.
                    </AlertDescription>
                  </Alert>
                ) : existingRecordIdForMonth ? (
                  <Alert variant="destructive">
                    <AlertCircle className="size-4" />
                    <AlertTitle>Duplicate month blocked</AlertTitle>
                    <AlertDescription>
                      A log for <strong>{monthLabel}</strong>{" "}
                      <strong>{year}</strong> already exists for this site.
                      Editing is only available from{" "}
                      <strong>Solar Monthly Logging</strong>.
                      <br />
                      <button
                        type="button"
                        className="mt-2 text-sm font-semibold underline underline-offset-4"
                        onClick={() =>
                          navigate(
                            tehsilRoutes.solarMonthlyLogEdit(
                              existingRecordIdForMonth,
                            ),
                          )
                        }
                      >
                        Open existing record
                      </button>
                    </AlertDescription>
                  </Alert>
                ) : (
                  <Alert>
                    <Zap className="size-4" />
                    <AlertTitle>Add mode</AlertTitle>
                    <AlertDescription>
                      This screen will only create a new log. Existing logs
                      can’t be edited here.
                    </AlertDescription>
                  </Alert>
                )
              ) : null}

              {isDedicatedRecordEdit && selectedSystem ? (
                <div className="rounded-xl border border-slate-200 bg-slate-50/80 px-4 py-3 text-sm">
                  <p className="font-semibold text-slate-900">
                    {formatSiteLabel(selectedSystem)}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <Calendar className="size-3.5 text-slate-400" />
                      {year} · {monthLabel}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-xs uppercase tracking-wide text-slate-500">
                      {matchTehsil(selectedSystem.tehsil) ??
                        selectedSystem.tehsil}
                    </span>
                  </p>
                </div>
              ) : (
                <FieldGroup className="grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-6">
                  {tehsilSelectLocked ? (
                    <FormField
                      label="Tehsil"
                      description="Auto-selected for your scope."
                      className="xl:col-span-1"
                    >
                      <Input
                        readOnly
                        value={tehsilSelectOptions[0] ?? ""}
                        className={cn(inputClass, "bg-muted/40 font-medium")}
                      />
                    </FormField>
                  ) : hasResolvedProfileTehsils ? (
                    <FormField
                      label="Tehsil scope"
                      description="Sites filtered to these tehsils."
                      className="xl:col-span-2"
                    >
                      <Input
                        readOnly
                        value={tehsilSelectOptions.join(" · ")}
                        className={cn(inputClass, "bg-muted/40 text-xs font-medium")}
                      />
                    </FormField>
                  ) : null}

                  {singleSiteLocked && selectedSystem ? (
                    <FormField
                      label="Solar site"
                      description="Only site in your scope."
                      className={cn(
                        "sm:col-span-2",
                        tehsilSelectLocked
                          ? "xl:col-span-3"
                          : hasResolvedProfileTehsils
                            ? "xl:col-span-2"
                            : "xl:col-span-4",
                      )}
                    >
                      <Input
                        readOnly
                        value={formatSiteLabel(selectedSystem)}
                        className={cn(inputClass, "bg-muted/40 font-medium")}
                      />
                    </FormField>
                  ) : (
                    <FormField
                      label="Solar site"
                      className={cn(
                        "sm:col-span-2",
                        tehsilSelectLocked
                          ? "xl:col-span-3"
                          : hasResolvedProfileTehsils
                            ? "xl:col-span-2"
                            : "xl:col-span-4",
                      )}
                    >
                      <Select
                        value={selectedSystemId || undefined}
                        onValueChange={(v) => {
                          setSelectedSystemId(v ?? "");
                        }}
                      >
                        <SelectTrigger className={inputClass}>
                          <SelectValue placeholder="Select site">
                            {selectedSystem
                              ? formatSiteLabel(selectedSystem)
                              : null}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent className="max-h-72">
                          <div className="sticky top-0 z-10 border-b bg-popover p-2">
                            <Input
                              value={siteSearch}
                              onChange={(e) => setSiteSearch(e.target.value)}
                              onKeyDownCapture={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (
                                  e.key === "ArrowDown" ||
                                  e.key === "ArrowUp" ||
                                  e.key === "Enter" ||
                                  e.key === "Tab"
                                ) {
                                  e.preventDefault();
                                }
                              }}
                              onKeyUp={(e) => e.stopPropagation()}
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => e.stopPropagation()}
                              onFocus={(e) => e.stopPropagation()}
                              placeholder="Search site…"
                              className="h-9"
                            />
                          </div>
                          {filteredScopedSystems.map((s) => (
                            <SelectItem key={String(s.id)} value={String(s.id)}>
                              {formatSiteLabel(s)}
                            </SelectItem>
                          ))}
                          {filteredScopedSystems.length === 0 ? (
                            <p className="px-2 py-2 text-xs text-muted-foreground">
                              No sites match.
                            </p>
                          ) : null}
                        </SelectContent>
                      </Select>
                    </FormField>
                  )}

                  <FormField label="Year" className="xl:col-span-1">
                    <Select
                      value={String(year)}
                      onValueChange={(v) => v && setYear(Number(v))}
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from(
                          { length: currentYear - Math.max(SOLAR_LOG_MIN_YEAR, 2010) + 1 },
                          (_, i) => currentYear - i,
                        ).map(
                          (y) => (
                            <SelectItem key={y} value={String(y)}>
                              {y}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </FormField>

                  <FormField label="Month" className="xl:col-span-1">
                    <Select
                      value={String(month)}
                      onValueChange={(v) => v && setMonth(Number(v))}
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {MONTHS.map((m) => (
                          <SelectItem
                            key={m.num}
                            value={String(m.num)}
                            disabled={
                              year === currentYear && m.num > currentMonth
                            }
                          >
                            {m.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                </FieldGroup>
              )}

              {recordUpdatedAt ? (
                <p className="text-xs text-slate-500">
                  Last updated:{" "}
                  <span className="font-medium text-slate-700">
                    {formatPakistanDateTime(recordUpdatedAt, "")}
                  </span>
                </p>
              ) : null}

              <Separator />

              <MeterPhaseSelector
                value={meterPhase}
                onChange={setMeterPhase}
                window={phaseWin}
                disabled={!selectedSystem}
              />

              {meterPhase === "green" ? (
              <div className="rounded-xl border border-border/70 bg-card p-4">
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                  <div>
                    <p className="text-sm font-semibold">
                      Does this bill include separate peak/off-peak readings?
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Choose <span className="font-semibold">Yes</span> when the bill has
                      separate peak and off-peak values. Choose{" "}
                      <span className="font-semibold">No</span> to log only total
                      import/export/net.
                    </p>
                  </div>
                  <div className="inline-flex w-fit overflow-hidden rounded-lg border">
                    <Button
                      type="button"
                      variant={touRequired === "yes" ? "default" : "ghost"}
                      className="rounded-none px-5"
                      onClick={() => setTouRequired("yes")}
                    >
                      Yes
                    </Button>
                    <Button
                      type="button"
                      variant={touRequired === "no" ? "default" : "ghost"}
                      className="rounded-none px-5"
                      onClick={() => setTouRequired("no")}
                    >
                      No
                    </Button>
                  </div>
                </div>
              </div>
              ) : null}

              <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {meterPhase === "pre_green" ? (
                  <div className="col-span-full">
                    <PreGreenConsumptionFields
                      peak={consumedPeak}
                      offPeak={consumedOffPeak}
                      onPeak={setConsumedPeak}
                      onOffPeak={setConsumedOffPeak}
                      inputClassName={inputClass}
                    />
                  </div>
                ) : touRequired === "yes" ? (
                  <>
                    <FormField label="Export off-peak (kWh)">
                      <Input
                        id="export-off-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={exportOffPeak}
                        onChange={(e) => setExportOffPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Export peak (kWh)">
                      <Input
                        id="export-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={exportPeak}
                        onChange={(e) => setExportPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Import off-peak (kWh)">
                      <Input
                        id="import-off-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={importOffPeak}
                        onChange={(e) => setImportOffPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Import peak (kWh)">
                      <Input
                        id="import-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={importPeak}
                        onChange={(e) => setImportPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Net off-peak (kWh)">
                      <Input
                        id="net-off-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={netOffPeak}
                        onChange={(e) => setNetOffPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Net peak (kWh)">
                      <Input
                        id="net-peak"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={netPeak}
                        onChange={(e) => setNetPeak(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                  </>
                ) : (
                  <>
                    <FormField label="Export (kWh)">
                      <Input
                        id="export-total"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={exportTotal}
                        onChange={(e) => setExportTotal(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Import (kWh)">
                      <Input
                        id="import-total"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={importTotal}
                        onChange={(e) => setImportTotal(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                    <FormField label="Net (kWh)">
                      <Input
                        id="net-total"
                        type="number"
                        step="0.01"
                        className={inputClass}
                        value={netTotal}
                        onChange={(e) => setNetTotal(e.target.value)}
                        placeholder="0"
                      />
                    </FormField>
                  </>
                )}
                <div className="col-span-full">
                  <Field>
                    <FieldLabel htmlFor="remarks">Remarks</FieldLabel>
                    <Textarea
                      id="remarks"
                      className="min-h-20 resize-none"
                      value={remarks}
                      onChange={(e) => setRemarks(e.target.value)}
                      placeholder="Optional notes"
                    />
                  </Field>
                </div>
              </div>

              <Separator />

              <Field>
                <FieldLabel className="flex items-center gap-2">
                  <Camera className="size-4 text-amber-600" />
                  Metering evidence
                </FieldLabel>
                {existingEvidenceUrl && !attachment ? (
                  <a
                    href={existingEvidenceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="mb-2 inline-flex items-center gap-1.5 text-sm font-medium text-amber-700 underline-offset-4 hover:underline"
                  >
                    <ExternalLink className="size-3.5" />
                    View current file
                  </a>
                ) : null}
                <button
                  type="button"
                  className="w-full rounded-xl border-2 border-dashed border-slate-200 bg-slate-50/80 px-4 py-8 text-center transition-colors hover:border-amber-300 hover:bg-amber-50/30"
                  onClick={() =>
                    document.getElementById("solar-evidence-input")?.click()
                  }
                >
                  <input
                    id="solar-evidence-input"
                    type="file"
                    hidden
                    accept=".pdf,image/*"
                    onChange={(e) => setAttachment(e.target.files?.[0] ?? null)}
                  />
                  {!attachment ? (
                    <>
                      <Zap className="mx-auto mb-2 size-10 text-slate-300" />
                      <p className="text-sm font-medium text-slate-600">
                        Tap to upload or replace bill evidence
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        PDF, PNG, or JPG - replaces stored file when you save
                      </p>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="mx-auto mb-2 size-10 text-amber-500" />
                      <p className="text-sm font-semibold text-slate-800">
                        {attachment.name}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        Tap to choose a different file
                      </p>
                    </>
                  )}
                </button>
              </Field>

              <Separator />

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <Button
                  className="h-12 flex-1 gap-2"
                  disabled={
                    loading ||
                    !selectedSystemId ||
                    (isAddOnlyRoute && loadingExistingForAdd) ||
                    (isAddOnlyRoute && Boolean(existingRecordIdForMonth))
                  }
                  onClick={() => void save()}
                >
                  {loading ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Send className="size-4" />
                  )}
                  {isEditingExisting ? "Save changes" : "Save monthly log"}
                </Button>
                {isEditingExisting ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-12 gap-2 border-rose-200 text-rose-700 hover:bg-rose-50"
                    disabled={loading}
                    onClick={() => void removeMonthlyRecord()}
                  >
                    <Trash2 className="size-4" />
                    Delete
                  </Button>
                ) : null}
              </div>
            </CardContent>
          </Card>
        )}
    </PageShell>
  );
};

export default SolarSupplyDataForm;
