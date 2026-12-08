import { getPakistanIsoDateString } from "../../../../utils/pakistanTime";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { motion } from "framer-motion";
import {
  ArrowLeft,
  Gauge,
  Info,
  Loader2,
  Lock,
  Save,
  Trash2,
} from "lucide-react";

import Toast from "../../../../components/Toast";
import { Button } from "../../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../../components/ui/card";
import { Input } from "../../../../components/ui/input";
import { Label } from "../../../../components/ui/label";
import { Separator } from "../../../../components/ui/separator";
import { Textarea } from "../../../../components/ui/textarea";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "../../../../components/ui/alert";
import { Badge } from "../../../../components/ui/badge";
import { Skeleton } from "../../../../components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../../components/ui/select";
import { SOLAR_SITE_TYPES } from "../../../../constants/solarSiteTypes";
import { SolarSiteTypeBadge } from "../../../../components/SolarSiteTypeBadge";
import { tehsilRoutes } from "../../../../constants/routes";
import { useLocationCatalog } from "../../../../hooks/useLocationCatalog";
import { SearchableOptionField } from "../../../../components/common/SearchableOptionField";
import { getApiErrorMessage } from "../../../../lib/api-error";
import { TypeToConfirmDeleteDialog } from "../../../../components/TypeToConfirmDeleteDialog";
import {
  deleteSolarSystem,
  getSolarSystem,
  updateSolarSystem,
} from "../../../../services/tehsilManagerOperatorService";
import type { SolarSystemRow, SystemMeter } from "../../../../types/api";

type ToastType = "success" | "error";
type MeterUpdateMode = "update_current" | "switch_new";

const INSTALLATION_TYPE_OPTIONS = [
  "Ground mounted",
  "Rooftop",
  "Other",
] as const;

const DISCO_OPTIONS = [
  "LESCO",
  "PESCO",
  "GEPCO",
  "FESCO",
  "IESCO",
  "MEPCO",
  "HESCO",
  "SEPCO",
  "QESCO",
  "TESCO",
] as const;

