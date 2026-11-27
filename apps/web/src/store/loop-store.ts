import { create } from 'zustand';
import { RunStatus } from '@loopos/shared';
import type { LoopConfig, RunRecord, RunSummary, RunStreamEvent } from '@loopos/shared';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';

export function isTerminalRunStatus(status: RunStatus): boolean {
  return (
    status === RunStatus.SUCCEEDED ||
    status === RunStatus.FAILED_BUDGET ||
    status === RunStatus.FAILED_ITERATIONS ||
    status === RunStatus.CANCELLED ||
    status === RunStatus.ERROR
  );
}

export interface LoopStore {
  loops: LoopConfig[];
  loopsLoading: boolean;
  runsByLoop: Record<string, RunSummary[]>;
  activeRun?: RunRecord;
  socket?: WebSocket;
  pollTimer?: number;
  fetchLoops: () => Promise<void>;
  fetchRunsForLoop: (loopId: string) => Promise<RunSummary[]>;
  createLoop: (config: Omit<LoopConfig, 'id' | 'schemaVersion'>) => Promise<LoopConfig>;
  deleteLoop: (loopId: string) => Promise<void>;
  startRun: (loopId: string) => Promise<string>;
  loadRun: (runId: string) => Promise<RunRecord | undefined>;
  cancelRun: (runId: string) => Promise<void>;
  resetActiveRun: () => void;
}

