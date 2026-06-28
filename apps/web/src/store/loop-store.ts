import { create } from 'zustand';
import { RunStatus } from '@loopos/shared';
import type { LoopConfig, RunRecord, RunStreamEvent } from '@loopos/shared';

const API_BASE = import.meta.env.VITE_API_BASE ?? '';

export interface LoopStore {
  loops: LoopConfig[];
  activeRun?: RunRecord;
  socket?: WebSocket;
  fetchLoops: () => Promise<void>;
  createLoop: (config: Omit<LoopConfig, 'id' | 'schemaVersion'>) => Promise<LoopConfig>;
  startRun: (loopId: string) => Promise<string>;
  resetActiveRun: () => void;
}

export const useLoopStore = create<LoopStore>((set, get) => ({
  loops: [],
  activeRun: undefined,
  socket: undefined,

  fetchLoops: async () => {
    try {
      const res = await fetch(`${API_BASE}/loops`);
      if (!res.ok) throw new Error('Failed to fetch loops');
      const data = await res.json() as LoopConfig[];
      set({ loops: data });
    } catch (err) {
      console.error('fetchLoops error:', err);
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
      console.error("API Error:", text);
      throw new Error(text || "Failed to create loop");
    }

    const created = await res.json() as LoopConfig;
    set(state => ({
      loops: [created, ...state.loops]
    }));
    return created;
  },

  startRun: async (loopId) => {
    const currentSocket = get().socket;
    if (currentSocket) {
      try { currentSocket.close(); } catch {}
    }

    set({ activeRun: undefined, socket: undefined });

    const runRes = await fetch(`${API_BASE}/loops/${loopId}/run`, {
      method: 'POST',
    });

    if (!runRes.ok) {
      const err = await runRes.json();
      throw new Error(err.error || 'Failed to start run');
    }

    const { runId } = await runRes.json() as { runId: string };

    const stateRes = await fetch(`${API_BASE}/runs/${runId}`);
    if (stateRes.ok) {
      const initialRun = await stateRes.json() as RunRecord;
      set({ activeRun: initialRun });
    }

    const wsHost = API_BASE ? new URL(API_BASE).host : window.location.host;
    const wsProtocol = API_BASE
      ? (new URL(API_BASE).protocol === 'https:' ? 'wss:' : 'ws:')
      : (window.location.protocol === 'https:' ? 'wss:' : 'ws:');
    const wsUrl = `${wsProtocol}//${wsHost}/runs/${runId}/stream`;
    const socket = new WebSocket(wsUrl);

    socket.onmessage = (event) => {
      const streamEvent = JSON.parse(event.data) as RunStreamEvent;
      const activeRun = get().activeRun;
      if (!activeRun) return;

      if (streamEvent.type === 'status') {
        set({
          activeRun: {
            ...activeRun,
            status: streamEvent.status,
            retryCount: streamEvent.retryAttempt ?? activeRun.retryCount,
            lastError: streamEvent.errorReason ?? activeRun.lastError,
          }
        });
      } else if (streamEvent.type === 'iteration') {
        const iteration = streamEvent.iteration;
        const exists = activeRun.iterations.some(it => it.id === iteration.id);
        const updatedIterations = exists
          ? activeRun.iterations.map(it => it.id === iteration.id ? iteration : it)
          : [...activeRun.iterations, iteration];

        const totalCostUsd = updatedIterations.reduce((sum, it) => sum + it.costUsd, 0);
        const totalTokens = updatedIterations.reduce((sum, it) => sum + it.totalTokens, 0);

        set({
          activeRun: {
            ...activeRun,
            status: RunStatus.GENERATING,
            iterations: updatedIterations,
            totalCostUsd,
            totalTokens,
          }
        });
      } else if (streamEvent.type === 'anomaly') {
        const { anomalyType, iterationNumber } = streamEvent;
        const updatedIterations = activeRun.iterations.map(it => {
          if (it.iterationNumber === iterationNumber) {
            return { ...it, anomalyType };
          }
          return it;
        });

        set({
          activeRun: {
            ...activeRun,
            iterations: updatedIterations,
          }
        });
      } else if (streamEvent.type === 'done') {
        set({ activeRun: streamEvent.run });
        socket.close();
      }
    };

    socket.onclose = () => {
      set({ socket: undefined });
    };

    socket.onerror = (err) => {
      console.error('Run WebSocket error:', err);
    };

    set({ socket });
    return runId;
  },

  resetActiveRun: () => {
    const currentSocket = get().socket;
    if (currentSocket) {
      try { currentSocket.close(); } catch {}
    }
    set({ activeRun: undefined, socket: undefined });
  }
}));