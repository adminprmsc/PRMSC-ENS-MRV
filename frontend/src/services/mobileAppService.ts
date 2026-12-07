import api from "../api/api";

export type PublicMobileAppRelease = {
  version: string;
  notes: string | null;
  file_size: number;
  published_at: string;
};

export type MobileAppRelease = PublicMobileAppRelease & {
  id: string;
  file_url: string;
  is_active: boolean;
  is_current: boolean;
  published_by_name: string | null;
};

export async function getLatestMobileApp() {
  const { data } = await api.get<{ release: PublicMobileAppRelease | null }>(
    "/mobile-app/latest",
  );
  return data.release;
}

/** Always serves the current version. */
export const mobileAppDownloadUrl = `${api.defaults.baseURL ?? "/api"}/mobile-app/download`;

export async function listMobileAppReleases() {
  const { data } = await api.get<{ releases: MobileAppRelease[] }>(
    "/mobile-app/releases",
  );
  return data.releases ?? [];
}

export async function publishMobileApp(
  input: { file: File; version: string; notes: string },
  onProgress: (percent: number) => void,
) {
  const form = new FormData();
  form.append("version", input.version);
  form.append("notes", input.notes);
  form.append("file", input.file);
  await api.post("/mobile-app/releases", form, {
    headers: { "Content-Type": "multipart/form-data" },
    timeout: 10 * 60 * 1000,
    onUploadProgress: (e) => {
      const total = e.total || input.file.size;
      onProgress(Math.min(100, Math.round(((e.loaded ?? 0) / total) * 100)));
    },
  });
}

export async function setMobileAppReleaseActive(id: string, active: boolean) {
  await api.post(
    `/mobile-app/releases/${encodeURIComponent(id)}/${active ? "restore" : "withdraw"}`,
  );
}

export function formatFileSize(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
