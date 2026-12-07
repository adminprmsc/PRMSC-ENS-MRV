import React, {
  createContext,
  useContext,
  useEffect,
  useState,
} from 'react';
import { Alert, AppState, Linking, Pressable, View } from 'react-native';
import axios from 'axios';

import { Text } from '../components/ui/text';
import { API_URL } from '../config/env';
import { formatPakistanDate } from '../utils/pakistanTime';
import { isNewerVersion } from '../utils/version';

/** Passed in by MainActivity when the app starts. */
export type InstalledApp = {
  appVersion?: string;
  /** When this version was installed on the phone (ms since epoch). */
  appInstalledAt?: number;
};

type LatestApp = { version: string; published_at: string };

const InstalledAppContext = createContext<InstalledApp>({});
export const InstalledAppProvider = InstalledAppContext.Provider;

function useLatestApp(): LatestApp | null {
  const [latest, setLatest] = useState<LatestApp | null>(null);
  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        // Public, so not apiClient: that signs the user out on an old session.
        const { data } = await axios.get<{ release: LatestApp | null }>(
          `${API_URL}/mobile-app/latest`,
          { timeout: 15000 },
        );
        if (mounted) setLatest(data?.release ?? null);
      } catch {
        // Offline: the installed version is still shown.
      }
    };
    load();
    const sub = AppState.addEventListener('change', next => {
      if (next === 'active') load();
    });
    return () => {
      mounted = false;
      sub.remove();
    };
  }, []);
  return latest;
}

/** Installed version and date, plus a download link when a newer one exists. */
export function AppVersionInfo() {
  const { appVersion, appInstalledAt } = useContext(InstalledAppContext);
  const latest = useLatestApp();
  if (!appVersion) return null;

  const updateAvailable =
    latest != null && isNewerVersion(latest.version, appVersion);

  const onDownload = () => {
    Linking.openURL(`${API_URL}/mobile-app/download`).catch(() =>
      Alert.alert('Download', 'Could not open the download. Try again.'),
    );
  };

  return (
    <View className="items-center gap-1 px-4 py-2">
      <Text className="text-center text-xs font-semibold text-foreground">
        App version {appVersion}
      </Text>
      {appInstalledAt ? (
        <Text className="text-center text-[11px] text-muted-foreground">
          Installed on{' '}
          {formatPakistanDate(new Date(appInstalledAt).toISOString())}
        </Text>
      ) : null}
      {updateAvailable ? (
        <Pressable
          onPress={onDownload}
          accessibilityRole="button"
          accessibilityLabel={`Download version ${latest.version}`}
          className="mt-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 active:opacity-70"
        >
          <Text className="text-center text-xs font-semibold text-amber-900">
            New version {latest.version} available. Tap to download
          </Text>
          <Text className="text-center text-[11px] text-amber-800">
            Released on {formatPakistanDate(latest.published_at)}
          </Text>
        </Pressable>
      ) : latest?.version === appVersion ? (
        <Text className="text-center text-[11px] text-green-700">
          You have the latest version
        </Text>
      ) : null}
    </View>
  );
}
