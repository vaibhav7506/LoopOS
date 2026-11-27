import { useEffect, useState } from 'react';
import LoopBuilder from './components/LoopBuilder';
import Observatory from './components/Observatory';
import { useLoopStore } from './store/loop-store';
import type { LoopConfig } from '@loopos/shared';

function readUrlSelection(): { loopId: string | null; runId: string | null } {
  const params = new URLSearchParams(window.location.search);
  return {
    loopId: params.get('loop'),
    runId: params.get('run'),
  };
}

function writeUrlSelection(loopId: string | null, runId: string | null) {
  const params = new URLSearchParams(window.location.search);
  if (loopId) {
    params.set('loop', loopId);
  } else {
    params.delete('loop');
  }
  if (runId) {
    params.set('run', runId);
  } else {
    params.delete('run');
  }
  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}`;
  window.history.replaceState(null, '', nextUrl);
}

export default function App() {
  const store = useLoopStore();
  const initialSelection = readUrlSelection();

  const [view, setView] = useState<'builder' | 'observatory'>(
    initialSelection.loopId ? 'observatory' : 'builder',
  );
  const [selectedLoopId, setSelectedLoopId] = useState<string | null>(initialSelection.loopId);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(initialSelection.runId);
  const [showLoopsPanel, setShowLoopsPanel] = useState(false);
  const [draftLoop, setDraftLoop] = useState<LoopConfig | null>(null);

  useEffect(() => {
    void store.fetchLoops();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    writeUrlSelection(selectedLoopId, selectedRunId);
  }, [selectedLoopId, selectedRunId]);

  const handleLoopCreated = (loopId: string) => {
    const activeRunId = useLoopStore.getState().activeRun?.id ?? null;
    setSelectedLoopId(loopId);
    setSelectedRunId(activeRunId);
    setView('observatory');
    setShowLoopsPanel(false);
  };

  const handleSelectSavedLoop = (loopId: string) => {
    setSelectedLoopId(loopId);
    setSelectedRunId(null);
    setView('observatory');
    setShowLoopsPanel(false);
  };

  const handleCloneLoop = (loop: LoopConfig) => {
    setDraftLoop(loop);
    setView('builder');
    setShowLoopsPanel(false);
  };

  const handleDeleteLoop = async (loopId: string) => {
    try {
      await store.deleteLoop(loopId);
      if (selectedLoopId === loopId) {
        setSelectedLoopId(null);
        setSelectedRunId(null);
        setView('builder');
      }
    } catch (err) {
      console.error('Failed to delete loop:', err);
    }
  };

  return (
    <div className="min-h-screen bg-[#07080a] text-gray-200 flex flex-col font-sans">
      <header className="border-b border-lf-border bg-[#0d0e12]/80 backdrop-blur-md sticky top-0 z-50 px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-tr from-[#ea580c] via-[#f97316] to-white flex items-center justify-center font-bold text-[#07080a] shadow-lg shadow-[#f97316]/20">
            L
          </div>
          <div>
            <h1 className="font-bold text-lg leading-tight tracking-wider text-transparent bg-clip-text bg-gradient-to-r from-white via-gray-100 to-[#f97316]">
              LoopOS
            </h1>
            <p className="text-[10px] text-lf-text-dim uppercase tracking-widest font-mono">
              Self-Improving AI Engine
            </p>
          </div>
        </div>

        <nav className="flex items-center space-x-2 md:space-x-3">
          <button
            onClick={() => setShowLoopsPanel(!showLoopsPanel)}
            className={`px-3 py-1.5 rounded-full text-xs font-mono border transition-all duration-300 ${
              showLoopsPanel
                ? 'bg-lf-accent/15 border-lf-accent text-lf-accent'
                : 'border-lf-border text-lf-text-dim hover:text-white'
            }`}
          >
            [ Loops ({store.loops.length}) ]
          </button>
          <button
            onClick={() => setView('builder')}
            className={`px-4 py-1.5 rounded-full text-xs font-mono border transition-all duration-300 ${
              view === 'builder'
                ? 'bg-lf-accent/15 border-lf-accent text-lf-accent shadow-[0_0_15px_rgba(249,115,22,0.15)]'
                : 'border-transparent text-lf-text-dim hover:text-white'
            }`}
          >
            [ Builder ]
          </button>
          <button
            onClick={() => {
              if (selectedLoopId) setView('observatory');
            }}
            disabled={!selectedLoopId}
            className={`px-4 py-1.5 rounded-full text-xs font-mono border transition-all duration-300 ${
              view === 'observatory'
                ? 'bg-lf-accent/15 border-lf-accent text-lf-accent shadow-[0_0_15px_rgba(249,115,22,0.15)]'
                : selectedLoopId
                ? 'border-transparent text-lf-text-dim hover:text-white cursor-pointer'
                : 'border-transparent text-gray-700 cursor-not-allowed opacity-40'
            }`}
          >
            [ Observatory ]
          </button>
        </nav>
      </header>

      {showLoopsPanel && (
        <div className="border-b border-lf-border bg-[#0b0c10] px-6 py-4">
          <div className="max-w-7xl mx-auto">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-xs font-mono uppercase tracking-wider text-lf-accent">
                Saved Loops ({store.loops.length})
              </h2>
              <button
                onClick={() => setShowLoopsPanel(false)}
                className="text-[10px] font-mono text-lf-text-dim hover:text-white"
              >
                [ Close ]
              </button>
            </div>

            {store.loopsLoading ? (
              <p className="text-xs font-mono text-lf-text-dim">Loading saved loops...</p>
            ) : store.loops.length === 0 ? (
              <p className="text-xs font-mono text-lf-text-dim">
                No saved loops yet. Create one in the Builder to get started.
              </p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 max-h-72 overflow-y-auto pr-1">
                {store.loops.map(loop => {
                  const isSelected = selectedLoopId === loop.id;
                  return (
                    <div
                      key={loop.id}
                      className={`border rounded-lg p-3 bg-lf-surface/80 flex flex-col justify-between gap-2 transition-colors ${
                        isSelected ? 'border-lf-accent' : 'border-lf-border hover:border-lf-accent/50'
                      }`}
                    >
                      <div
                        className="cursor-pointer"
                        onClick={() => handleSelectSavedLoop(loop.id)}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-mono font-bold text-white truncate">
                            {loop.name}
                          </span>
                          <span className="text-[9px] font-mono text-lf-accent shrink-0">
                            ≥{loop.passScore.toFixed(1)}
                          </span>
                        </div>
                        <p className="text-[11px] text-lf-text-dim line-clamp-2 mt-1">
                          {loop.goal}
                        </p>
                      </div>

                      <div className="flex items-center justify-between pt-2 border-t border-lf-border/50 text-[10px] font-mono">
                        <span className="text-lf-text-dim">
                          {loop.rubric.length} criteria · ${loop.maxBudgetUsd.toFixed(2)}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleSelectSavedLoop(loop.id)}
                            className="text-lf-accent hover:underline"
                          >
                            Open
                          </button>
                          <button
                            onClick={() => handleCloneLoop(loop)}
                            className="text-lf-text-dim hover:text-white"
                          >
                            Clone
                          </button>
                          <button
                            onClick={() => handleDeleteLoop(loop.id)}
                            className="text-red-400/80 hover:text-red-400"
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 w-full max-w-7xl mx-auto p-4 md:p-8">
        {view === 'builder' ? (
          <LoopBuilder
            onLoopCreated={handleLoopCreated}
            initialDraft={draftLoop}
            onClearDraft={() => setDraftLoop(null)}
          />
        ) : (
          <Observatory
            loopId={selectedLoopId!}
            initialRunId={selectedRunId}
            onRunSelected={(runId) => setSelectedRunId(runId)}
            onCloneLoop={handleCloneLoop}
          />
        )}
      </main>
    </div>
  );
}
