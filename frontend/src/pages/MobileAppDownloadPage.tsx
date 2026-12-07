import { useCallback, useEffect, useState } from "react";
import { Download } from "lucide-react";
import companyLogo from "@/assets/company-logo.png";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import {
  formatFileSize,
  getLatestMobileApp,
  mobileAppDownloadUrl,
  type PublicMobileAppRelease,
} from "@/services/mobileAppService";
import { formatPakistanDateTime } from "@/utils/pakistanTime";

/** Public page behind the shared link; opened mostly on operators' phones. */
export default function MobileAppDownloadPage() {
  const [release, setRelease] = useState<PublicMobileAppRelease | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  const load = useCallback(async () => {
    setState("loading");
    try {
      setRelease(await getLatestMobileApp());
      setState("ready");
    } catch {
      setState("error");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-muted/30 p-4">
      <Card className="w-full max-w-md">
        <CardContent className="space-y-5 p-6">
          <div className="space-y-2 text-center">
            <img src={companyLogo} alt="" className="mx-auto h-14 w-auto" />
            <h1 className="text-xl font-semibold">MRV Operator app</h1>
          </div>

          {state === "loading" ? (
            <p className="text-center text-sm text-muted-foreground">
              Loading…
            </p>
          ) : state === "error" ? (
            <div className="space-y-3 text-center">
              <p className="text-sm">
                Could not load the app. Check your internet connection.
              </p>
              <Button variant="outline" onClick={() => void load()}>
                Try again
              </Button>
            </div>
          ) : !release ? (
            <p className="text-center text-sm text-muted-foreground">
              The app isn't available to download yet.
            </p>
          ) : (
            <>
              <div className="space-y-2 text-center">
                <a
                  href={mobileAppDownloadUrl}
                  className={cn(buttonVariants({ size: "lg" }), "w-full")}
                >
                  <Download className="size-4" /> Download version{" "}
                  {release.version}
                </a>
                <p className="text-xs text-muted-foreground">
                  Android · {formatFileSize(release.file_size)} ·{" "}
                  {formatPakistanDateTime(release.published_at)}
                </p>
              </div>
              {release.notes ? (
                <div className="text-sm">
                  <h2 className="mb-1 font-medium">What changed</h2>
                  <p className="whitespace-pre-wrap text-muted-foreground">
                    {release.notes}
                  </p>
                </div>
              ) : null}
              <div className="text-sm">
                <h2 className="mb-1 font-medium">How to install</h2>
                <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
                  <li>
                    If you use the app already, sync your offline logs first.
                  </li>
                  <li>Tap Download, then open the file.</li>
                  <li>If Android asks, allow installs from your browser.</li>
                  <li>
                    Tap Install or Update. Don't uninstall the old app, or
                    unsynced logs will be lost.
                  </li>
                </ol>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
