import React, { useEffect } from 'react';
import { formatPakistanDateTimeMedium } from '../../utils/pakistanTime';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import NetInfo from '@react-native-community/netinfo';
import { FileText, Inbox } from 'lucide-react-native';

import type { RootStackParamList } from '../../navigation/types';
import { useAuth } from '../../auth/AuthContext';
import { drainQueue, getQueue } from '../../offline/queue';
import {
  formatQueueItemLocation,
  getQueueTypeLabel,
  isDraftQueueItem,
} from '../../offline/queueDisplay';
import type { QueueItem } from '../../types/operator';
import { getWaterSystems } from '../../api/operator';
import { Button } from '../../components/ui/button';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '../../components/ui/card';
import { Separator } from '../../components/ui/separator';
import { Text } from '../../components/ui/text';
import { AppVersionInfo } from '../../lib/appVersion';
import { useAppRefresh } from '../../lib/appRefresh';
import { getApiErrorMessage } from '../../lib/api-error';
import { HomeAssignmentsLoading } from '../shared/screenSkeletons';

type Props = NativeStackScreenProps<RootStackParamList, 'Home'>;

function HomeSection({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <View className="mb-4 overflow-hidden rounded-2xl border border-border/70 bg-card shadow-sm shadow-black/[0.06]">
      <View className="border-b border-border/60 bg-muted/50 px-3 py-2.5">
        <Text className="text-[11px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
          {title}
        </Text>
        {hint ? (
          <Text className="mt-1 text-[11px] leading-4 text-muted-foreground">
            {hint}
          </Text>
        ) : null}
      </View>
      <View className="p-3">{children}</View>
    </View>
  );
}

