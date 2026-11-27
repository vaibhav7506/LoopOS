import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useLoopStore, isTerminalRunStatus } from '../store/loop-store';
import { RunStatus } from '@loopos/shared';
import type { IterationRecord, LoopConfig } from '@loopos/shared';
import { computeLineDiff, formatRunAsMarkdown } from '../utils/diff';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  Legend,
} from 'recharts';

interface ObservatoryProps {
  loopId: string;
  initialRunId?: string | null;
  onRunSelected?: (runId: string | null) => void;
  onCloneLoop?: (loop: LoopConfig) => void;
}

const CRITERION_COLORS = [
  '#f97316',
  '#10b981',
  '#38bdf8',
  '#a855f7',
  '#f43f5e',
  '#eab308',
];

// ── Toast Notification ────────────────────────────────────────────────────────

interface Toast {
  id: string;
  type: 'success' | 'error' | 'info';
  message: string;
}

function ToastContainer({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="fixed top-6 right-6 z-[100] flex flex-col gap-2 pointer-events-none">
      {toasts.map(t => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-lg border font-mono text-xs shadow-xl backdrop-blur-sm transition-all duration-300 animate-in ${
            t.type === 'success'
              ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
              : t.type === 'error'
              ? 'bg-red-500/15 border-red-500/40 text-red-400'
              : 'bg-lf-accent/10 border-lf-accent/30 text-lf-accent'
          }`}
        >
          <span>{t.type === 'success' ? '✓' : t.type === 'error' ? '✗' : 'ℹ'}</span>
          <span className="text-white">{t.message}</span>
          <button
            onClick={() => onDismiss(t.id)}
            className="ml-2 text-gray-500 hover:text-white transition-colors"
          >
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

// ── Prompt Snapshot Modal ─────────────────────────────────────────────────────

function SnapshotModal({ content, onClose }: { content: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4"
      onClick={e => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="bg-lf-surface border border-lf-border rounded-xl w-full max-w-3xl max-h-[80vh] flex flex-col shadow-2xl">
        <div className="flex items-center justify-between px-5 py-4 border-b border-lf-border">
          <div>
            <h3 className="text-sm font-bold font-mono text-white uppercase tracking-wider">
              Generator Prompt Snapshot
            </h3>
            <p className="text-[10px] text-lf-text-dim font-mono mt-0.5">
              Full prompt sent to the generator at this iteration
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleCopy}
              className={`px-3 py-1.5 rounded border text-[10px] font-mono font-bold transition-all duration-200 ${
                copied
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
                  : 'border-lf-border text-lf-text-dim hover:text-white hover:border-lf-accent'
              }`}
            >
              {copied ? '✓ Copied' : '[ Copy ]'}
            </button>
            <button
              onClick={onClose}
              className="px-3 py-1.5 rounded border border-lf-border text-lf-text-dim hover:text-white text-[10px] font-mono transition-colors"
            >
              [ Close ]
            </button>
          </div>
        </div>
        <div className="overflow-y-auto flex-1 p-5">
          <pre className="text-xs font-mono text-gray-300 leading-relaxed whitespace-pre-wrap select-text">
            {content}
          </pre>
        </div>
      </div>
    </div>
  );
}

// ── Main Observatory Component ────────────────────────────────────────────────

export default function Observatory({ loopId, initialRunId, onRunSelected, onCloneLoop }: ObservatoryProps) {
  const store = useLoopStore();
  const run = store.activeRun?.loopId === loopId ? store.activeRun : undefined;
  const loopConfig = store.loops.find(l => l.id === loopId);
  const loopRuns = store.runsByLoop[loopId] ?? [];

  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [diffOpenCards, setDiffOpenCards] = useState<Record<string, boolean>>({});
  const [chartMode, setChartMode] = useState<'overall' | 'criteria'>('overall');
  const [snapshotModal, setSnapshotModal] = useState<{ open: boolean; content: string }>({ open: false, content: '' });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const prevRunRef = useRef<{ id: string; status: RunStatus } | null>(null);

  const addToast = useCallback((type: Toast['type'], message: string) => {
    const id = Math.random().toString(36).slice(2);
    setToasts(prev => [...prev, { id, type, message }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 5000);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  // Load run history for the selected loop and restore latest/requested run
  useEffect(() => {
    let cancelled = false;
    const syncRuns = async () => {
      setLoadingRuns(true);
      const runs = await store.fetchRunsForLoop(loopId);
      if (cancelled) return;

      const currentActive = useLoopStore.getState().activeRun;
      if (currentActive && currentActive.loopId === loopId) {
        onRunSelected?.(currentActive.id);
        setLoadingRuns(false);
        return;
      }

      const targetRunId =
        initialRunId && runs.some(r => r.id === initialRunId)
          ? initialRunId
          : runs[0]?.id;

      if (targetRunId) {
        const loaded = await store.loadRun(targetRunId);
        if (!cancelled && loaded) {
          onRunSelected?.(loaded.id);
        }
      } else {
        onRunSelected?.(null);
      }

      if (!cancelled) setLoadingRuns(false);
    };

    void syncRuns();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopId]);

  // Auto-expand newest iteration card
  useEffect(() => {
    if (run?.iterations && run.iterations.length > 0) {
      const newest = run.iterations[run.iterations.length - 1];
      setExpandedCards(prev => {
        if (newest.id in prev) return prev;
        return { ...prev, [newest.id]: true };
      });
    }
  }, [run?.iterations]);

  // Run completion toast — only fires on real status transitions for the SAME run
  useEffect(() => {
    if (!run) {
      prevRunRef.current = null;
      return;
    }

    const prev = prevRunRef.current;
    if (prev && prev.id === run.id && prev.status !== run.status) {
      if (run.status === RunStatus.SUCCEEDED) {
        addToast('success', 'Run completed — target score reached!');
      } else if (run.status === RunStatus.FAILED_BUDGET) {
        addToast('error', 'Run stopped: budget limit exceeded.');
      } else if (run.status === RunStatus.FAILED_ITERATIONS) {
        addToast('error', 'Run stopped: max iterations reached.');
      } else if (run.status === RunStatus.CANCELLED) {
        addToast('info', 'Run cancelled by user.');
      } else if (run.status === RunStatus.ERROR) {
        addToast('error', 'Run encountered an execution error.');
      }
    }

    prevRunRef.current = { id: run.id, status: run.status };
  }, [run?.id, run?.status, addToast]);

  const handleToggleCard = (id: string) => {
    setExpandedCards(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleToggleDiff = (id: string) => {
    setDiffOpenCards(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleStartRun = async () => {
    try {
      const runId = await store.startRun(loopId);
      onRunSelected?.(runId);
    } catch (err) {
      console.error('Failed to trigger run:', err);
      addToast('error', 'Failed to start run. Check console.');
    }
  };

  const handleSelectRun = async (runId: string) => {
    const loaded = await store.loadRun(runId);
    if (loaded) {
      onRunSelected?.(loaded.id);
    }
  };

  const handleCancelRun = async () => {
    if (!run) return;
    setCancelling(true);
    try {
      await store.cancelRun(run.id);
    } catch (err) {
      console.error('Failed to cancel run:', err);
      addToast('error', 'Failed to cancel run.');
    } finally {
      setCancelling(false);
    }
  };

  const handleExport = (format: 'json' | 'md') => {
    if (!run) return;
    const content =
      format === 'json'
        ? JSON.stringify({ loop: loopConfig, run }, null, 2)
        : formatRunAsMarkdown(run, loopConfig);
    const mime = format === 'json' ? 'application/json' : 'text/markdown';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `loopos-run-${run.id.slice(0, 8)}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Build chart data supporting both overall weighted score & per-criterion scores
  const { chartData, criterionSeries } = useMemo(() => {
    if (!run || run.iterations.length === 0) {
      return { chartData: [], criterionSeries: [] as { id: string; name: string; color: string }[] };
    }

    const seriesMap = new Map<string, { id: string; name: string; color: string }>();
    for (const it of run.iterations) {
      for (const cr of it.criterionResults) {
        if (!seriesMap.has(cr.criterionId)) {
          const color = CRITERION_COLORS[seriesMap.size % CRITERION_COLORS.length];
          seriesMap.set(cr.criterionId, {
            id: cr.criterionId,
            name: cr.criterionName,
            color,
          });
        }
      }
    }

    const data = run.iterations.map(it => {
      const row: Record<string, any> = {
        id: it.id,
        iterationNumber: it.iterationNumber,
        score: it.score,
        verdict: it.verdict,
        anomalyType: it.anomalyType,
      };
      for (const cr of it.criterionResults) {
        row[`cr_${cr.criterionId}`] = cr.score;
      }
      return row;
    });

    return {
      chartData: data,
      criterionSeries: Array.from(seriesMap.values()),
    };
  }, [run]);

  // ── 0. Empty State ──────────────────────────────────────────────────────────

  if (!run) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <div className="w-full max-w-2xl mx-auto bg-lf-surface border border-lf-border rounded-xl p-8 text-center shadow-[0_4px_30px_rgba(0,0,0,0.4)]">
          <div className="w-16 h-16 rounded-full bg-lf-accent/5 border border-lf-accent/20 flex items-center justify-center mx-auto mb-4 animate-pulse">
            <span className="text-lf-accent text-xl font-mono">📡</span>
          </div>
          <h3 className="text-lg font-bold font-mono text-white mb-2">
            {loadingRuns ? 'LOADING TELEMETRY...' : 'NO ACTIVE TELEMETRY'}
          </h3>
          <p className="text-xs text-lf-text-dim max-w-md mx-auto mb-6 leading-relaxed">
            {loopConfig
              ? `Ready to execute "${loopConfig.name}". Launch a run to stream live generator and evaluator iterations.`
              : 'No runs were found for this loop yet. Trigger a run instance to start self-improving evaluation cycles.'}
          </p>
          <div className="flex items-center justify-center gap-3">
            <button
              onClick={handleStartRun}
              disabled={loadingRuns}
              className="px-6 py-2.5 rounded bg-lf-accent text-[#07080a] font-mono text-xs font-bold hover:bg-transparent hover:text-lf-accent hover:border-lf-accent border border-transparent transition-all duration-300 hover:shadow-[0_0_15px_rgba(249,115,22,0.3)]"
            >
              [ Launch Run Operations ]
            </button>
            {loopConfig && onCloneLoop && (
              <button
                onClick={() => onCloneLoop(loopConfig)}
                className="px-4 py-2.5 rounded border border-lf-border text-lf-text-dim hover:text-white hover:border-lf-accent font-mono text-xs transition-colors"
              >
                [ Clone to Builder ]
              </button>
            )}
          </div>
        </div>
      </>
    );
  }

  // ── 1. Status Config ────────────────────────────────────────────────────────

  const getStatusConfig = (status: RunStatus) => {
    switch (status) {
      case RunStatus.QUEUED:
        return { label: 'Queued', bg: 'bg-gray-800/80 border-gray-600', text: 'text-gray-400', animate: false };
      case RunStatus.GENERATING:
        return { label: 'Generating Output', bg: 'bg-[#f59e0b]/10 border-[#f59e0b]/40', text: 'text-[#f59e0b]', animate: true };
      case RunStatus.EVALUATING:
        return { label: 'Evaluating Rubric', bg: 'bg-lf-accent/10 border-lf-accent/40', text: 'text-lf-accent', animate: true };
      case RunStatus.RETRYING:
        return { label: 'Retrying Connection', bg: 'bg-orange-500/10 border-orange-500/40', text: 'text-orange-500', animate: true };
      case RunStatus.SUCCEEDED:
        return { label: 'Succeeded (Pass)', bg: 'bg-emerald-500/10 border-emerald-500/40', text: 'text-emerald-500', animate: false };
      case RunStatus.FAILED_BUDGET:
        return { label: 'Stopped: Budget Exceeded', bg: 'bg-red-500/10 border-red-500/40', text: 'text-red-400', animate: false };
      case RunStatus.FAILED_ITERATIONS:
        return { label: 'Stopped: Max Iterations', bg: 'bg-red-500/10 border-red-500/40', text: 'text-red-400', animate: false };
      case RunStatus.CANCELLED:
        return { label: 'Cancelled', bg: 'bg-gray-700/30 border-gray-500/40', text: 'text-gray-300', animate: false };
      case RunStatus.ERROR:
        return { label: 'Execution Error', bg: 'bg-red-600/10 border-red-600/40', text: 'text-red-500', animate: false };
      default:
        return { label: status, bg: 'bg-gray-800/80 border-gray-600', text: 'text-gray-400', animate: false };
    }
  };

  const statusConfig = getStatusConfig(run.status);
  const passScore = loopConfig?.passScore ?? 7.0;
  const activeAnomaly = run.iterations.find(it => it.anomalyType);
  const isRunActive = !isTerminalRunStatus(run.status);
  const costHeaderUnavailable = run.totalTokens > 0 && run.totalCostUsd === 0;

  return (
    <>
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      {snapshotModal.open && (
        <SnapshotModal
          content={snapshotModal.content}
          onClose={() => setSnapshotModal({ open: false, content: '' })}
        />
      )}

      <div className="space-y-6">
        {/* ── Run History & Actions Bar ───────────────────────────────────── */}
        <div className="bg-lf-surface/70 border border-lf-border rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-[10px] font-mono uppercase tracking-wider text-lf-text-dim">
              Run History ({loopRuns.length}):
            </span>
            {loopRuns.length > 0 ? (
              <select
                value={run.id}
                onChange={(e) => handleSelectRun(e.target.value)}
                className="px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-xs font-mono text-white focus:outline-none focus:border-lf-accent"
              >
                {loopRuns.map(r => (
                  <option key={r.id} value={r.id}>
                    #{r.id.slice(0, 8)} · {r.status} · {r.iterationCount} iters
                    {r.latestScore !== undefined ? ` · ${r.latestScore.toFixed(1)}/10` : ''}
                    {` · ${new Date(r.startedAt).toLocaleString()}`}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs font-mono text-gray-400">#{run.id.slice(0, 8)}</span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {loopConfig && onCloneLoop && (
              <button
                onClick={() => onCloneLoop(loopConfig)}
                className="px-2.5 py-1.5 rounded border border-lf-border text-[10px] font-mono text-lf-text-dim hover:text-white hover:border-lf-accent transition-colors"
              >
                [ Clone Loop ]
              </button>
            )}
            <button
              onClick={() => handleExport('md')}
              className="px-2.5 py-1.5 rounded border border-lf-border text-[10px] font-mono text-lf-text-dim hover:text-white hover:border-lf-accent transition-colors"
            >
              [ Export MD ]
            </button>
            <button
              onClick={() => handleExport('json')}
              className="px-2.5 py-1.5 rounded border border-lf-border text-[10px] font-mono text-lf-text-dim hover:text-white hover:border-lf-accent transition-colors"
            >
              [ Export JSON ]
            </button>
          </div>
        </div>

        {/* ── Retrying Banner ─────────────────────────────────────────────── */}
        {run.status === RunStatus.RETRYING && (
          <div className="bg-orange-500/10 border border-orange-500/30 rounded-lg p-4 flex items-center space-x-3 text-orange-400 font-mono text-xs">
            <span className="animate-spin text-sm">🔄</span>
            <div>
              <strong className="text-white">RETRYING STAGE ACTIVE (Attempt {run.retryCount}/3):</strong>{' '}
              {run.lastError || 'Transient provider network timeout. Retrying in 30s.'}
            </div>
          </div>
        )}

        {/* ── Error Banner ────────────────────────────────────────────────── */}
        {run.status === RunStatus.ERROR && run.lastError && !activeAnomaly && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 text-red-400 font-mono text-xs">
            <strong className="text-white uppercase">
              Execution Error {run.lastErrorType ? `[${run.lastErrorType}]` : ''}:
            </strong>{' '}
            <span className="text-gray-300">{run.lastError}</span>
          </div>
        )}

        {/* ── Anomaly Banner ──────────────────────────────────────────────── */}
        {activeAnomaly?.anomalyType && (
          <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 flex items-start space-x-3 text-red-400 font-mono text-xs">
            <span className="text-base">⚠️</span>
            <div>
              <strong className="text-white uppercase">Anomaly Triggered [{activeAnomaly.anomalyType}]:</strong>
              {activeAnomaly.anomalyType === 'DUPLICATE_OUTPUT' ? (
                <p className="mt-1 text-gray-400 font-sans leading-relaxed">
                  Stagnation detected. Generator output in iteration {activeAnomaly.iterationNumber} is statistically identical (Jaccard &gt;95%) to the previous iteration. Operations halted to prevent resource loop consumption.
                </p>
              ) : (
                <p className="mt-1 text-gray-400 font-sans leading-relaxed">
                  Unexpected cost spike. Iteration {activeAnomaly.iterationNumber} spent more than double the expected per-iteration budget. Run terminated to safeguard resources.
                </p>
              )}
            </div>
          </div>
        )}

        {/* ── Run Header ──────────────────────────────────────────────────── */}
        <div className="bg-lf-surface border border-lf-border rounded-xl p-6 shadow-md">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center space-x-3 flex-wrap gap-y-2">
                <h2 className="text-lg font-bold text-white font-mono uppercase tracking-wide">
                  {loopConfig ? loopConfig.name : `Run Instance: #${run.id.slice(0, 8)}`}
                </h2>
                <span className={`px-2.5 py-0.5 rounded-full border text-[10px] font-mono tracking-wider ${statusConfig.bg} ${statusConfig.text} ${statusConfig.animate ? 'animate-pulse' : ''}`}>
                  {statusConfig.animate && <span className="inline-block w-1.5 h-1.5 rounded-full bg-current mr-1.5 animate-ping"></span>}
                  {statusConfig.label}
                </span>
                {run.terminationReason && (
                  <span className="px-2 py-0.5 rounded border border-lf-border bg-lf-bg text-[10px] font-mono text-lf-text-dim">
                    Reason: {run.terminationReason}
                  </span>
                )}
              </div>
              <p className="text-xs text-lf-text-dim mt-2 max-w-xl font-mono leading-relaxed truncate">
                Target: {loopConfig?.goal || 'Loading...'}
              </p>
            </div>

            <div className="flex items-center space-x-5 bg-lf-bg/50 border border-lf-border/50 rounded-lg px-4 py-3 font-mono text-xs shrink-0">
              <div title={costHeaderUnavailable ? 'cf-aig-cost header was not returned by AI Gateway for this run' : undefined}>
                <div className="text-[10px] text-lf-text-dim uppercase tracking-wider">Cum. Cost</div>
                <div className="text-sm font-bold text-lf-accent mt-0.5">
                  ${run.totalCostUsd.toFixed(4)}
                  {costHeaderUnavailable && <span className="text-[10px] text-lf-text-dim ml-0.5">*</span>}
                </div>
                {costHeaderUnavailable && (
                  <div className="text-[8px] text-lf-text-dim">No gateway cost header</div>
                )}
              </div>
              <div className="w-px h-6 bg-lf-border"></div>
              <div>
                <div className="text-[10px] text-lf-text-dim uppercase tracking-wider">Iterations</div>
                <div className="text-sm font-bold text-white mt-0.5">{run.iterations.length}</div>
              </div>
              <div className="w-px h-6 bg-lf-border"></div>
              <div>
                <div className="text-[10px] text-lf-text-dim uppercase tracking-wider">Cum. Tokens</div>
                <div className="text-sm font-bold text-white mt-0.5">{run.totalTokens.toLocaleString()}</div>
              </div>
              <div className="w-px h-6 bg-lf-border"></div>
              {isRunActive ? (
                <button
                  onClick={handleCancelRun}
                  disabled={cancelling}
                  className="px-3 py-1.5 rounded bg-red-500/15 text-red-400 border border-red-500/40 font-bold font-mono text-[10px] hover:bg-red-500/25 transition-all disabled:opacity-50"
                >
                  {cancelling ? 'Stopping...' : 'Cancel Run'}
                </button>
              ) : (
                <button
                  onClick={handleStartRun}
                  className="px-3 py-1.5 rounded bg-lf-accent text-[#07080a] font-bold font-mono text-[10px] hover:bg-transparent hover:text-lf-accent hover:border-lf-accent border border-transparent transition-all"
                >
                  Rerun
                </button>
              )}
            </div>
          </div>
        </div>

        {/* ── Score Progress Chart ─────────────────────────────────────────── */}
        {run.iterations.length > 0 && (
          <div className="bg-lf-surface border border-lf-border rounded-xl p-5 shadow-md">
            <div className="flex items-center justify-between mb-4 flex-wrap gap-2">
              <h3 className="text-xs font-bold font-mono text-lf-accent uppercase tracking-wider">
                Score Progress
              </h3>
              <div className="flex items-center gap-1.5 font-mono text-[10px]">
                <button
                  onClick={() => setChartMode('overall')}
                  className={`px-2.5 py-1 rounded border transition-colors ${
                    chartMode === 'overall'
                      ? 'bg-lf-accent/15 border-lf-accent text-lf-accent'
                      : 'border-lf-border text-lf-text-dim hover:text-white'
                  }`}
                >
                  Overall Score
                </button>
                <button
                  onClick={() => setChartMode('criteria')}
                  className={`px-2.5 py-1 rounded border transition-colors ${
                    chartMode === 'criteria'
                      ? 'bg-lf-accent/15 border-lf-accent text-lf-accent'
                      : 'border-lf-border text-lf-text-dim hover:text-white'
                  }`}
                >
                  By Criterion
                </button>
              </div>
            </div>
            <div className="w-full h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                  <CartesianGrid stroke="#1f242e" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="iterationNumber"
                    stroke="#8f9cae"
                    tick={{ fontSize: 10, fontFamily: 'monospace' }}
                    tickLine={{ stroke: '#1f242e' }}
                  />
                  <YAxis
                    domain={[0, 10]}
                    stroke="#8f9cae"
                    tick={{ fontSize: 10, fontFamily: 'monospace' }}
                    tickLine={{ stroke: '#1f242e' }}
                  />
                  <Tooltip
                    contentStyle={{ backgroundColor: '#111318', borderColor: '#1f242e', borderRadius: '6px' }}
                    labelClassName="text-[10px] font-mono text-lf-text-dim"
                    itemStyle={{ fontSize: '11px', fontFamily: 'monospace', color: '#fff' }}
                    formatter={(value: number, name: string) => [
                      value.toFixed(2),
                      name === 'score' ? 'Weighted Score' : name,
                    ]}
                    labelFormatter={(label) => `Iteration #${label}`}
                  />
                  {chartMode === 'overall' ? (
                    <>
                      <ReferenceLine
                        y={passScore}
                        stroke="#f97316"
                        strokeDasharray="4 4"
                        label={{
                          value: `Pass Target (${passScore})`,
                          fill: '#f97316',
                          fontSize: 8,
                          fontFamily: 'monospace',
                          position: 'top',
                        }}
                      />
                      <Line
                        type="monotone"
                        dataKey="score"
                        name="Weighted Score"
                        stroke="#f97316"
                        strokeWidth={2}
                        activeDot={{ r: 6 }}
                        dot={<CustomDot onClick={handleToggleCard} />}
                      />
                    </>
                  ) : (
                    <>
                      <Legend wrapperStyle={{ fontSize: '10px', fontFamily: 'monospace' }} />
                      {criterionSeries.map(cs => (
                        <Line
                          key={cs.id}
                          type="monotone"
                          dataKey={`cr_${cs.id}`}
                          name={cs.name}
                          stroke={cs.color}
                          strokeWidth={2}
                          dot={{ r: 3.5 }}
                          activeDot={{ r: 5 }}
                        />
                      ))}
                    </>
                  )}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        )}

        {/* ── Iteration Timeline ───────────────────────────────────────────── */}
        <div className="space-y-6">
          <h3 className="text-xs font-bold font-mono text-lf-accent uppercase tracking-wider border-b border-lf-border pb-2">
            Iteration Timeline
          </h3>

          {run.iterations.slice().reverse().map((iteration, index) => {
            const realIdx = run.iterations.length - 1 - index;
            const prevIteration = realIdx > 0 ? run.iterations[realIdx - 1] : undefined;
            const isExpanded = !!expandedCards[iteration.id];
            const showDiff = !!diffOpenCards[iteration.id] && !!prevIteration;
            const hasAnomaly = !!iteration.anomalyType;

            return (
              <React.Fragment key={iteration.id}>
                <div className={`bg-lf-surface border rounded-xl overflow-hidden shadow-md transition-all duration-200 ${hasAnomaly ? 'border-red-500/40' : iteration.verdict === 'pass' ? 'border-emerald-500/40' : 'border-lf-border'}`}>
                  {/* Card header */}
                  <div
                    onClick={() => handleToggleCard(iteration.id)}
                    className="px-5 py-4 flex items-center justify-between cursor-pointer hover:bg-lf-surface-hover/50 transition-colors select-none"
                  >
                    <div className="flex items-center space-x-4">
                      <span className="w-8 h-8 rounded bg-lf-bg border border-lf-border flex items-center justify-center text-xs font-mono font-bold text-white">
                        #{iteration.iterationNumber}
                      </span>
                      <div>
                        <div className="flex items-center space-x-2">
                          <h4 className="text-xs font-bold font-mono text-white uppercase">
                            Iteration Complete
                          </h4>
                          <span className={`text-[9px] font-mono font-bold px-1.5 py-0.25 rounded ${iteration.verdict === 'pass' ? 'bg-emerald-500/10 text-emerald-500' : 'bg-lf-amber/10 text-lf-amber'}`}>
                            {iteration.verdict === 'pass' ? 'PASS' : 'FAIL'}
                          </span>
                          {iteration.anomalyType && (
                            <span className="text-[9px] font-mono font-bold px-1.5 py-0.25 rounded bg-red-500/15 text-red-400">
                              {iteration.anomalyType}
                            </span>
                          )}
                        </div>
                        <div className="text-[10px] text-lf-text-dim font-mono mt-1">
                          Cost: ${iteration.costUsd.toFixed(4)} | Tokens: {iteration.totalTokens.toLocaleString()}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-4 font-mono">
                      <div className="text-right">
                        <div className="text-[10px] text-lf-text-dim uppercase">Weighted Score</div>
                        <div className={`text-base font-bold ${iteration.verdict === 'pass' ? 'text-emerald-500' : 'text-lf-amber'}`}>
                          {iteration.score.toFixed(2)}/10.0
                        </div>
                      </div>
                      <span className="text-lf-accent text-xs font-bold">
                        {isExpanded ? '[-]' : '[+]'}
                      </span>
                    </div>
                  </div>

                  {/* Collapsible content */}
                  {isExpanded && (
                    <div className="px-5 pb-5 pt-1 border-t border-lf-border/50 space-y-5">
                      {/* Rubric table */}
                      <div>
                        <div className="text-[10px] font-mono text-lf-accent uppercase mb-2">Rubric Analysis</div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-left text-xs font-mono border border-lf-border bg-lf-bg/20 rounded">
                            <thead>
                              <tr className="border-b border-lf-border bg-lf-bg/50 text-lf-text-dim text-[10px] uppercase">
                                <th className="px-3 py-2">Criterion</th>
                                <th className="px-3 py-2 text-center w-16">Weight</th>
                                <th className="px-3 py-2 text-center w-24">Judgment</th>
                                <th className="px-3 py-2 text-center w-20">Score</th>
                                <th className="px-3 py-2">Reason</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-lf-border/60">
                              {iteration.criterionResults.map((cr) => (
                                <tr key={cr.criterionId} className="hover:bg-lf-surface-hover/20">
                                  <td className="px-3 py-2 font-sans font-medium text-white">{cr.criterionName}</td>
                                  <td className="px-3 py-2 text-center text-lf-text-dim">{cr.weight}</td>
                                  <td className="px-3 py-2 text-center">
                                    <span className={`inline-block px-1.5 py-0.25 rounded text-[9px] font-bold ${cr.passed ? 'bg-emerald-500/10 text-emerald-500' : 'bg-lf-amber/10 text-lf-amber'}`}>
                                      {cr.passed ? 'PASSED' : 'FAILED'}
                                    </span>
                                  </td>
                                  <td className="px-3 py-2 text-center font-bold">{cr.score.toFixed(1)}</td>
                                  <td className="px-3 py-2 font-sans text-gray-400 leading-relaxed text-[11px]">{cr.reason}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Generated output / Diff view */}
                      <div>
                        <div className="flex items-center justify-between mb-2 gap-2">
                          <div className="text-[10px] font-mono text-lf-accent uppercase">
                            {showDiff ? `Output Diff (#${prevIteration!.iterationNumber} → #${iteration.iterationNumber})` : 'Generated Payload'}
                          </div>
                          <div className="flex items-center gap-2">
                            {prevIteration && (
                              <button
                                onClick={() => handleToggleDiff(iteration.id)}
                                className={`px-2.5 py-1 rounded border text-[9px] font-mono font-bold transition-all duration-200 ${
                                  showDiff
                                    ? 'bg-lf-accent/15 border-lf-accent text-lf-accent'
                                    : 'border-lf-border text-lf-text-dim hover:text-white hover:border-lf-accent'
                                }`}
                              >
                                {showDiff ? 'Show Raw Output' : 'Show Output Diff'}
                              </button>
                            )}
                            <CopyButton text={iteration.generatorOutput} label="Copy Output" />
                          </div>
                        </div>

                        {showDiff && prevIteration ? (
                          <OutputDiffView prevText={prevIteration.generatorOutput} nextText={iteration.generatorOutput} />
                        ) : (
                          <div className="bg-lf-bg border border-lf-border rounded p-4 max-h-60 overflow-y-auto font-mono text-xs leading-relaxed text-gray-300 select-text whitespace-pre-wrap">
                            {iteration.generatorOutput}
                          </div>
                        )}
                      </div>

                      {/* Feedback */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-lf-bg/40 border border-lf-border/40 rounded p-4">
                          <div className="text-[10px] font-mono text-lf-accent uppercase mb-2">Feedback Summary</div>
                          <p className="text-xs leading-relaxed text-gray-300 font-sans italic">
                            &ldquo;{iteration.feedback.summary}&rdquo;
                          </p>
                        </div>

                        <div className="bg-lf-bg/40 border border-lf-border/40 rounded p-4 space-y-3">
                          {iteration.feedback.issues.length > 0 && (
                            <div>
                              <div className="text-[10px] font-mono text-red-400 uppercase mb-1">Detected Deficiencies</div>
                              <ul className="text-xs text-gray-400 space-y-1 font-sans">
                                {iteration.feedback.issues.map((issue, idx) => (
                                  <li key={idx} className="leading-relaxed">&bull; {issue}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                          {iteration.feedback.recommendations.length > 0 && (
                            <div>
                              <div className="text-[10px] font-mono text-emerald-400 uppercase mb-1">Recommendations</div>
                              <ul className="text-xs text-gray-400 space-y-1 font-sans">
                                {iteration.feedback.recommendations.map((rec, idx) => (
                                  <li key={idx} className="leading-relaxed">&bull; {rec}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Meta footer */}
                      <div className="flex flex-wrap items-center justify-between border-t border-lf-border/40 pt-3 text-[10px] font-mono text-lf-text-dim gap-y-2">
                        <div>
                          Generator turns: <span className="text-white font-bold">{iteration.generatorTurnsUsed}</span>
                        </div>
                        <div>
                          Infra retries: <span className="text-white font-bold">{iteration.generatorRetryCount}</span>
                        </div>
                        <div>
                          Duration: <span className="text-white font-bold">{(iteration.durationMs / 1000).toFixed(1)}s</span>
                        </div>
                        <div>
                          Prompt Snapshot:{' '}
                          <button
                            className="text-lf-accent hover:underline font-bold"
                            onClick={() => setSnapshotModal({ open: true, content: iteration.generatorPromptSnapshot })}
                          >
                            [View Snapshot]
                          </button>
                        </div>
                        <div>
                          Created At: <span className="text-white font-bold">{new Date(iteration.createdAt).toLocaleString()}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {prevIteration && (
                  <ImprovementDiff
                    prev={prevIteration}
                    curr={iteration}
                  />
                )}
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </>
  );
}

// ── OutputDiffView ────────────────────────────────────────────────────────────

function OutputDiffView({ prevText, nextText }: { prevText: string; nextText: string }) {
  const diffLines = useMemo(() => computeLineDiff(prevText, nextText), [prevText, nextText]);

  return (
    <div className="bg-lf-bg border border-lf-border rounded p-3 max-h-72 overflow-y-auto font-mono text-xs leading-relaxed select-text">
      {diffLines.map((line, i) => {
        const lineClass =
          line.type === 'added'
            ? 'bg-emerald-500/15 text-emerald-300 border-l-2 border-emerald-500 pl-2'
            : line.type === 'removed'
            ? 'bg-red-500/15 text-red-300 border-l-2 border-red-500 pl-2'
            : 'text-gray-400 pl-2.5';
        const prefix = line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' ';

        return (
          <div key={i} className={`whitespace-pre-wrap py-0.5 ${lineClass}`}>
            <span className="select-none opacity-60 mr-2">{prefix}</span>
            {line.text || ' '}
          </div>
        );
      })}
    </div>
  );
}

// ── CopyButton ────────────────────────────────────────────────────────────────

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <button
      onClick={handleCopy}
      className={`px-2.5 py-1 rounded border text-[9px] font-mono font-bold transition-all duration-200 ${
        copied
          ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-400'
          : 'border-lf-border text-lf-text-dim hover:text-white hover:border-lf-accent'
      }`}
    >
      {copied ? '✓ Copied' : label}
    </button>
  );
}

// ── ImprovementDiff ───────────────────────────────────────────────────────────

interface ImprovementDiffProps {
  prev: IterationRecord;
  curr: IterationRecord;
}

function ImprovementDiff({ prev, curr }: ImprovementDiffProps) {
  const diffs: { name: string; type: 'resolved' | 'improved' | 'regressed'; val: string }[] = [];

  for (const currCr of curr.criterionResults) {
    const prevCr = prev.criterionResults.find(p => p.criterionId === currCr.criterionId);
    if (!prevCr) continue;

    if (currCr.passed && !prevCr.passed) {
      diffs.push({ name: currCr.criterionName, type: 'resolved', val: '+resolved' });
    } else if (currCr.score > prevCr.score) {
      diffs.push({ name: currCr.criterionName, type: 'improved', val: `+${(currCr.score - prevCr.score).toFixed(1)} pts` });
    } else if (currCr.score < prevCr.score) {
      diffs.push({ name: currCr.criterionName, type: 'regressed', val: `${(currCr.score - prevCr.score).toFixed(1)} pts` });
    }
  }

  if (diffs.length === 0) {
    return (
      <div className="flex items-center justify-center my-4">
        <div className="h-px bg-lf-border flex-1"></div>
        <span className="px-3 text-[9px] font-mono text-lf-text-dim uppercase tracking-wider">
          no vector variances detected
        </span>
        <div className="h-px bg-lf-border flex-1"></div>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center my-4 space-y-2 py-1">
      <div className="flex items-center w-full">
        <div className="h-px bg-lf-border/70 flex-1"></div>
        <span className="px-3 text-[9px] font-mono text-lf-accent uppercase tracking-widest">
          variance comparative metrics
        </span>
        <div className="h-px bg-lf-border/70 flex-1"></div>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        {diffs.map((d, i) => {
          const badgeStyle =
            d.type === 'resolved'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : d.type === 'improved'
              ? 'bg-lf-amber/10 border-lf-amber/30 text-lf-amber'
              : 'bg-red-500/10 border-red-500/30 text-red-400';

          return (
            <div key={i} className={`flex items-center space-x-1.5 px-2 py-0.5 rounded border text-[9px] font-mono ${badgeStyle}`}>
              <span className="text-white font-bold">{d.name}:</span>
              <span>{d.val}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── CustomDot for chart ───────────────────────────────────────────────────────

interface CustomDotProps {
  cx?: number;
  cy?: number;
  payload?: any;
  onClick?: (id: string) => void;
}

function CustomDot({ cx, cy, payload, onClick }: CustomDotProps) {
  if (cx === undefined || cy === undefined || !payload) return <g />;

  const color = payload.anomalyType
    ? '#ef4444'
    : payload.verdict === 'pass'
    ? '#10b981'
    : '#f59e0b';

  return (
    <circle
      cx={cx}
      cy={cy}
      r={4.5}
      fill={color}
      stroke="#07080a"
      strokeWidth={1.5}
      className="cursor-pointer"
      onClick={() => onClick?.(payload.id)}
    />
  );
}