export default function SolarSiteEditPage() {
  const navigate = useNavigate();
  const { systemId } = useParams();
  const id = String(systemId || "").trim();

  const [toast, setToast] = useState<{ message: string; type: ToastType }>({
    message: "",
    type: "success",
  });
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

  const [site, setSite] = useState<SolarSystemRow | null>(null);
  const [monthlyLogCount, setMonthlyLogCount] = useState<number>(0);
  const [meterHistory, setMeterHistory] = useState<SystemMeter[]>([]);
  const [meterUpdateMode, setMeterUpdateMode] =
    useState<MeterUpdateMode>("update_current");
  /** Green meter status as saved, and as being edited. */
  const [savedHasGreenMeter, setSavedHasGreenMeter] = useState(true);
  const [hasGreenMeter, setHasGreenMeter] = useState(true);
  const activating = !savedHasGreenMeter && hasGreenMeter;
  const deactivating = savedHasGreenMeter && !hasGreenMeter;

  const [formData, setFormData] = useState({
    settlement: "",
    latitude: "",
    longitude: "",
    installation_location: "",
    installation_location_other: "",
    site_type: "",
    disco_info: "",
    bill_reference_number: "",
    solar_panel_capacity: "",
    inverter_capacity: "",
    inverter_serial_number: "",
    solar_connection_date: "",
    electricity_connection_date: "",
    green_connection_date: "",
    meter_model: "",
    meter_serial_number: "",
    remarks: "",
  });

  const lastLoadedId = useRef<string>("");

  const { settlementsFor } = useLocationCatalog();
  const settlementOptions = useMemo(
    () =>
      site?.tehsil && site?.village
        ? settlementsFor(site.tehsil, site.village)
        : [],
    [site?.tehsil, site?.village, settlementsFor],
  );

  const isResolved = Boolean(site?.id);
  const showShimmers = loadingInitial || (Boolean(id) && !isResolved);

  const load = async () => {
    if (!id) return;
    if (lastLoadedId.current === id) return;
    lastLoadedId.current = id;

    setLoadingInitial(true);
    try {
      const s = (await getSolarSystem(id)) as SolarSystemRow;
      const activeMeter = s.current_meter ?? null;
      setSite(s);
      const siteHasGreen = s.has_green_meter !== false;
      setSavedHasGreenMeter(siteHasGreen);
      setHasGreenMeter(siteHasGreen);
      setMeterUpdateMode("update_current");
      setMeterHistory(Array.isArray(s.meters) ? s.meters : []);
      setMonthlyLogCount(
        typeof s.monthly_log_count === "number" ? s.monthly_log_count : 0,
      );

      setFormData({
        settlement: String(s.settlement ?? ""),
        latitude: s.latitude != null ? String(s.latitude) : "",
        longitude: s.longitude != null ? String(s.longitude) : "",
        installation_location: (
          INSTALLATION_TYPE_OPTIONS as readonly string[]
        ).includes(String(s.installation_location ?? ""))
          ? String(s.installation_location ?? "")
          : String(s.installation_location ?? "")
            ? "Other"
            : "",
        installation_location_other: (
          INSTALLATION_TYPE_OPTIONS as readonly string[]
        ).includes(String(s.installation_location ?? ""))
          ? ""
          : String(s.installation_location ?? ""),
        site_type: String(s.site_type ?? ""),
        disco_info: String(s.disco_info ?? ""),
        bill_reference_number: String(s.bill_reference_number ?? ""),
        solar_panel_capacity:
          s.solar_panel_capacity != null ? String(s.solar_panel_capacity) : "",
        inverter_capacity:
          s.inverter_capacity != null ? String(s.inverter_capacity) : "",
        inverter_serial_number: String(s.inverter_serial_number ?? ""),
        solar_connection_date: s.solar_connection_date
          ? String(s.solar_connection_date).slice(0, 10)
          : s.installation_date
            ? String(s.installation_date).slice(0, 10)
            : "",
        electricity_connection_date: s.electricity_connection_date
          ? String(s.electricity_connection_date).slice(0, 10)
          : "",
        meter_model: String(activeMeter?.meter_model ?? s.meter_model ?? ""),
        meter_serial_number: String(
          activeMeter?.meter_serial_number ?? s.meter_serial_number ?? "",
        ),
        green_connection_date: s.green_connection_date
          ? String(s.green_connection_date).slice(0, 10)
          : s.green_meter_connection_date
            ? String(s.green_meter_connection_date).slice(0, 10)
            : activeMeter?.installation_date
              ? String(activeMeter.installation_date).slice(0, 10)
              : "",
        remarks: String(s.remarks ?? ""),
      });
    } catch (e: unknown) {
      setToast({
        message: getApiErrorMessage(e, "Failed to load solar site"),
        type: "error",
      });
    } finally {
      setLoadingInitial(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const canSave = useMemo(() => {
    if (!isResolved) return false;
    return (
      formData.installation_location.trim() &&
      formData.disco_info.trim() &&
      formData.bill_reference_number.trim() &&
      formData.solar_connection_date.trim() &&
      formData.electricity_connection_date.trim() &&
      // Required only for a green meter site.
      (!hasGreenMeter ||
        (formData.solar_panel_capacity.trim() &&
          formData.inverter_capacity.trim() &&
          formData.inverter_serial_number.trim() &&
          formData.meter_model.trim() &&
          formData.meter_serial_number.trim() &&
          formData.green_connection_date.trim()))
    );
  }, [formData, isResolved, hasGreenMeter]);

  const startActivation = () => {
    setHasGreenMeter(true);
    // A newly fitted green meter is a different physical meter: keep the old
    // grid meter in history and enter the new one's details.
    if (site?.current_meter) {
      setMeterUpdateMode("switch_new");
      setFormData((prev) => ({
        ...prev,
        meter_model: "",
        meter_serial_number: "",
        green_connection_date: "",
      }));
    }
  };

  const cancelStatusChange = () => {
    lastLoadedId.current = "";
    void load();
  };

  const onChange =
    (field: keyof typeof formData) =>
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setFormData((prev) => ({ ...prev, [field]: e.target.value }));
    };

  const save = async () => {
    if (!isResolved) return;
    setSaving(true);
    try {
      const installation_location =
        formData.installation_location === "Other"
          ? formData.installation_location_other.trim()
          : formData.installation_location.trim();
      if (!installation_location) {
        setToast({
          message: "Installation type is required.",
          type: "error",
        });
        return;
      }
      const { settlement, installation_location_other, ...restForm } = formData;
      await updateSolarSystem(site!.id, {
        tehsil: site?.tehsil,
        village: site?.village,
        settlement: settlement.trim(),
        ...restForm,
        installation_location,
        installation_location_other: undefined,
        site_type: formData.site_type.trim() || null,
        has_green_meter: hasGreenMeter,
        // Hidden without a green meter: not sent, so saved values are kept.
        ...(hasGreenMeter
          ? {}
          : {
              solar_panel_capacity: undefined,
              inverter_capacity: undefined,
              inverter_serial_number: undefined,
            }),
        // Only a green meter site carries a green meter date.
        green_connection_date: hasGreenMeter
          ? formData.green_connection_date
          : undefined,
        current_meter: {
          meter_type: "solar",
          meter_model: formData.meter_model,
          meter_serial_number: formData.meter_serial_number,
          installation_date: hasGreenMeter
            ? formData.green_connection_date
            : undefined,
          update_mode: meterUpdateMode,
        },
      });
      setToast({
        message: activating
          ? "✅ Green meter marked as installed."
          : deactivating
            ? "✅ Site marked as having no green meter."
            : "✅ Solar site updated!",
        type: "success",
      });
      setTimeout(() => navigate(tehsilRoutes.solarSites), 900);
    } catch (e: unknown) {
      setToast({
        message: getApiErrorMessage(e, "Update failed"),
        type: "error",
      });
    } finally {
      setSaving(false);
    }
  };

  const remove = async (reason: string) => {
    if (!isResolved) return;

    setDeleting(true);
    try {
      await deleteSolarSystem(site!.id, reason);
      setDeleteDialogOpen(false);
      setToast({
        message:
          "Delete request submitted. Waiting for Manager Operations approval.",
        type: "success",
      });
      setTimeout(() => navigate(tehsilRoutes.solarSites), 900);
    } catch (e: unknown) {
      setToast({
        message: getApiErrorMessage(e, "Delete failed"),
        type: "error",
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className=""
    >
      <Toast
        message={toast.message}
        type={toast.type}
        onClose={() => setToast({ message: "", type: "success" })}
      />

      <TypeToConfirmDeleteDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        resourceKind="solar site"
        confirmSiteId={String(site?.unique_identifier || "")}
        resourceName={
          site
            ? `${site.unique_identifier || "Solar site"}${
                monthlyLogCount > 0
                  ? ` (${monthlyLogCount} monthly submission${
                      monthlyLogCount === 1 ? "" : "s"
                    })`
                  : ""
              }`
            : "this solar site"
        }
        confirming={deleting}
        onConfirm={(reason) => void remove(reason)}
      />

      <div className="mx-auto w-full max-w-6xl">
        <div className="mb-6 flex items-center gap-3">
          <Button variant="outline" size="icon" onClick={() => navigate(-1)}>
            <ArrowLeft className="size-4" />
          </Button>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
                Edit solar site
              </h1>
              <Badge variant="outline" className="border-slate-300 bg-white">
                Edit mode
              </Badge>
            </div>
            <p className="text-sm text-muted-foreground">
              Tehsil and village are locked. You can update settlement and the
              technical fields below.
            </p>
          </div>
        </div>

        {!id ? (
          <Alert className="border-amber-200 bg-amber-50 text-amber-950">
            <AlertTitle>Missing system id</AlertTitle>
            <AlertDescription>
              Open this page from Solar sites list.
            </AlertDescription>
          </Alert>
        ) : null}

        <Card className="mb-6 border-slate-200 shadow-sm">
          <CardHeader>
            <CardTitle className="text-base">Site</CardTitle>
            <CardDescription>
              Tehsil and village are locked; settlement can be corrected here
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-3 md:grid-cols-2">
            {showShimmers ? (
              <>
                {Array.from({ length: 5 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="rounded-lg border bg-background p-3"
                  >
                    <Skeleton className="h-3 w-24" />
                    <Skeleton className="mt-2 h-4 w-full" />
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="rounded-lg border bg-background p-3">
                  <p className="text-[11px] text-muted-foreground">System ID</p>
                  <p className="mt-1 font-mono text-xs">{site?.id || "—"}</p>
                </div>
                <div className="rounded-lg border bg-background p-3">
                  <p className="text-[11px] text-muted-foreground">UID</p>
                  <p className="mt-1 font-mono text-xs">
                    {site?.unique_identifier || "—"}
                  </p>
                </div>
                <div className="rounded-lg border bg-background p-3">
                  <p className="text-[11px] text-muted-foreground">Tehsil</p>
                  <p className="mt-1 font-medium">{site?.tehsil || "—"}</p>
                </div>
                <div className="rounded-lg border bg-background p-3">
                  <p className="text-[11px] text-muted-foreground">Village</p>
                  <p className="mt-1 font-medium">{site?.village || "—"}</p>
                </div>
                <div className="space-y-2 rounded-lg border bg-background p-3 md:col-span-2">
                  <Label className="text-[11px] text-muted-foreground">
                    Settlement
                  </Label>
                  <SearchableOptionField
                    hideLabel
                    label="Settlement"
                    value={formData.settlement}
                    options={settlementOptions}
                    allValue=""
                    allLabel="None"
                    disabled={saving || deleting || !isResolved || !site?.village}
                    placeholder={
                      site?.village
                        ? "Type to find a settlement…"
                        : "Village required"
                    }
                    onChange={(v) =>
                      setFormData((prev) => ({ ...prev, settlement: v }))
                    }
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Optional — choose from the catalog or clear to remove.
                  </p>
                </div>
                <div className="rounded-lg border bg-background p-3 md:col-span-2">
                  <p className="text-[11px] text-muted-foreground">Site type</p>
                  <div className="mt-2">
                    <SolarSiteTypeBadge value={formData.site_type || site?.site_type || null} />
                  </div>
                </div>
                <div className="rounded-lg border bg-background p-3 md:col-span-2">
                  <p className="text-[11px] text-muted-foreground">
                    DISCO / Electricity provider
                  </p>
                  <p className="mt-1 font-medium">{site?.disco_info || "—"}</p>
                </div>
                <div className="rounded-lg border bg-background p-3 md:col-span-2">
                  <p className="text-[11px] text-muted-foreground">
                    Bill reference number
                  </p>
                  <p className="mt-1 font-medium">
                    {site?.bill_reference_number || "—"}
                  </p>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        {!showShimmers ? (
          <Card className="border-slate-200 shadow-sm">
            <CardHeader>
              <CardTitle className="text-base">Editable fields</CardTitle>
              <CardDescription>
                Coordinates, assets, and metering
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="rounded-xl border border-slate-200/80 bg-white/80 p-4">
                <div className="mb-4 flex items-center gap-2">
                  <Gauge className="size-4 text-slate-600" />
                  <p className="text-sm font-semibold text-slate-800">
                    Technical Configuration
                  </p>
                </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-2">
                  <Label>Latitude (Optional)</Label>
                  <Input
                    type="number"
                    value={formData.latitude}
                    onChange={onChange("latitude")}
                    disabled={saving || deleting || !isResolved}
                    inputMode="decimal"
                    placeholder="e.g. 29.99812"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Longitude (Optional)</Label>
                  <Input
                    type="number"
                    value={formData.longitude}
                    onChange={onChange("longitude")}
                    disabled={saving || deleting || !isResolved}
                    inputMode="decimal"
                    placeholder="e.g. 73.25291"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Installation type</Label>
                  <Select
                    value={
                      (INSTALLATION_TYPE_OPTIONS as readonly string[]).includes(
                        formData.installation_location,
                      )
                        ? formData.installation_location
                        : formData.installation_location
                          ? "Other"
                          : "__empty__"
                    }
                    onValueChange={(v) => {
                      if (v == null) return;
                      const next = v === "__empty__" ? "" : v;
                      setFormData((prev) => ({
                        ...prev,
                        installation_location: next,
                        installation_location_other:
                          next === "Other"
                            ? prev.installation_location_other
                            : "",
                      }));
                    }}
                    disabled={saving || deleting || !isResolved}
                  >
                    <SelectTrigger className="h-11 w-full">
                      <SelectValue placeholder="Select installation type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__empty__">
                        Select installation type
                      </SelectItem>
                      {INSTALLATION_TYPE_OPTIONS.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {formData.installation_location === "Other" ? (
                    <Input
                      value={formData.installation_location_other}
                      onChange={onChange("installation_location_other")}
                      disabled={saving || deleting || !isResolved}
                      placeholder="Type installation type"
                      className="h-11"
                    />
                  ) : null}
                </div>
                <div className="space-y-2">
                  <Label>Site type (optional)</Label>
                  <Select
                    value={formData.site_type || "__empty__"}
                    onValueChange={(v) => {
                      if (v == null) return;
                      setFormData((prev) => ({
                        ...prev,
                        site_type: v === "__empty__" ? "" : v,
                      }));
                    }}
                    disabled={saving || deleting || !isResolved}
                  >
                    <SelectTrigger className="h-11 w-full">
                      <SelectValue placeholder="Select site type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__empty__">Not set</SelectItem>
                      {SOLAR_SITE_TYPES.map((t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>DISCO / Electricity provider</Label>
                  <Select
                    value={formData.disco_info || "__empty__"}
                    onValueChange={(v) => {
                      if (v == null) return;
                      setFormData((prev) => ({
                        ...prev,
                        disco_info: v === "__empty__" ? "" : v,
                      }));
                    }}
                    disabled={saving || deleting || !isResolved}
                  >
                    <SelectTrigger className="h-11 w-full">
                      <SelectValue placeholder="Select electricity provider" />
                    </SelectTrigger>
                    <SelectContent className="h-72">
                      <SelectItem value="__empty__">
                        Select electricity provider
                      </SelectItem>
                      {DISCO_OPTIONS.map((d) => (
                        <SelectItem key={d} value={d}>
                          {d}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label>Bill reference number</Label>
                  <Input
                    value={formData.bill_reference_number}
                    onChange={onChange("bill_reference_number")}
                    disabled={saving || deleting || !isResolved}
                    placeholder="Enter electricity bill reference"
                    className="h-11"
                  />
                </div>
                {hasGreenMeter ? (
                  <>
                    <div className="space-y-2">
                      <Label>PV capacity (kWp)</Label>
                      <Input
                        type="number"
                        value={formData.solar_panel_capacity}
                        onChange={onChange("solar_panel_capacity")}
                        disabled={saving || deleting || !isResolved}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Inverter capacity (kVA)</Label>
                      <Input
                        type="number"
                        value={formData.inverter_capacity}
                        onChange={onChange("inverter_capacity")}
                        disabled={saving || deleting || !isResolved}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>Inverter serial</Label>
                      <Input
                        value={formData.inverter_serial_number}
                        onChange={onChange("inverter_serial_number")}
                        disabled={saving || deleting || !isResolved}
                      />
                    </div>
                  </>
                ) : null}
                <div className="space-y-2">
                  <Label>Solar connection date</Label>
                  <Input
                    type="date"
                    value={formData.solar_connection_date}
                    onChange={onChange("solar_connection_date")}
                    disabled={saving || deleting || !isResolved}
                  />
                </div>
                <div className="space-y-2">
                  <Label>Electricity connection date</Label>
                  <Input
                    type="date"
                    value={formData.electricity_connection_date}
                    onChange={onChange("electricity_connection_date")}
                    disabled={saving || deleting || !isResolved}
                  />
                </div>
              </div>
              </div>

              <Separator />

              <div className="space-y-2">
                <Label>Remarks</Label>
                <Textarea
                  value={formData.remarks}
                  onChange={onChange("remarks")}
                  disabled={saving || deleting || !isResolved}
                  className="min-h-24 resize-none"
                />
              </div>

              <Card className="border-slate-200 bg-white shadow-sm">
                <CardHeader>
                  <CardTitle className="text-base">Metering Information</CardTitle>
                  <CardDescription>
                    Manage the active meter, choose replacement mode, and review meter history.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div
                    className={
                      hasGreenMeter
                        ? "rounded-xl border border-emerald-200 bg-emerald-50/60 p-4"
                        : "rounded-xl border border-amber-200 bg-amber-50/70 p-4"
                    }
                  >
                    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
                      <div className="space-y-1">
                        <p className="flex items-center gap-2 text-sm font-semibold">
                          Green meter
                          <Badge
                            variant="outline"
                            className={
                              hasGreenMeter
                                ? "border-emerald-300 bg-white text-emerald-800"
                                : "border-amber-300 bg-white text-amber-900"
                            }
                          >
                            {hasGreenMeter ? "Installed" : "Not installed"}
                          </Badge>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {activating
                            ? "Enter the PV capacity, inverter capacity and inverter serial above, and the new green meter's model, serial and connection date below, then Save. The old meter stays in Meter history. Months before the connection date stay \"Before green meter\"; it can't be later than a month you've already logged as before green meter."
                            : deactivating
                              ? "On Save the green meter date is cleared and only \"Before green meter\" logs are accepted. This is refused while any green meter log exists — delete those first."
                              : hasGreenMeter
                                ? "Monthly logs follow the green meter connection date below."
                                : "This site has no green meter yet, so monthly logs are \"Before green meter\" only (units consumed peak / off-peak)."}
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap gap-2">
                        {!savedHasGreenMeter && !activating ? (
                          <Button
                            type="button"
                            onClick={startActivation}
                            disabled={saving || deleting || !isResolved}
                          >
                            Mark green meter as installed
                          </Button>
                        ) : null}
                        {savedHasGreenMeter && !deactivating ? (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-xs text-muted-foreground"
                            onClick={() => setHasGreenMeter(false)}
                            disabled={saving || deleting || !isResolved}
                          >
                            Site has no green meter yet?
                          </Button>
                        ) : null}
                        {activating || deactivating ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={cancelStatusChange}
                            disabled={saving || deleting}
                          >
                            Cancel
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-primary/20 bg-primary/5 p-4">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 rounded-full bg-white p-1.5 text-primary shadow-sm">
                        <Info className="size-4" aria-hidden />
                      </div>
                      <div className="space-y-2">
                        <p className="text-sm font-semibold text-foreground">
                          Meter update guide
                        </p>
                        <div className="space-y-1.5 text-sm text-muted-foreground">
                          <p>
                            <span className="font-medium text-foreground">1. Update current:</span>{" "}
                            Use this when the physical meter is the same and only details need
                            correction (model, serial, or green meter connection date).
                          </p>
                          <p>
                            <span className="font-medium text-foreground">2. Switch new:</span>{" "}
                            Use this when a replacement meter is installed. The previous meter
                            remains in <span className="font-medium text-foreground">Meter history</span>{" "}
                            as inactive.
                          </p>
                          <p>
                            <span className="font-medium text-foreground">3. Save:</span> Click{" "}
                            <span className="font-medium text-foreground">Save</span> at the bottom
                            of the page to apply changes.
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-4">
                    <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                      <div>
                        <Label className="text-sm font-semibold">Meter update mode</Label>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Update current meter edits the active record. Switch to new meter creates a new history entry and keeps old one inactive.
                        </p>
                      </div>
                      <div className="inline-flex w-fit overflow-hidden rounded-xl border bg-white p-1">
                        <Button
                          type="button"
                          variant={
                            meterUpdateMode === "update_current" ? "default" : "ghost"
                          }
                          className="rounded-lg px-4"
                          onClick={() => setMeterUpdateMode("update_current")}
                          disabled={saving || deleting || !isResolved}
                        >
                          Update current
                        </Button>
                        <Button
                          type="button"
                          variant={meterUpdateMode === "switch_new" ? "default" : "ghost"}
                          className="rounded-lg px-4"
                          onClick={() => setMeterUpdateMode("switch_new")}
                          disabled={saving || deleting || !isResolved}
                        >
                          Switch new
                        </Button>
                      </div>
                    </div>
                  </div>

                  <div className="grid gap-4 md:grid-cols-2">
                    <div className="space-y-2">
                      <Label>
                        {hasGreenMeter ? "Meter model" : "Existing meter model (optional)"}
                      </Label>
                      <Input
                        value={formData.meter_model}
                        onChange={onChange("meter_model")}
                        disabled={saving || deleting || !isResolved}
                      />
                    </div>
                    <div className="space-y-2">
                      <Label>
                        {hasGreenMeter ? "Meter serial" : "Existing meter serial (optional)"}
                      </Label>
                      <Input
                        value={formData.meter_serial_number}
                        onChange={onChange("meter_serial_number")}
                        disabled={saving || deleting || !isResolved}
                      />
                    </div>
                    {hasGreenMeter ? (
                    <div className="space-y-2">
                      <Label>Green Meter connection date</Label>
                      <Input
                        type="date"
                        max={getPakistanIsoDateString()}
                        value={formData.green_connection_date}
                        onChange={onChange("green_connection_date")}
                        disabled={saving || deleting || !isResolved}
                      />
                      <p className="text-xs text-muted-foreground">
                        Months before this date are logged as "Before green meter" (units consumed only). Changing it is blocked if it would contradict
                        months already logged.
                      </p>
                    </div>
                    ) : null}
                  </div>

                  <Card className="border-dashed bg-white">
                    <CardHeader>
                      <CardTitle className="text-sm">Meter history</CardTitle>
                      <CardDescription>
                        Updating meter details creates a new active meter entry and
                        keeps previous meters as inactive.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      {meterHistory.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          No meter history available.
                        </p>
                      ) : (
                        meterHistory.map((meter) => (
                          <div
                            key={meter.id}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/50 p-3 text-sm"
                          >
                            <div className="min-w-0">
                              <p className="font-medium">
                                {meter.meter_model || "Unknown model"} ·{" "}
                                {meter.meter_serial_number || "No serial"}
                              </p>
                              <p className="text-xs text-muted-foreground">
                                Installed: {meter.installation_date || "—"}
                              </p>
                            </div>
                            <Badge
                              variant={meter.is_active ? "default" : "outline"}
                            >
                              {meter.is_active ? "Active" : "Inactive"}
                            </Badge>
                          </div>
                        ))
                      )}
                    </CardContent>
                  </Card>
                </CardContent>
              </Card>

              <Separator />

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
                <Button
                  variant="outline"
                  onClick={() => navigate(tehsilRoutes.solarSites)}
                  disabled={saving || deleting}
                >
                  <Lock className="size-4" />
                  Back to solar sites
                </Button>

                <div className="flex flex-wrap gap-2 sm:justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2 border-rose-200 text-rose-700 hover:bg-rose-50"
                    onClick={() => setDeleteDialogOpen(true)}
                    disabled={saving || deleting || !isResolved}
                    title="Delete this solar site and all related submissions"
                  >
                    {deleting ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Trash2 className="size-4" />
                    )}
                    Delete
                  </Button>

                  <Button
                    onClick={() => void save()}
                    disabled={saving || deleting || !isResolved || !canSave}
                    className="gap-2 bg-primary text-primary-foreground hover:bg-primary/90"
                  >
                    {saving ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <Save className="size-4" />
                    )}
                    Save changes
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        ) : (
          <Card className="border-slate-200">
            <CardHeader>
              <CardTitle className="text-base">Editable fields</CardTitle>
              <CardDescription>Assets and metering</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="grid gap-4 md:grid-cols-2">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div key={idx} className="space-y-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-11 w-full" />
                  </div>
                ))}
              </div>
              <Separator />
              <div className="grid gap-4 md:grid-cols-2">
                {Array.from({ length: 4 }).map((_, idx) => (
                  <div key={idx} className="space-y-2">
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-11 w-full" />
                  </div>
                ))}
              </div>
              <Separator />
              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
                <Skeleton className="h-10 w-48" />
                <Skeleton className="h-10 w-40" />
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </motion.div>
  );
}