export const useLoopStore = create<LoopStore>((set, get) => {
  const clearConnection = () => {
    const { socket, pollTimer } = get();
    if (pollTimer !== undefined) {
      window.clearInterval(pollTimer);
    }
    if (socket) {
      try { socket.close(); } catch { /* ignore */ }
    }
    set({ socket: undefined, pollTimer: undefined });
  };

  const startPollingFallback = (runId: string) => {
    const existing = get().pollTimer;
    if (existing !== undefined) {
      window.clearInterval(existing);
    }

    const timerId = window.setInterval(async () => {
      const current = get().activeRun;
      if (!current || current.id !== runId || isTerminalRunStatus(current.status)) {
        window.clearInterval(timerId);
        if (get().pollTimer === timerId) set({ pollTimer: undefined });
        return;
      }

      try {
        const res = await fetch(`${API_BASE}/runs/${runId}`);
        if (!res.ok) return;
        const latest = (await res.json()) as RunRecord;
        if (get().activeRun?.id === runId) {
          set({ activeRun: latest });
          if (isTerminalRunStatus(latest.status)) {
            window.clearInterval(timerId);
            set({ pollTimer: undefined });
            void get().fetchRunsForLoop(latest.loopId);
          }
        }
      } catch (err) {
        console.error('Polling fallback error:', err);
      }
    }, 2500);

    set({ pollTimer: timerId });
  };

  const connectRunStream = (runId: string) => {
    const wsHost = API_BASE ? new URL(API_BASE).host : window.location.host;
    const wsProtocol = API_BASE
      ? (new URL(API_BASE).protocol === 'https:' ? 'wss:' : 'ws:')
      : (window.location.protocol === 'https:' ? 'wss:' : 'ws:');
    const wsUrl = `${wsProtocol}//${wsHost}/runs/${runId}/stream`;
    const socket = new WebSocket(wsUrl);

    socket.onopen = async () => {
      // Sync state right after WS open so events fired before connect are never missed
      try {
        const res = await fetch(`${API_BASE}/runs/${runId}`);
        if (res.ok && get().activeRun?.id === runId) {
          const synced = (await res.json()) as RunRecord;
          set({ activeRun: synced });
          if (isTerminalRunStatus(synced.status)) {
            socket.close();
          }
        }
      } catch {
        /* non-fatal */
      }
    };

    socket.onmessage = (event) => {
      const streamEvent = JSON.parse(event.data) as RunStreamEvent;
      const activeRun = get().activeRun;
      if (!activeRun || activeRun.id !== runId) return;

      if (streamEvent.type === 'status') {
        set({
          activeRun: {
            ...activeRun,
            status: streamEvent.status,
            retryCount: streamEvent.retryAttempt ?? activeRun.retryCount,
            lastError: streamEvent.errorReason ?? activeRun.lastError,
          },
        });
      } else if (streamEvent.type === 'iteration') {
        const iteration = streamEvent.iteration;
        const exists = activeRun.iterations.some(it => it.id === iteration.id);
        const updatedIterations = exists
          ? activeRun.iterations.map(it => (it.id === iteration.id ? iteration : it))
          : [...activeRun.iterations, iteration];

        const totalCostUsd = updatedIterations.reduce((sum, it) => sum + it.costUsd, 0);
        const totalTokens = updatedIterations.reduce((sum, it) => sum + it.totalTokens, 0);

        set({
          activeRun: {
            ...activeRun,
            iterations: updatedIterations,
            totalCostUsd,
            totalTokens,
          },
        });
      } else if (streamEvent.type === 'anomaly') {
        const { anomalyType, iterationNumber } = streamEvent;
        const updatedIterations = activeRun.iterations.map(it =>
          it.iterationNumber === iterationNumber ? { ...it, anomalyType } : it,
        );

        set({
          activeRun: {
            ...activeRun,
            iterations: updatedIterations,
          },
        });
      } else if (streamEvent.type === 'done') {
        set({ activeRun: streamEvent.run });
        socket.close();
        void get().fetchRunsForLoop(streamEvent.run.loopId);
      }
    };

    socket.onclose = () => {
      if (get().socket === socket) {
        set({ socket: undefined });
      }
      const current = get().activeRun;
      if (current && current.id === runId && !isTerminalRunStatus(current.status)) {
        startPollingFallback(runId);
      }
    };

    socket.onerror = (err) => {
      console.error('Run WebSocket error:', err);
    };

    set({ socket });
  };

  return {
    loops: [],
    loopsLoading: false,
    runsByLoop: {},
    activeRun: undefined,
    socket: undefined,
    pollTimer: undefined,

    fetchLoops: async () => {
      set({ loopsLoading: true });
      try {
        const res = await fetch(`${API_BASE}/loops`);
        if (!res.ok) throw new Error('Failed to fetch loops');
        const data = (await res.json()) as LoopConfig[];
        set({ loops: data });
      } catch (err) {
        console.error('fetchLoops error:', err);
      } finally {
        set({ loopsLoading: false });
      }
    },

    fetchRunsForLoop: async (loopId) => {
      try {
        const res = await fetch(`${API_BASE}/loops/${loopId}/runs`);
        if (!res.ok) throw new Error('Failed to fetch loop runs');
        const runs = (await res.json()) as RunSummary[];
        set(state => ({
          runsByLoop: {
            ...state.runsByLoop,
            [loopId]: runs,
          },
        }));
        return runs;
      } catch (err) {
        console.error('fetchRunsForLoop error:', err);
        return [];
      }
    },

    createLoop: async (config) => {
      const res = await fetch(`${API_BASE}/loops`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(config),
      });

      if (!res.ok) {
        const text = await res.text();
        console.error('API Error:', text);
        throw new Error(text || 'Failed to create loop');
      }

      const created = (await res.json()) as LoopConfig;
      set(state => ({
        loops: [created, ...state.loops],
      }));
      return created;
    },

    deleteLoop: async (loopId) => {
      const res = await fetch(`${API_BASE}/loops/${loopId}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Failed to delete loop');
      }
      const activeRun = get().activeRun;
      if (activeRun?.loopId === loopId) {
        clearConnection();
        set({ activeRun: undefined });
      }
      set(state => {
        const nextRuns = { ...state.runsByLoop };
        delete nextRuns[loopId];
        return {
          loops: state.loops.filter(l => l.id !== loopId),
          runsByLoop: nextRuns,
        };
      });
    },

    startRun: async (loopId) => {
      clearConnection();
      set({ activeRun: undefined });

      const runRes = await fetch(`${API_BASE}/loops/${loopId}/run`, {
        method: 'POST',
      });

      if (!runRes.ok) {
        const err = await runRes.json();
        throw new Error(err.error || 'Failed to start run');
      }

      const { runId } = (await runRes.json()) as { runId: string };

      const stateRes = await fetch(`${API_BASE}/runs/${runId}`);
      if (stateRes.ok) {
        const initialRun = (await stateRes.json()) as RunRecord;
        set({ activeRun: initialRun });
        if (!isTerminalRunStatus(initialRun.status)) {
          connectRunStream(runId);
        }
      } else {
        connectRunStream(runId);
      }

      void get().fetchRunsForLoop(loopId);
      return runId;
    },

    loadRun: async (runId) => {
      clearConnection();
      try {
        const res = await fetch(`${API_BASE}/runs/${runId}`);
        if (!res.ok) return undefined;
        const run = (await res.json()) as RunRecord;
        set({ activeRun: run });
        if (!isTerminalRunStatus(run.status)) {
          connectRunStream(runId);
        }
        return run;
      } catch (err) {
        console.error('loadRun error:', err);
        return undefined;
      }
    },

    cancelRun: async (runId) => {
      const res = await fetch(`${API_BASE}/runs/${runId}/cancel`, {
        method: 'POST',
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(text || 'Failed to cancel run');
      }
      const cancelled = (await res.json()) as RunRecord;
      clearConnection();
      set({ activeRun: cancelled });
      void get().fetchRunsForLoop(cancelled.loopId);
    },

    resetActiveRun: () => {
      clearConnection();
      set({ activeRun: undefined });
    },
  };
});
