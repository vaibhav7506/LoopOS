import React, { useState, useEffect } from 'react';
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

export default function Observatory({ loopId }: ObservatoryProps) {
  const store = useLoopStore();
  const run = store.activeRun;

  // Track which iteration cards are expanded. Default newest iteration to true.
  const [expandedCards, setExpandedCards] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (run?.iterations && run.iterations.length > 0) {
      // Find the newest iteration and auto-expand it if it's not already set
      const newest = run.iterations[run.iterations.length - 1];
      setExpandedCards(prev => {
        if (newest.id in prev) return prev;
        return { ...prev, [newest.id]: true };
      });
    }
  }, [run?.iterations]);

  const handleToggleCard = (id: string) => {
    setExpandedCards(prev => ({
      ...prev,
      [id]: !prev[id],
    }));
  };

  const handleStartRun = async () => {
    try {
      await store.startRun(loopId);
    } catch (err) {
      console.error('Failed to trigger run:', err);
    }
  };

  // ── 0. Empty State ─────────────────────────────────────────────────────────

  if (!run) {
    return (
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
          className="px-6 py-2.5 rounded bg-lf-accent text-[#07080a] font-mono text-xs font-bold hover:bg-transparent hover:text-lf-accent hover:border-lf-accent border border-transparent transition-all duration-300 hover:shadow-[0_0_15px_rgba(0,242,254,0.3)]"
        >
          [ Launch Run Operations ]
        </button>
      </div>
    );
  }

  // ── 1. Status Pill Configuration ───────────────────────────────────────────

  const getStatusConfig = (status: RunStatus) => {
    switch (status) {
      case RunStatus.QUEUED:
        return { label: 'Queued', bg: 'bg-gray-800/80 border-gray-600', text: 'text-gray-400', animate: false };
      case RunStatus.GENERATING:
        return { label: 'Generating Output', bg: 'bg-[#f59e0b]/10 border-[#f59e0b]/40', text: 'text-[#f59e0b]', animate: true };
      case RunStatus.EVALUATING:
        return { label: 'Evaluating Rubric', bg: 'bg-[#00f2fe]/10 border-[#00f2fe]/40', text: 'text-[#00f2fe]', animate: true };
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
  const passScore = run.iterations[0]?.generatorPromptSnapshot ? 
    // Just in case, pull config details from active session or local variables
    (store.loops.find(l => l.id === run.loopId)?.passScore ?? 7.0) : 7.0;

  // Check if there are any anomalies in the run
  const activeAnomaly = run.iterations.find(it => it.anomalyType);

  return (
    <div className="space-y-8">
      {/* ── Retrying Banner ─────────────────────────────────────────────────── */}
      {run.status === RunStatus.RETRYING && (
        <div className="bg-orange-500/10 border border-orange-500/30 rounded-lg p-4 flex items-center space-x-3 text-orange-400 font-mono text-xs">
          <span className="animate-spin text-sm">🔄</span>
          <div>
            <strong className="text-white">RETRYING STAGE ACTIVE (Attempt {run.retryCount}/3):</strong>{' '}
            {run.lastError || 'Transient provider network timeout. Retrying in 30s.'}
          </div>
        </div>
      )}

      {/* ── Anomaly Banner ──────────────────────────────────────────────────── */}
      {activeAnomaly && activeAnomaly.anomalyType && (
        <div className="bg-red-500/10 border border-red-500/30 rounded-lg p-4 flex items-start space-x-3 text-red-400 font-mono text-xs">
          <span className="text-base">⚠️</span>
          <div>
            <strong className="text-white uppercase">Anomaly Triggered [{activeAnomaly.anomalyType}]:</strong>
            {activeAnomaly.anomalyType === 'DUPLICATE_OUTPUT' ? (
              <p className="mt-1 text-gray-400 font-sans leading-relaxed">
                Stagnation detected. The generator output in iteration {activeAnomaly.iterationNumber} is statistically identical (Jaccard similarity &gt; 95%) to the previous iteration. Operations halted to avoid resource loop consumption.
              </p>
            ) : (
              <p className="mt-1 text-gray-400 font-sans leading-relaxed">
                Unexpected cost spike. Iteration {activeAnomaly.iterationNumber} spent more than double the expected per-iteration budget. Run terminated to safeguard resources.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── Run Header ──────────────────────────────────────────────────────── */}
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
            
            {/* Goal snippet */}
            <p className="text-xs text-lf-text-dim mt-2 max-w-xl font-mono leading-relaxed truncate">
              // Target Objective: {store.loops.find(l => l.id === run.loopId)?.goal || 'Loading...'}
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
            
            {/* Run Button (only active if loop is finished or failed) */}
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

      {/* ── Score Progress Chart ────────────────────────────────────────────── */}
      {run.iterations.length > 0 && (
        <div className="bg-lf-surface border border-lf-border rounded-xl p-5 shadow-md">
          <h3 className="text-xs font-bold font-mono text-lf-accent uppercase tracking-wider mb-4">
            // Score Progress Chart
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
                  stroke="#00f2fe"
                  strokeDasharray="4 4"
                  label={{
                    value: `Pass Score Target (${passScore})`,
                    fill: '#00f2fe',
                    fontSize: 8,
                    fontFamily: 'monospace',
                    position: 'top',
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="score"
                  stroke="#00f2fe"
                  strokeWidth={2}
                  activeDot={{ r: 6 }}
                  dot={<CustomDot onClick={handleToggleCard} />}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* ── Iteration Log Cards ─────────────────────────────────────────────── */}
      <div className="space-y-6">
        <h3 className="text-xs font-bold font-mono text-lf-accent uppercase tracking-wider border-b border-lf-border pb-2">
          // ITERATION TIMELINE FEED (Newest First)
        </h3>

        {run.iterations.slice().reverse().map((iteration, index) => {
          // Because we sliced and reversed, the absolute index in run.iterations is:
          const realIdx = run.iterations.length - 1 - index;
          const isExpanded = !!expandedCards[iteration.id];
          const hasAnomaly = !!iteration.anomalyType;
          
          return (
            <React.Fragment key={iteration.id}>
              {/* Iteration Card */}
              <div className={`bg-lf-surface border rounded-xl overflow-hidden shadow-md transition-all duration-200 ${hasAnomaly ? 'border-red-500/40' : iteration.verdict === 'pass' ? 'border-emerald-500/40' : 'border-lf-border'}`}>
                {/* Header / Clickable Toggle */}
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

                {/* Collapsible Content */}
                {isExpanded && (
                  <div className="px-5 pb-5 pt-1 border-t border-lf-border/50 space-y-5">
                    {/* Rubric evaluation table */}
                    <div>
                      <div className="text-[10px] font-mono text-lf-accent uppercase mb-2">// Rubric Vector Analysis</div>
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs font-mono border border-lf-border bg-lf-bg/20 rounded">
                          <thead>
                            <tr className="border-b border-lf-border bg-lf-bg/50 text-lf-text-dim text-[10px] uppercase">
                              <th className="px-3 py-2">Vector Name</th>
                              <th className="px-3 py-2 text-center w-16">Weight</th>
                              <th className="px-3 py-2 text-center w-24">Judgment</th>
                              <th className="px-3 py-2 text-center w-20">Score</th>
                              <th className="px-3 py-2">Evaluation Reason</th>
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

                    {/* Generator output (collapsible text) */}
                    <div>
                      <div className="text-[10px] font-mono text-lf-accent uppercase mb-2">// Generated Payload Attempt</div>
                      <div className="bg-lf-bg border border-lf-border rounded p-4 max-h-60 overflow-y-auto font-mono text-xs leading-relaxed text-gray-300 select-text whitespace-pre-wrap">
                        {iteration.generatorOutput}
                      </div>
                    </div>

                    {/* Structured feedback summary & lists */}
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-lf-bg/40 border border-lf-border/40 rounded p-4">
                        <div className="text-[10px] font-mono text-lf-accent uppercase mb-2">// Feedback Summary</div>
                        <p className="text-xs leading-relaxed text-gray-300 font-sans italic">
                          &ldquo;{iteration.feedback.summary}&rdquo;
                        </p>
                      </div>

                      <div className="bg-lf-bg/40 border border-lf-border/40 rounded p-4 space-y-3">
                        {iteration.feedback.issues.length > 0 && (
                          <div>
                            <div className="text-[10px] font-mono text-red-400 uppercase mb-1">Detected Deficiencies</div>
                            <ul className="list-inside list-disc text-xs text-gray-400 space-y-1 font-sans">
                              {iteration.feedback.issues.map((issue, idx) => (
                                <li key={idx} className="leading-relaxed">&bull; {issue}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        {iteration.feedback.recommendations.length > 0 && (
                          <div>
                            <div className="text-[10px] font-mono text-emerald-400 uppercase mb-1">Actionable Recommendations</div>
                            <ul className="list-inside list-disc text-xs text-gray-400 space-y-1 font-sans">
                              {iteration.feedback.recommendations.map((rec, idx) => (
                                <li key={idx} className="leading-relaxed">&bull; {rec}</li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Meta stats footer */}
                    <div className="flex flex-wrap items-center justify-between border-t border-lf-border/40 pt-3 text-[10px] font-mono text-lf-text-dim gap-y-2">
                      <div>
                        Generator turns: <span className="text-white font-bold">{iteration.generatorTurnsUsed}</span>
                      </div>
                      <div>
                        Duration: <span className="text-white font-bold">{(iteration.durationMs / 1000).toFixed(1)}s</span>
                      </div>
                      <div>
                        Prompt Snapshot: <span className="text-white cursor-pointer hover:underline" onClick={() => alert(iteration.generatorPromptSnapshot)}>[View Snapshot]</span>
                      </div>
                      <div>
                        Created At: <span className="text-white font-bold">{new Date(iteration.createdAt).toLocaleString()}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* ── Improvement Diff: Rendered Between Cards N-1 and N ────────── */}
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
  );
}

// ── Helper Component: ImprovementDiff ────────────────────────────────────────

interface ImprovementDiffProps {
  prev: IterationRecord;
  curr: IterationRecord;
}

function ImprovementDiff({ prev, curr }: ImprovementDiffProps) {
  const diffs: { name: string; type: 'resolved' | 'improved' | 'regressed'; val: string }[] = [];

  for (const currCr of curr.criterionResults) {
    const prevCr = prev.criterionResults.find(p => p.criterionId === currCr.criterionId);
    if (!prevCr) continue;

    // Green "+resolved" — failed previously but now passes
    if (currCr.passed && !prevCr.passed) {
      diffs.push({
        name: currCr.criterionName,
        type: 'resolved',
        val: '+resolved',
      });
    }
    // Yellow "~improved" — score increased (but didn't transition fail -> pass)
    else if (currCr.score > prevCr.score) {
      diffs.push({
        name: currCr.criterionName,
        type: 'improved',
        val: `+${(currCr.score - prevCr.score).toFixed(1)} pts`,
      });
    }
    // Red "↓regressed" — score decreased
    else if (currCr.score < prevCr.score) {
      diffs.push({
        name: currCr.criterionName,
        type: 'regressed',
        val: `${(currCr.score - prevCr.score).toFixed(1)} pts`,
      });
    }
  }

  // If there are no diffs, show a neutral divider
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
          let badgeStyle = '';
          if (d.type === 'resolved') {
            badgeStyle = 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400';
          } else if (d.type === 'improved') {
            badgeStyle = 'bg-lf-amber/10 border-lf-amber/30 text-lf-amber';
          } else {
            badgeStyle = 'bg-red-500/10 border-red-500/30 text-red-400';
          }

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

interface CustomDotProps {
  cx?: number;
  cy?: number;
  payload?: any;
  onClick?: (id: string) => void;
}

function CustomDot({ cx, cy, payload, onClick }: CustomDotProps) {
  if (cx === undefined || cy === undefined || !payload) {
    return <g />;
  }

  let color = '#f59e0b'; // Fail (Amber)
  if (payload.anomalyType) {
    color = '#ef4444'; // Anomaly (Red)
  } else if (payload.verdict === 'pass') {
    color = '#10b981'; // Pass (Green)
  }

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
