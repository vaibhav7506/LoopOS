import { useState } from 'react';
import LoopBuilder from './components/LoopBuilder';
import Observatory from './components/Observatory';

export default function App() {
  const [view, setView] = useState<'builder' | 'observatory'>('builder');
  const [selectedLoopId, setSelectedLoopId] = useState<string | null>(null);

  const handleLoopCreated = (loopId: string) => {
    setSelectedLoopId(loopId);
    setView('observatory');
  };

  return (
    <div className="min-h-screen bg-[#07080a] text-gray-200 flex flex-col font-sans">
      <header className="border-b border-lf-border bg-[#0d0e12]/80 backdrop-blur-md sticky top-0 z-50 px-6 py-4 flex items-center justify-between">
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

        <nav className="flex items-center space-x-4">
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

      <main className="flex-1 w-full max-w-7xl mx-auto p-4 md:p-8">
        {view === 'builder' ? (
          <LoopBuilder onLoopCreated={handleLoopCreated} />
        ) : (
          <Observatory loopId={selectedLoopId!} />
        )}
      </main>
    </div>
  );
}