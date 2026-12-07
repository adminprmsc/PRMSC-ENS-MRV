import { useCallback } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';

type RefreshHandler = () => Promise<unknown> | void;

const handlers = new Set<RefreshHandler>();

/** Reload the data of the screen being shown (header refresh button). */
export async function refreshVisibleScreen(): Promise<void> {
  await Promise.allSettled([...handlers].map(async h => h()));
}

/**
 * Register how a screen reloads its data while it is focused. Pass a stable
 * (useCallback) handler that doesn't discard what the user has typed.
 * `onForeground` also reloads when the app returns from the background; leave
 * it off where opening the camera would trigger a reload.
 */
export function useAppRefresh(
  handler: RefreshHandler,
  onForeground = false,
): void {
  useFocusEffect(
    useCallback(() => {
      handlers.add(handler);
      const sub = onForeground
        ? AppState.addEventListener('change', next => {
            if (next === 'active') Promise.resolve(handler()).catch(() => {});
          })
        : null;
      return () => {
        handlers.delete(handler);
        sub?.remove();
      };
    }, [handler, onForeground]),
  );
}
