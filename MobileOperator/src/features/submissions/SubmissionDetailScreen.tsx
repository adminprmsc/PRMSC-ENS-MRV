import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert as RNAlert,
  Image,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { launchCamera, launchImageLibrary } from 'react-native-image-picker';

import {
  getSubmissionDetail,
  getWaterMeterContext,
  submitWaterDraftById,
  updateWaterDraftById,
  uploadEvidenceFile,
} from '../../api/operator';
import { useAppRefresh } from '../../lib/appRefresh';
import { getApiErrorMessage } from '../../lib/api-error';
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Separator } from '../../components/ui/separator';
import { SubmissionDetailLoading } from '../shared/screenSkeletons';
import { Text } from '../../components/ui/text';
import type { RootStackParamList } from '../../navigation/types';
import { AlertCircle } from 'lucide-react-native';
import type { EvidenceAsset, WaterLogInput } from '../../types/operator';
import { LoadingOverlay } from '../../components/ui/loading-overlay';
import {
  AmPmTimePickerField,
  normalizeTo24hWithSeconds,
} from '../../components/AmPmTimePickerField';
import { confirmMeterJump } from '../../utils/confirmMeterJump';
import { formatPakistanDateTimeMedium } from '../../utils/pakistanTime';
import { SvgXml } from 'react-native-svg';

type Props = NativeStackScreenProps<RootStackParamList, 'SubmissionDetail'>;

function fmt(v: unknown): string {
  if (v == null || v === '') return '—';
  if (
    typeof v === 'string' ||
    typeof v === 'number' ||
    typeof v === 'boolean'
  ) {
    return String(v);
  }
  return JSON.stringify(v);
}

function formatSubmissionType(raw: unknown): string {
  const s = String(raw ?? '—');
  if (s === '—') return s;
  return s.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function getStatusVariant(status: string) {
  const s = status.toLowerCase();
  if (s === 'verified' || s === 'approved') return 'secondary' as const;
  if (s === 'rejected') return 'destructive' as const;
  if (s === 'submitted' || s === 'under_review') return 'default' as const;
  return 'outline' as const;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="gap-0.5">
      <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </Text>
      <Text className="text-sm text-foreground">{value}</Text>
    </View>
  );
}

function fmt2(v: unknown): string {
  if (v == null || v === '') return '—';
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v);
  return n.toFixed(2);
}

function StatBox({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-1 min-w-[46%] gap-1 rounded-xl border border-border/70 bg-card p-3">
      <Text className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </Text>
      <Text className="text-base font-semibold text-foreground">{value}</Text>
    </View>
  );
}

function SignatureStampBlock({
  signed,
  svg,
}: {
  signed: boolean;
  svg: string | null;
}) {
  return (
    <View className="gap-2 rounded-xl border border-border/70 bg-card p-3">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          Operator signature
        </Text>
        <Badge variant={signed ? 'secondary' : 'outline'}>
          {signed ? 'Signed' : 'Unsigned'}
        </Badge>
      </View>
      {svg ? (
        <View className="self-start overflow-hidden rounded-lg border border-border/60 bg-white px-3 py-2">
          <SvgXml xml={svg} width={200} height={56} />
        </View>
      ) : (
        <Text className="text-sm text-muted-foreground">
          No signature snapshot on this log.
        </Text>
      )}
    </View>
  );
}

function isHttpUrl(s: string): boolean {
  return /^https?:\/\//i.test(s.trim());
}

