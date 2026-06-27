import { create } from 'zustand';
import { RunStatus } from '@loopos/shared';
import type { LoopConfig, RunRecord, RunStreamEvent } from '@loopos/shared';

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
      const res = await fetch('/api/loops');
      if (!res.ok) throw new Error('Failed to fetch loops');
      const data = await res.json() as LoopConfig[];
      set({ loops: data });
    } catch (err) {
      console.error('fetchLoops error:', err);
    }
  },

  createLoop: async (config) => {
    const res = await fetch('/api/loops', {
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
    // 1. Close any existing socket to prevent leaks
    const currentSocket = get().socket;
    if (currentSocket) {
      try { currentSocket.close(); } catch {}
    }

    set({ activeRun: undefined, socket: undefined });

    // 2. Post to start run endpoint
    const runRes = await fetch(`/api/loops/${loopId}/run`, {
      method: 'POST',
    });

    if (!runRes.ok) {
      const err = await runRes.json();
      throw new Error(err.error || 'Failed to start run');
    }

    const { runId } = await runRes.json() as { runId: string };

    // 3. Fetch the initial run state from database
    const stateRes = await fetch(`/api/runs/${runId}`);
    if (stateRes.ok) {
      const initialRun = await stateRes.json() as RunRecord;
      set({ activeRun: initialRun });
    }

    // 4. Open WebSocket connection for real-time streaming updates
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/api/runs/${runId}/stream`;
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
        
        // Append iteration cleanly, ensuring uniqueness
        const exists = activeRun.iterations.some(it => it.id === iteration.id);
        const updatedIterations = exists
          ? activeRun.iterations.map(it => it.id === iteration.id ? iteration : it)
          : [...activeRun.iterations, iteration];

        // Sum costs and tokens dynamically to keep state in sync
        const totalCostUsd = updatedIterations.reduce((sum, it) => sum + it.costUsd, 0);
        const totalTokens = updatedIterations.reduce((sum, it) => sum + it.totalTokens, 0);

        set({
          activeRun: {
            ...activeRun,
            status: RunStatus.GENERATING, // Keep responsive as generation restarts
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
