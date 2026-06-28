import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useLoopStore } from '../store/loop-store';
import { RunStatus } from '@loopos/shared';
import type { IterationRecord } from '@loopos/shared';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
} from 'recharts';

interface ObservatoryProps {
  loopId: string;
}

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

  // Close on Escape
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
        {/* Modal header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-lf-border">
          <div>
            <h3 className="text-sm font-bold font-mono text-white uppercase tracking-wider">
              Generator Prompt Snapshot
            </h3>
            <p className="text-[10px] text-lf-text-dim font-mono mt-0.5">
              Full system prompt as sent to the generator at this iteration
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
        {/* Modal body */}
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

export default function Observatory({ loopId }: ObservatoryProps) {
  const store = useLoopStore();
  const run = store.activeRun;

  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});
  const [snapshotModal, setSnapshotModal] = useState<{ open: boolean; content: string }>({ open: false, content: '' });
  const [toasts, setToasts] = useState<Toast[]>([]);
  const prevStatusRef = useRef<RunStatus | null>(null);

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

  // Run completion toast
  useEffect(() => {
    const prev = prevStatusRef.current;
    const curr = run?.status ?? null;

    if (prev !== null && prev !== curr) {
      if (curr === RunStatus.SUCCEEDED) {
        addToast('success', `Run completed — target score reached!`);
      } else if (curr === RunStatus.FAILED_BUDGET) {
        addToast('error', 'Run stopped: budget limit exceeded.');
      } else if (curr === RunStatus.FAILED_ITERATIONS) {
        addToast('error', 'Run stopped: max iterations reached.');
      } else if (curr === RunStatus.ERROR) {
        addToast('error', 'Run encountered an execution error.');
      }
    }
    prevStatusRef.current = curr;
  }, [run?.status]);

  const addToast = (type: Toast['type'], message: string) => {
    const id = Math.random().toString(36).slice(2);
    setToasts(prev => [...prev, { id, type, message }]);
    setTimeout(() => setToasts(prev => prev.filter(t => t.id !== id)), 5000);
  };

  const dismissToast = useCallback((id: string) => {
    setToasts(prev => prev.filter(t => t.id !== id));
  }, []);

  const handleToggleCard = (id: string) => {
    setExpandedCards(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const handleStartRun = async () => {
    try {
      await store.startRun(loopId);
    } catch (err) {
      console.error('Failed to trigger run:', err);
      addToast('error', 'Failed to start run. Check console.');
    }
  };

  // ── 0. Empty State ──────────────────────────────────────────────────────────

  if (!run) {
    return (
      <>
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <div className="w-full max-w-2xl mx-auto bg-lf-surface border border-lf-border rounded-xl p-8 text-center shadow-[0_4px_30px_rgba(0,0,0,0.4)]">
          <div className="w-16 h-16 rounded-full bg-lf-accent/5 border border-lf-accent/20 flex items-center justify-center mx-auto mb-4 animate-pulse">
            <span className="text-lf-accent text-xl font-mono">📡</span>
          </div>
          <h3 className="text-lg font-bold font-mono text-white mb-2">NO ACTIVE TELEMETRY</h3>
          <p className="text-xs text-lf-text-dim max-w-md mx-auto mb-6 leading-relaxed">
            No current or historical runs were found in session memory for this loop. Trigger a run instance to start self-improving evaluation cycles.
          </p>
          <button
            onClick={handleStartRun}
            className="px-6 py-2.5 rounded bg-lf-accent text-[#07080a] font-mono text-xs font-bold hover:bg-transparent hover:text-lf-accent hover:border-lf-accent border border-transparent transition-all duration-300 hover:shadow-[0_0_15px_rgba(249,115,22,0.3)]"
          >
            [ Launch Run Operations ]
          </button>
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
      case RunStatus.ERROR:
        return { label: 'Execution Error', bg: 'bg-red-600/10 border-red-600/40', text: 'text-red-500', animate: false };
      default:
        return { label: status, bg: 'bg-gray-800/80 border-gray-600', text: 'text-gray-400', animate: false };
    }
  };

  const statusConfig = getStatusConfig(run.status);
  const passScore = store.loops.find(l => l.id === run.loopId)?.passScore ?? 7.0;
  const activeAnomaly = run.iterations.find(it => it.anomalyType);

  return (
    <>
      {/* Modals & toasts */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      {snapshotModal.open && (
        <SnapshotModal
          content={snapshotModal.content}
          onClose={() => setSnapshotModal({ open: false, content: '' })}
        />
      )}

      <div className="space-y-8">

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
            <div>
              <div className="flex items-center space-x-3 flex-wrap gap-y-2">
                <h2 className="text-lg font-bold text-white font-mono uppercase tracking-wide">
                  Run Instance: #{run.id.slice(0, 8)}
                </h2>
                <span className={`px-2.5 py-0.5 rounded-full border text-[10px] font-mono tracking-wider ${statusConfig.bg} ${statusConfig.text} ${statusConfig.animate ? 'animate-pulse' : ''}`}>
                  {statusConfig.animate && <span className="inline-block w-1.5 h-1.5 rounded-full bg-current mr-1.5 animate-ping"></span>}
                  {statusConfig.label}
                </span>
              </div>
              <p className="text-xs text-lf-text-dim mt-2 max-w-xl font-mono leading-relaxed truncate">
                Target: {store.loops.find(l => l.id === run.loopId)?.goal || 'Loading...'}
              </p>
            </div>

            <div className="flex items-center space-x-6 bg-lf-bg/50 border border-lf-border/50 rounded-lg px-4 py-3 font-mono text-xs">
              <div>
                <div className="text-[10px] text-lf-text-dim uppercase tracking-wider">Cum. Cost</div>
                <div className="text-sm font-bold text-lf-accent mt-0.5">${run.totalCostUsd.toFixed(4)}</div>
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
              {![RunStatus.QUEUED, RunStatus.GENERATING, RunStatus.EVALUATING, RunStatus.RETRYING].includes(run.status) && (
                <>
                  <div className="w-px h-6 bg-lf-border"></div>
                  <button
                    onClick={handleStartRun}
                    className="px-3 py-1.5 rounded bg-lf-accent text-[#07080a] font-bold font-mono text-[10px] hover:bg-transparent hover:text-lf-accent hover:border-lf-accent border border-transparent transition-all"
                  >
                    Rerun
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* ── Score Progress Chart ─────────────────────────────────────────── */}
        {run.iterations.length > 0 && (
          <div className="bg-lf-surface border border-lf-border rounded-xl p-5 shadow-md">
            <h3 className="text-xs font-bold font-mono text-lf-accent uppercase tracking-wider mb-4">
              Score Progress
            </h3>
            <div className="w-full h-64">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={run.iterations} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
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
                    formatter={(value: number) => [`Weighted Score: ${value.toFixed(2)}`]}
                    labelFormatter={(label) => `Iteration #${label}`}
                  />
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
                    stroke="#f97316"
                    strokeWidth={2}
                    activeDot={{ r: 6 }}
                    dot={<CustomDot onClick={handleToggleCard} />}
                  />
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
            const isExpanded = !!expandedCards[iteration.id];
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
                        </div>
                        <div className="text-[10px] text-lf-text-dim font-mono mt-1">
                          Cost: ${iteration.costUsd.toFixed(4)} | Tokens: {iteration.totalTokens}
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

                      {/* Generated output */}
                      <div>
                        <div className="flex items-center justify-between mb-2">
                          <div className="text-[10px] font-mono text-lf-accent uppercase">Generated Payload</div>
                          <CopyButton text={iteration.generatorOutput} label="Copy Output" />
                        </div>
                        <div className="bg-lf-bg border border-lf-border rounded p-4 max-h-60 overflow-y-auto font-mono text-xs leading-relaxed text-gray-300 select-text whitespace-pre-wrap">
                          {iteration.generatorOutput}
                        </div>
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

                {/* ImprovementDiff between consecutive cards */}
                {realIdx > 0 && (
                  <ImprovementDiff
                    prev={run.iterations[realIdx - 1]}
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
