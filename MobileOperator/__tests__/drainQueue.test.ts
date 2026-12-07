const mockStore: Record<string, string> = {};
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: async (k: string) => mockStore[k] ?? null,
    setItem: async (k: string, v: string) => {
      mockStore[k] = v;
    },
    removeItem: async (k: string) => {
      delete mockStore[k];
    },
  },
}));
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    fetch: async () => ({ isConnected: true, isInternetReachable: true }),
  },
}));
jest.mock('../src/api/operator', () => ({
  saveWaterSupplyData: jest.fn(
    () => new Promise<void>(resolve => setTimeout(() => resolve(), 10)),
  ),
  saveWaterSupplyDraft: jest.fn(),
  uploadEvidenceFile: jest.fn(),
}));

import { saveWaterSupplyData } from '../src/api/operator';
import { drainQueue, enqueue, getQueue } from '../src/offline/queue';

const add = (id: string) =>
  enqueue({
    id,
    type: 'water',
    payload: { year: 2026, month: 12, day: 1, noBulkMeterInstalled: true },
    evidence: null,
    createdAt: '2026-12-01T00:00:00Z',
    idempotencyKey: id,
  } as unknown as Parameters<typeof enqueue>[0]);

it('sends each queued log once when several syncs start together', async () => {
  await add('a');
  await Promise.all([drainQueue(), drainQueue(), drainQueue()]);
  expect(saveWaterSupplyData).toHaveBeenCalledTimes(1);
  expect(await getQueue()).toHaveLength(0);

  await add('b'); // a later sync still runs
  await drainQueue();
  expect(saveWaterSupplyData).toHaveBeenCalledTimes(2);
});