function HomeTile({
  icon,
  title,
  subtitle,
  onPress,
  accessibilityLabel,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
  onPress: () => void;
  accessibilityLabel: string;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      className="min-h-[104px] flex-1 rounded-xl border border-border/70 bg-background p-3 active:bg-muted/80"
      style={({ pressed }) => [pressed && styles.tilePressed]}
    >
      <View className="mb-2 items-center justify-center self-center rounded-2xl border border-border/40 bg-muted/60 p-3">
        {icon}
      </View>
      <Text
        className="text-center text-[13px] font-bold leading-snug text-foreground"
        numberOfLines={3}
      >
        {title}
      </Text>
      {subtitle ? (
        <Text
          className="mt-1 text-center text-[11px] leading-4 text-muted-foreground"
          numberOfLines={2}
        >
          {subtitle}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function HomeScreen({ navigation }: Props) {
  const { user, logout } = useAuth();
  const [queuedCount, setQueuedCount] = React.useState(0);
  const [queuedItems, setQueuedItems] = React.useState<QueueItem[]>([]);
  const [syncMessage, setSyncMessage] = React.useState('');
  const [assignedSystems, setAssignedSystems] = React.useState<
    Array<Record<string, unknown>>
  >([]);
  const [assignmentsLoading, setAssignmentsLoading] = React.useState(true);
  const [assignmentsError, setAssignmentsError] = React.useState('');

  const refreshQueueCount = React.useCallback(async () => {
    const items = await getQueue();
    setQueuedCount(items.length);
    setQueuedItems(items.slice(0, 3));
  }, []);

  const runQueueSync = React.useCallback(async () => {
    try {
      const result = await drainQueue();
      await refreshQueueCount();
      if (result.synced > 0) {
        setSyncMessage(
          `Synced ${result.synced} queued item${result.synced > 1 ? 's' : ''}.`,
        );
      } else if (result.retained > 0) {
        setSyncMessage('Queue still pending. Will retry automatically.');
      } else if (result.dropped > 0) {
        setSyncMessage(
          `Dropped ${result.dropped} invalid queued submission${
            result.dropped > 1 ? 's' : ''
          }.`,
        );
      } else {
        setSyncMessage('');
      }
    } catch {
      setSyncMessage('Sync check failed. Queue is kept safely for retry.');
    }
  }, [refreshQueueCount]);

  useEffect(() => {
    runQueueSync().catch(() => {});
    const unsub = NetInfo.addEventListener(state => {
      const online = Boolean(
        state.isConnected && state.isInternetReachable !== false,
      );
      if (online) {
        runQueueSync().catch(() => {});
      } else {
        refreshQueueCount().catch(() => {});
      }
    });
    return () => unsub();
  }, [refreshQueueCount, runQueueSync]);

  const [refreshing, setRefreshing] = React.useState(false);

  const loadAssignments = React.useCallback(async () => {
    setAssignmentsLoading(true);
    setAssignmentsError('');
    try {
      const systems = (await getWaterSystems()) as Array<
        Record<string, unknown>
      >;
      setAssignedSystems(systems ?? []);
    } catch (e: unknown) {
      setAssignmentsError(
        getApiErrorMessage(e, 'Could not load assigned water systems.'),
      );
      setAssignedSystems([]);
    } finally {
      setAssignmentsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAssignments().catch(() => {});
  }, [loadAssignments]);

  /** Update in place; a failed refresh keeps what is already on screen. */
  const refreshAll = React.useCallback(async () => {
    await Promise.all([
      runQueueSync(),
      getWaterSystems()
        .then(systems => {
          setAssignedSystems(
            (systems ?? []) as Array<Record<string, unknown>>,
          );
          setAssignmentsError('');
        })
        .catch(() => {
          setSyncMessage('Could not refresh. Check your connection.');
        }),
    ]);
  }, [runQueueSync]);

  useAppRefresh(refreshAll, true);

  // Coming back to Home (not the first time it opens) picks up new assignments.
  const openedOnce = React.useRef(false);
  useFocusEffect(
    React.useCallback(() => {
      if (openedOnce.current) refreshAll().catch(() => {});
      openedOnce.current = true;
    }, [refreshAll]),
  );

  const onPullRefresh = () => {
    setRefreshing(true);
    refreshAll()
      .catch(() => {})
      .finally(() => setRefreshing(false));
  };

  return (
    <View className="flex-1 bg-muted/30">
      <ScrollView
        className="flex-1"
        contentContainerClassName="p-4 pb-8"
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onPullRefresh} />
        }
      >
        <Text className="mb-4 text-2xl font-extrabold tracking-tight text-foreground">
          Welcome{user?.name ? `, ${user.name}` : ''}
        </Text>
        <Text className="mb-4 mt-1 text-sm leading-5 text-muted-foreground">
          Tap an icon below. Offline entries sync when you are online.
        </Text>

        {!!syncMessage && (
          <Card className="mb-3 border-primary/30 bg-primary/5 py-2">
            <CardContent className="py-2">
              <Text className="text-xs font-medium text-primary">
                {syncMessage}
              </Text>
            </CardContent>
          </Card>
        )}

        <HomeSection title="My assignments" hint="">
          {assignmentsLoading ? (
            <HomeAssignmentsLoading />
          ) : assignmentsError ? (
            <Card className="border-destructive/40">
              <CardContent className="py-4">
                <Text className="text-destructive text-sm">
                  {assignmentsError}
                </Text>
                <Pressable
                  onPress={() => loadAssignments().catch(() => {})}
                  className="mt-3"
                >
                  <Text className="text-primary font-semibold">Try again</Text>
                </Pressable>
              </CardContent>
            </Card>
          ) : assignedSystems.length === 0 ? (
            <Card className="border-border/70 bg-background">
              <CardContent className="py-4">
                <Text className="text-foreground text-sm font-semibold">
                  No assigned water systems
                </Text>
                <Text className="text-muted-foreground mt-1 text-xs">
                  Contact your Tehsil Manager to assign a water system to your
                  account.
                </Text>
              </CardContent>
            </Card>
          ) : (
            <View className="gap-2">
              {assignedSystems.slice(0, 3).map(s => {
                const id = String(s.id ?? '');
                const tehsil = String(s.tehsil ?? '');
                const village = String(s.village ?? '');
                const settlement =
                  s.settlement != null ? String(s.settlement) : '';
                const uid =
                  s.unique_identifier != null
                    ? String(s.unique_identifier)
                    : '';
                const label = [tehsil, village, settlement]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <Card
                    key={id || uid}
                    className="border-border/70 bg-background"
                  >
                    <CardContent className="py-3">
                      <View className="flex-row items-start justify-between gap-3">
                        <View className="min-w-0 flex-1">
                          <Text
                            className="font-semibold text-foreground"
                            numberOfLines={2}
                          >
                            {label || 'Assigned water system'}
                          </Text>
                          {uid ? (
                            <Text
                              className="text-muted-foreground mt-1 font-mono text-xs"
                              numberOfLines={1}
                            >
                              {uid}
                            </Text>
                          ) : null}
                        </View>
                        <Button
                          variant="secondary"
                          onPress={() =>
                            navigation.navigate('WaterLog', {
                              systemId: id,
                              facilityLabel: label,
                            })
                          }
                        >
                          Log
                        </Button>
                      </View>
                    </CardContent>
                  </Card>
                );
              })}

              <Button
                variant="outline"
                onPress={() => navigation.navigate('Assignments')}
              >
                View all assignments
              </Button>
            </View>
          )}
        </HomeSection>

        <HomeSection title="Records" hint="">
          <View className="flex-row gap-2">
            <HomeTile
              icon={<Inbox color="#6d28d9" size={26} strokeWidth={2} />}
              title="My submissions"
              subtitle="Verification status"
              accessibilityLabel="My submissions"
              onPress={() => navigation.navigate('MySubmissions')}
            />
            <HomeTile
              icon={<FileText color="#475569" size={26} strokeWidth={2} />}
              title="Saved drafts"
              subtitle="Server + offline queue"
              accessibilityLabel="Saved drafts"
              onPress={() => navigation.navigate('Drafts')}
            />
          </View>
        </HomeSection>

        {!!queuedCount && (
          <Card className="mb-3 border-amber-300/90 bg-amber-50 py-2">
            <CardContent className="py-2">
              <Text className="text-xs font-semibold text-amber-900">
                {queuedCount} offline {queuedCount === 1 ? 'item' : 'items'} waiting to sync.
              </Text>
              <Text className="mt-1 text-[11px] leading-4 text-amber-800/90">
                Submissions and drafts saved while offline upload automatically when you are online.
              </Text>
            </CardContent>
          </Card>
        )}

        {!!queuedItems.length && (
          <Card className="mb-2 overflow-hidden rounded-2xl border border-border/70 py-0">
            <CardHeader className="border-b border-border/50 bg-muted/40 py-2">
              <CardTitle className="text-sm font-bold">Sync queue</CardTitle>
            </CardHeader>
            <CardContent className="gap-0 pt-0">
              {queuedItems.map((item, idx) => (
                <View key={item.id}>
                  {idx > 0 ? <Separator /> : null}
                  <View className="gap-0.5 py-2.5">
                    <View className="flex-row items-center justify-between gap-2">
                      <Text className="shrink font-semibold text-foreground">
                        {getQueueTypeLabel(item.type)}
                      </Text>
                      <Text className="text-muted-foreground text-xs">
                        {formatPakistanDateTimeMedium(item.createdAt)}
                      </Text>
                    </View>
                    <Text className="text-muted-foreground text-[11px]" numberOfLines={2}>
                      {formatQueueItemLocation(item)}
                    </Text>
                    {isDraftQueueItem(item) ? (
                      <Text className="text-[10px] font-medium text-amber-800">
                        Offline draft — pending sync
                      </Text>
                    ) : (
                      <Text className="text-[10px] font-medium text-amber-800">
                        Offline submission — pending sync
                      </Text>
                    )}
                  </View>
                </View>
              ))}
              {queuedCount > queuedItems.length ? (
                <Text className="text-muted-foreground pb-2 text-xs font-medium">
                  +{queuedCount - queuedItems.length} more
                </Text>
              ) : null}
            </CardContent>
          </Card>
        )}

        <Button
          variant="ghost"
          className="mt-3"
          onPress={() => {
            logout().catch(() => {});
          }}
        >
          Logout
        </Button>
        <AppVersionInfo />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  tilePressed: {
    opacity: 0.88,
  },
});
