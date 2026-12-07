import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { toast } from "sonner";
import { Copy, Loader2, MessageCircle, Smartphone, Upload } from "lucide-react";
import {
  DataListCard,
  DataTableEmpty,
  DataTableHead,
  DataTableHeader,
  DataTableWrap,
  PageHeader,
  PageShell,
  Table,
  TableBody,
  TableCell,
  TableRow,
} from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Textarea } from "@/components/ui/textarea";
import { publicRoutes } from "@/constants/routes";
import { getApiErrorMessage } from "@/lib/api-error";
import { copyText } from "@/lib/copyText";
import {
  formatFileSize,
  listMobileAppReleases,
  publishMobileApp,
  setMobileAppReleaseActive,
  type MobileAppRelease,
} from "@/services/mobileAppService";
import { formatPakistanDateTime } from "@/utils/pakistanTime";

const MAX_BYTES = 200 * 1024 * 1024;

/** Manager Operations: publish the operator app and share its download link. */
export default function MobileAppPage() {
  const [rows, setRows] = useState<MobileAppRelease[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [version, setVersion] = useState("");
  const [notes, setNotes] = useState("");
  const [file, setFile] = useState<File | null>(null);
  /** null = not publishing. */
  const [percent, setPercent] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const link = `${window.location.origin}${publicRoutes.mobileApp}`;
  const current = rows.find((r) => r.is_current);
  const publishing = percent !== null;

  const load = useCallback(async () => {
    try {
      setRows(await listMobileAppReleases());
      setLoadError("");
    } catch (e) {
      setLoadError(getApiErrorMessage(e, "Could not load app versions"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onCopy = async () => {
    if (await copyText(link)) toast.success("Link copied");
    else toast.error("Could not copy. Select the link and copy it manually.");
  };

  const onPublish = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    if (!/\.apk$/i.test(file.name)) {
      toast.error("Only Android .apk files can be published");
      return;
    }
    if (file.size > MAX_BYTES) {
      toast.error("The APK is too large (max 200 MB)");
      return;
    }
    setPercent(0);
    try {
      await publishMobileApp(
        { file, version: version.trim(), notes: notes.trim() },
        setPercent,
      );
      toast.success(`Version ${version.trim()} published`);
      setVersion("");
      setNotes("");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      await load();
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not publish the app"));
    } finally {
      setPercent(null);
    }
  };

  const onToggle = async (r: MobileAppRelease) => {
    if (
      r.is_active &&
      !window.confirm(
        `Withdraw version ${r.version}? The download link will stop offering it.`,
      )
    )
      return;
    setBusyId(r.id);
    try {
      await setMobileAppReleaseActive(r.id, !r.is_active);
      await load();
    } catch (err) {
      toast.error(getApiErrorMessage(err, "Could not update this version"));
    } finally {
      setBusyId("");
    }
  };

  return (
    <PageShell>
      <PageHeader
        icon={<Smartphone />}
        title="Mobile app"
        description="Publish the operator app and share its download link with your team."
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Share with your team</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {current ? (
            <>
              <p className="text-sm text-muted-foreground">
                Always downloads the latest version, now{" "}
                <span className="font-medium text-foreground">
                  {current.version}
                </span>
                . No sign-in needed.
              </p>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  readOnly
                  value={link}
                  aria-label="Download link"
                  onFocus={(e) => e.target.select()}
                />
                <Button type="button" onClick={() => void onCopy()}>
                  <Copy className="size-4" /> Copy link
                </Button>
                <a
                  className={buttonVariants({ variant: "outline" })}
                  href={`https://wa.me/?text=${encodeURIComponent(
                    `MRV Operator app version ${current.version}. Download: ${link}`,
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <MessageCircle className="size-4" /> WhatsApp
                </a>
              </div>
            </>
          ) : (
            <p className="text-sm text-muted-foreground">
              {loading
                ? "Loading…"
                : "Publish a version to get the download link."}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Publish a new version</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={(e) => void onPublish(e)}>
            <fieldset
              disabled={publishing}
              className="grid gap-4 sm:grid-cols-2"
            >
              <div className="space-y-1.5">
                <Label htmlFor="app-file">App file (.apk)</Label>
                <Input
                  id="app-file"
                  ref={fileRef}
                  type="file"
                  accept=".apk,application/vnd.android.package-archive"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
                {file ? (
                  <p className="text-xs text-muted-foreground">
                    {formatFileSize(file.size)}
                  </p>
                ) : null}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-version">Version</Label>
                <Input
                  id="app-version"
                  placeholder="e.g. 6.0"
                  maxLength={30}
                  required
                  value={version}
                  onChange={(e) => setVersion(e.target.value)}
                />
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="app-notes">What changed (optional)</Label>
                <Textarea
                  id="app-notes"
                  rows={3}
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                />
              </div>
              {publishing ? (
                <div className="space-y-1 sm:col-span-2" role="status">
                  <Progress value={percent} />
                  <p className="text-xs text-muted-foreground">
                    {percent < 100
                      ? `Uploading… ${percent}%`
                      : "Saving to storage. Keep this page open."}
                  </p>
                </div>
              ) : null}
              <div className="sm:col-span-2">
                <Button type="submit" disabled={!file || !version.trim()}>
                  {publishing ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Upload className="size-4" />
                  )}
                  Publish
                </Button>
              </div>
            </fieldset>
          </form>
        </CardContent>
      </Card>

      <DataListCard
        title="Versions"
        count={rows.length}
        loading={loading}
        skeletonRows={3}
      >
        <DataTableWrap>
          <Table>
            <DataTableHeader>
              <DataTableHead>Version</DataTableHead>
              <DataTableHead>Published</DataTableHead>
              <DataTableHead>Size</DataTableHead>
              <DataTableHead>What changed</DataTableHead>
              <DataTableHead>
                <span className="sr-only">Actions</span>
              </DataTableHead>
            </DataTableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <DataTableEmpty
                  colSpan={5}
                  message={loadError || "No versions published yet."}
                />
              ) : (
                rows.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell className="font-medium">
                      {r.version}{" "}
                      {r.is_current ? (
                        <Badge>Current</Badge>
                      ) : r.is_active ? null : (
                        <Badge variant="outline">Withdrawn</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-sm">
                      {formatPakistanDateTime(r.published_at)}
                      <div className="text-xs text-muted-foreground">
                        {r.published_by_name ?? ""}
                      </div>
                    </TableCell>
                    <TableCell className="text-sm tabular-nums">
                      {formatFileSize(r.file_size)}
                    </TableCell>
                    <TableCell className="max-w-sm whitespace-pre-wrap text-sm">
                      {r.notes ?? "—"}
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busyId !== ""}
                        onClick={() => void onToggle(r)}
                      >
                        {busyId === r.id ? (
                          <Loader2 className="size-4 animate-spin" />
                        ) : null}
                        {r.is_active ? "Withdraw" : "Restore"}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </DataTableWrap>
      </DataListCard>
    </PageShell>
  );
}