function EvidenceImageBlock({
  label,
  url,
  compact = false,
}: {
  label: string;
  url: unknown;
  compact?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const raw = typeof url === 'string' ? url.trim() : '';

  if (!raw) {
    return <DetailRow label={label} value="—" />;
  }

  if (!isHttpUrl(raw)) {
    return <DetailRow label={label} value={raw} />;
  }

  if (failed) {
    return (
      <View className="gap-2">
        <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
          {label}
        </Text>
        <Text className="text-sm text-destructive">
          Could not load image preview.
        </Text>
        <Text
          className="text-xs text-muted-foreground"
          numberOfLines={4}
          selectable
        >
          {raw}
        </Text>
        <Pressable onPress={() => Linking.openURL(raw)}>
          <Text className="text-sm font-semibold text-primary">Open link</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View className="gap-2">
      <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {label}
      </Text>
      <Image
        accessibilityLabel={label}
        source={{ uri: raw }}
        style={compact ? evidenceStyles.imageCompact : evidenceStyles.image}
        resizeMode="contain"
        onError={() => setFailed(true)}
      />
      <Pressable
        onPress={() => Linking.openURL(raw).catch(() => {})}
        accessibilityRole="button"
        accessibilityLabel="Open evidence image in browser"
      >
        <Text className="text-xs font-semibold text-primary">
          Open full size in browser
        </Text>
      </Pressable>
    </View>
  );
}

const evidenceStyles = StyleSheet.create({
  image: {
    width: '100%',
    height: 200,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
  },
  imageCompact: {
    width: '100%',
    maxWidth: 280,
    height: 160,
    borderRadius: 10,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    alignSelf: 'flex-start',
  },
});

const editStyles = StyleSheet.create({
  input: {
    borderWidth: 1,
    borderColor: '#cbd5e1',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    backgroundColor: '#ffffff',
    color: '#0f172a',
  },
});

function sanitizeDecimalInput(value: string): string {
  const cleaned = value.replace(/[^0-9.]/g, '');
  const [whole, ...rest] = cleaned.split('.');
  if (!rest.length) return whole;
  return `${whole}.${rest.join('').replace(/\./g, '')}`;
}

function isValidNumberInput(value: string): boolean {
  const t = value.trim();
  if (!t) return false;
  const parsed = Number(t);
  return Number.isFinite(parsed);
}

function numericFieldFromRecord(value: unknown): string {
  if (value == null || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return String(n);
}

function meterReadingEndFromRecord(record: Record<string, unknown>): string {
  const fromEnd = numericFieldFromRecord(record.meter_reading_end);
  if (fromEnd) return fromEnd;
  return numericFieldFromRecord(record.total_water_pumped);
}

function recordIdFromPayload(
  record: Record<string, unknown>,
  submission: Record<string, unknown>,
): string {
  const fromRecord = record.record_id;
  if (typeof fromRecord === 'string' && fromRecord.trim()) {
    return fromRecord.trim();
  }
  const fromSubmission = submission.record_id;
  if (typeof fromSubmission === 'string' && fromSubmission.trim()) {
    return fromSubmission.trim();
  }
  return '';
}

function bulkMeterInstalled(system: Record<string, unknown>): boolean {
  return system.bulk_meter_installed !== false;
}

export function SubmissionDetailScreen({ route }: Props) {
  const { submissionId } = route.params;
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [payload, setPayload] = useState<Awaited<
    ReturnType<typeof getSubmissionDetail>
  > | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const data = await getSubmissionDetail(submissionId);
      setPayload(data);
    } catch (e: unknown) {
      setError(getApiErrorMessage(e, 'Could not load submission.'));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [submissionId]);

  useAppRefresh(load);

  const retry = useCallback(() => {
    setLoading(true);
    load();
  }, [load]);

  useEffect(() => {
    setLoading(true);
    setPayload(null);
    load();
  }, [load]);

  const sub = (payload?.submission ?? {}) as Record<string, unknown>;
  const record = (payload?.record_data ?? {}) as Record<string, unknown>;
  const system = (record.system ?? {}) as Record<string, unknown>;
  const audit = Array.isArray(payload?.audit_trail)
    ? (payload?.audit_trail as Array<Record<string, unknown>>)
    : [];

  const statusStr = String(sub.status ?? '—');
  const canEditResubmit = statusStr.toLowerCase() === 'reverted_back';

  const signatureSvg = useMemo(() => {
    const raw = record.signature_svg_snapshot;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  }, [record.signature_svg_snapshot]);

  const isSigned = Boolean(record.signed);

  const [meterReadingStart, setMeterReadingStart] = useState('');
  const [meterReadingEnd, setMeterReadingEnd] = useState('');
  const [pumpStart, setPumpStart] = useState('');
  const [pumpEnd, setPumpEnd] = useState('');
  const [asset, setAsset] = useState<EvidenceAsset | null>(null);

  const existingImageUrl = useMemo(() => {
    const raw = record.bulk_meter_image_url;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
  }, [record.bulk_meter_image_url]);

  const resubmitRecordId = useMemo(
    () => recordIdFromPayload(record, sub),
    [record.record_id, sub.record_id],
  );

  const meterCaptureRequired = useMemo(() => {
    if (!bulkMeterInstalled(system)) return false;
    if (record.requires_bulk_meter_log === false) return false;
    if (record.requires_bulk_meter_log === true) return true;
    return bulkMeterInstalled(system);
  }, [record.requires_bulk_meter_log, system]);

  const editFormSeed = useMemo(() => {
    if (!canEditResubmit) return null;
    const pst = record.pump_start_time;
    const pet = record.pump_end_time;
    return {
      meterReadingEnd: meterReadingEndFromRecord(record),
      meterReadingStart: numericFieldFromRecord(record.meter_reading_start),
      pumpStart: typeof pst === 'string' && pst.trim() ? pst.trim() : '',
      pumpEnd: typeof pet === 'string' && pet.trim() ? pet.trim() : '',
    };
  }, [
    canEditResubmit,
    record.meter_reading_end,
    record.meter_reading_start,
    record.total_water_pumped,
    record.pump_start_time,
    record.pump_end_time,
  ]);

  useEffect(() => {
    if (!editFormSeed) return;
    setMeterReadingEnd(editFormSeed.meterReadingEnd);
    setMeterReadingStart(editFormSeed.meterReadingStart);
    setPumpStart(editFormSeed.pumpStart);
    setPumpEnd(editFormSeed.pumpEnd);
    setAsset(null);
  }, [editFormSeed, submissionId]);

  const openCamera = async () => {
    const res = await launchCamera({ mediaType: 'photo', quality: 0.8 });
    const first = res.assets?.[0];
    if (first?.uri)
      setAsset({ uri: first.uri, fileName: first.fileName, type: first.type });
  };

  const openGallery = async () => {
    const res = await launchImageLibrary({ mediaType: 'photo', quality: 0.8 });
    const first = res.assets?.[0];
    if (first?.uri)
      setAsset({ uri: first.uri, fileName: first.fileName, type: first.type });
  };

  const onEditResubmit = async () => {
    const sys = (record.system ?? {}) as Record<string, unknown>;
    const tehsil = typeof sys.tehsil === 'string' ? sys.tehsil : '';
    const village = typeof sys.village === 'string' ? sys.village : '';
    const settlement =
      typeof sys.settlement === 'string'
        ? sys.settlement
        : sys.settlement == null
        ? ''
        : String(sys.settlement);

    const year = Number(record.year);
    const month = Number(record.month);
    const day = Number((record as Record<string, unknown>).day);

    if (!resubmitRecordId) {
      RNAlert.alert(
        'Cannot resubmit',
        'Missing record id for this submission.',
      );
      return;
    }
    if (
      !tehsil ||
      !village ||
      !Number.isFinite(year) ||
      !Number.isFinite(month) ||
      !Number.isFinite(day)
    ) {
      RNAlert.alert(
        'Cannot resubmit',
        'Missing system or date information for this record.',
      );
      return;
    }

    const resolvedMeterEnd =
      meterReadingEnd.trim() || meterReadingEndFromRecord(record);
    const resolvedMeterStart =
      meterReadingStart.trim() ||
      numericFieldFromRecord(record.meter_reading_start);

    if (!meterCaptureRequired) {
      // Pump times only — no bulk meter reading required.
    } else if (!isValidNumberInput(resolvedMeterEnd)) {
      RNAlert.alert('Validation', 'Meter reading at pump stop must be numeric.');
      return;
    }
    const endVal = meterCaptureRequired
      ? Number(resolvedMeterEnd)
      : null;
    // Other logs or the pump times may have changed since this screen loaded.
    let limits: {
      previous_meter_reading_end?: unknown;
      next_meter_reading_end?: unknown;
      max_expected_increase_m3?: unknown;
    } = record;
    if (meterCaptureRequired && sys.id != null && pumpStart.trim() && pumpEnd.trim()) {
      const pad = (n: number) => String(n).padStart(2, '0');
      try {
        limits = await getWaterMeterContext({
          systemId: String(sys.id),
          logDate: `${Math.trunc(year)}-${pad(Math.trunc(month))}-${pad(Math.trunc(day))}`,
          pumpStartTime: normalizeTo24hWithSeconds(pumpStart),
          pumpEndTime: normalizeTo24hWithSeconds(pumpEnd),
          excludeRecordId: resubmitRecordId,
        });
      } catch {
        // Keep the loaded values; the server checks again on submit.
      }
    }
    const nextNum =
      limits.next_meter_reading_end != null
        ? Number(limits.next_meter_reading_end)
        : null;
    if (
      meterCaptureRequired &&
      endVal != null &&
      nextNum != null &&
      endVal >= nextNum
    ) {
      RNAlert.alert(
        'Invalid meter reading',
        `Meter reading at pump stop (${fmt2(endVal)} m³) must be less than the reading of the next log (${fmt2(nextNum)} m³), because this log is for an earlier time.`,
      );
      return;
    }
    const prevSubmitted = limits.previous_meter_reading_end;
    const prevNum =
      prevSubmitted != null && String(prevSubmitted).trim() !== ''
        ? Number(prevSubmitted)
        : null;
    const startNum = resolvedMeterStart ? Number(resolvedMeterStart) : null;
    const base =
      prevNum != null && Number.isFinite(prevNum)
        ? prevNum
        : startNum != null && Number.isFinite(startNum)
          ? startNum
          : null;
    if (
      meterCaptureRequired &&
      endVal != null &&
      base != null &&
      Number.isFinite(base) &&
      endVal <= base
    ) {
      const fmt = (n: number) =>
        new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(n);
      const label =
        prevNum != null && Number.isFinite(prevNum)
          ? 'previous pump-stop reading'
          : 'initial reading before pump start';
      RNAlert.alert(
        'Invalid meter reading',
        `Meter reading at pump stop (${fmt(endVal)} m³) must be greater than the ${label} (${fmt(base)} m³). The meter increases as water is pumped.`,
      );
      return;
    }
    if (!pumpStart.trim() || !pumpEnd.trim()) {
      RNAlert.alert('Validation', 'Select pump start and end time.');
      return;
    }
    if (
      meterCaptureRequired &&
      !asset?.uri &&
      !existingImageUrl
    ) {
      RNAlert.alert(
        'Validation',
        'Please attach a meter image (or keep existing).',
      );
      return;
    }

    const confirmed = await confirmMeterJump({
      meterReadingEnd: endVal,
      baseReading: base,
      maxIncreaseM3:
        meterCaptureRequired && limits.max_expected_increase_m3 != null
          ? Number(limits.max_expected_increase_m3)
          : null,
    });
    if (!confirmed) return;

    setSaving(true);
    try {
      if (asset) {
        await uploadEvidenceFile('water', asset, resubmitRecordId);
      }

      const input: WaterLogInput = {
        year: Math.trunc(year),
        month: Math.trunc(month),
        day: Math.trunc(day),
        tehsil,
        village,
        settlement: settlement || undefined,
        meterReadingEnd:
          endVal != null && Number.isFinite(endVal) ? endVal : null,
        meterReadingStart:
          startNum != null && Number.isFinite(startNum) ? startNum : null,
        pumpStartTime: normalizeTo24hWithSeconds(pumpStart),
        pumpEndTime: normalizeTo24hWithSeconds(pumpEnd),
      };

      await updateWaterDraftById(resubmitRecordId, input);
      await submitWaterDraftById(resubmitRecordId);

      RNAlert.alert('Submitted', 'Your changes were submitted successfully.');
      setAsset(null);
      setRefreshing(true);
      await load();
    } catch (e: unknown) {
      RNAlert.alert('Submit failed', getApiErrorMessage(e, 'Request failed.'));
    } finally {
      setSaving(false);
      setRefreshing(false);
    }
  };

  if (loading && !payload) {
    return <SubmissionDetailLoading />;
  }

  if (error && !payload?.submission) {
    return (
      <View className="flex-1 bg-muted/30 p-4">
        <Alert icon={AlertCircle} variant="destructive">
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <Button className="mt-4" onPress={retry}>
          <Text>Try again</Text>
        </Button>
      </View>
    );
  }

  return (
    // <KeyboardAvoidingView
    //   className="flex-1 bg-muted/30"
    //   style={{ flex: 1 }}
    //   behavior={Platform.OS === "ios" ? "padding" : undefined}
    //   keyboardVerticalOffset={Platform.OS === "ios" ? 64 : 0}
    // >
    <ScrollView
      className="flex-1 bg-muted/30"
      contentContainerClassName="gap-4 p-4 pb-10"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            load();
          }}
        />
      }
    >
      <LoadingOverlay
        visible={saving}
        title="Submitting…"
        message="Please wait."
      />
      {error ? (
        <Alert icon={AlertCircle} variant="destructive">
          <AlertTitle>Could not refresh</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader className="gap-2">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-lg">
              {formatSubmissionType(sub.submission_type)}
            </CardTitle>
            <Badge variant={getStatusVariant(statusStr)}>{statusStr}</Badge>
          </View>
          <Text className="font-mono text-xs text-muted-foreground">
            ID {fmt(sub.id)}
          </Text>
          <CardDescription>
            Operator: {fmt(sub.operator_name)} ({fmt(sub.operator_email)})
          </CardDescription>
        </CardHeader>
      </Card>

      {canEditResubmit ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Edit & resubmit</CardTitle>
            <CardDescription>
              Update pump times, meter reading at pump stop, and meter image, then
              resubmit.
            </CardDescription>
          </CardHeader>
          <Separator />
          <CardContent className="gap-4 pt-4">
            {meterCaptureRequired ? (
              <View className="gap-2">
                <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Meter reading at pump stop (m³)
                </Text>
                <TextInput
                  value={meterReadingEnd}
                  onChangeText={v => setMeterReadingEnd(sanitizeDecimalInput(v))}
                  keyboardType="decimal-pad"
                  placeholder={
                    meterReadingEndFromRecord(record) || 'e.g. 54381'
                  }
                  style={editStyles.input}
                />
              </View>
            ) : null}

            <View className="gap-2">
              <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Pump start
              </Text>
              <AmPmTimePickerField
                label=""
                value={pumpStart}
                onChange={setPumpStart}
                placeholder="Tap to select start time"
              />
            </View>

            <View className="gap-2">
              <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Pump end
              </Text>
              <AmPmTimePickerField
                label=""
                value={pumpEnd}
                onChange={setPumpEnd}
                placeholder="Tap to select end time"
              />
            </View>

            {meterCaptureRequired ? (
              <View className="gap-2">
                <Text className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  Meter image
                </Text>
                <Text className="text-sm text-muted-foreground">
                  Upload a new photo to update, or keep the existing one.
                </Text>
                <View className="flex-row gap-2">
                  <Button
                    variant="secondary"
                    className="flex-1"
                    onPress={openCamera}
                  >
                    <Text>Camera</Text>
                  </Button>
                  <Button
                    variant="secondary"
                    className="flex-1"
                    onPress={openGallery}
                  >
                    <Text>Gallery</Text>
                  </Button>
                </View>
                <Text className="text-xs text-muted-foreground">
                  {asset?.fileName || asset?.uri
                    ? `New: ${asset?.fileName ?? 'image'}`
                    : existingImageUrl
                    ? 'Using existing meter image on server.'
                    : 'No image selected'}
                </Text>
              </View>
            ) : null}

            <Button
              className="w-full"
              onPress={onEditResubmit}
              disabled={saving}
            >
              <Text>{saving ? 'Submitting…' : 'Resubmit'}</Text>
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Review & approval</CardTitle>
          <CardDescription>
            Remarks and who acted on this submission.
          </CardDescription>
        </CardHeader>
        <Separator />
        <CardContent className="gap-4 pt-4">
          <DetailRow label="Remarks" value={fmt(sub.remarks)} />
          <DetailRow label="Submitted at" value={formatPakistanDateTimeMedium(sub.submitted_at)} />
          <DetailRow label="Reviewed at" value={formatPakistanDateTimeMedium(sub.reviewed_at)} />
          <DetailRow label="Reviewed by" value={fmt(sub.reviewed_by_name)} />
          <DetailRow label="Approved at" value={formatPakistanDateTimeMedium(sub.approved_at)} />
          <DetailRow label="Approved by" value={fmt(sub.approved_by_name)} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            Reporting period & location
          </CardTitle>
        </CardHeader>
        <Separator />
        <CardContent className="gap-4 pt-4">
          <DetailRow label="Year" value={fmt(record.year)} />
          <DetailRow label="Month" value={fmt(record.month)} />
          <DetailRow label="Village" value={fmt(system.village)} />
          <DetailRow label="Tehsil" value={fmt(system.tehsil)} />
          <DetailRow label="Settlement" value={fmt(system.settlement)} />
          <DetailRow
            label="Facility UID"
            value={fmt(system.unique_identifier)}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Daily log</CardTitle>
          <CardDescription>
            {fmt(record.month)}/{fmt(record.year)}
            {record.day != null && String(record.day) !== ''
              ? ` · Day ${fmt(record.day)}`
              : ''}{' '}
            · Pump runtime and meter reading captured when the pump stopped.
          </CardDescription>
        </CardHeader>
        <Separator />
        <CardContent className="gap-4 pt-4">
          <View className="flex-row flex-wrap gap-3">
            <StatBox label="Pump start" value={fmt(record.pump_start_time)} />
            <StatBox label="Pump end" value={fmt(record.pump_end_time)} />
            <StatBox
              label="Operating hours"
              value={
                record.pump_operating_hours != null
                  ? `${fmt2(record.pump_operating_hours)} hrs`
                  : '—'
              }
            />
            <StatBox
              label="Meter reading at pump stop"
              value={
                record.meter_reading_end != null
                  ? `${fmt2(record.meter_reading_end)} m³`
                  : '—'
              }
            />
            <StatBox
              label="Water pumped this interval"
              value={
                record.total_water_pumped != null
                  ? `${fmt2(record.total_water_pumped)} m³`
                  : '—'
              }
            />
          </View>

          <EvidenceImageBlock
            label="Meter evidence"
            url={record.bulk_meter_image_url}
            compact
          />

          <SignatureStampBlock signed={isSigned} svg={signatureSvg} />
        </CardContent>
      </Card>

      {audit.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Activity log</CardTitle>
            <CardDescription>
              Verification steps and comments in order.
            </CardDescription>
          </CardHeader>
          <Separator />
          <CardContent className="gap-4 pt-4">
            {audit.map((entry, i) => (
              <View
                key={i}
                className="gap-1 border-b border-border/60 pb-3 last:border-0"
              >
                <View className="flex-row flex-wrap justify-between gap-1">
                  <Text className="text-sm font-semibold text-foreground">
                    {fmt(entry.action_type)}
                  </Text>
                  <Text className="text-xs text-muted-foreground">
                    {formatPakistanDateTimeMedium(entry.timestamp)}
                  </Text>
                </View>
                <Text className="text-xs text-muted-foreground">
                  {fmt(entry.performed_by)} · {fmt(entry.role)}
                </Text>
                {entry.comment ? (
                  <Text className="text-sm text-foreground">
                    {fmt(entry.comment)}
                  </Text>
                ) : null}
              </View>
            ))}
          </CardContent>
        </Card>
      )}
    </ScrollView>
  );
}
