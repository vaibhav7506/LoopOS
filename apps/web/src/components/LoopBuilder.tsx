import React, { useState, useEffect } from 'react';
import { useLoopStore } from '../store/loop-store';
import type { LoopConfig, RubricCriterion, Effort } from '@loopos/shared';

interface LoopBuilderProps {
  onLoopCreated: (loopId: string) => void;
  initialDraft?: LoopConfig | null;
  onClearDraft?: () => void;
}

export default function LoopBuilder({ onLoopCreated, initialDraft, onClearDraft }: LoopBuilderProps) {
  const store = useLoopStore();

  // Form State
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');

  // Generator system prompt (collapsible)
  const [showSystemPrompt, setShowSystemPrompt] = useState(false);
  const [generatorSystemPrompt, setGeneratorSystemPrompt] = useState('');

  // Thresholds
  const [passScore, setPassScore] = useState(7.0);

  // Rubric criteria dynamic list
  const [rubric, setRubric] = useState<Omit<RubricCriterion, 'id'>[]>([
    { name: 'Core Completeness', description: 'Meets all elements of the primary goal.', weight: 3 },
  ]);

  // Constraints & configuration
  const [maxIterations, setMaxIterations] = useState(5);
  const [maxBudgetUsd, setMaxBudgetUsd] = useState(1.00);
  const [effort, setEffort] = useState<Effort>('medium');

  // Submission control
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  // Populate form when cloning an existing loop
  useEffect(() => {
    if (!initialDraft) return;
    setName(`${initialDraft.name} (Copy)`);
    setGoal(initialDraft.goal);
    setGeneratorSystemPrompt(initialDraft.generatorSystemPrompt ?? '');
    setShowSystemPrompt(Boolean(initialDraft.generatorSystemPrompt));
    setPassScore(initialDraft.passScore);
    setRubric(
      initialDraft.rubric.map(c => ({
        name: c.name,
        description: c.description,
        weight: c.weight,
      })),
    );
    setMaxIterations(initialDraft.maxIterations);
    setMaxBudgetUsd(initialDraft.maxBudgetUsd);
    setEffort(initialDraft.effort);
    setSubmitError(null);
  }, [initialDraft]);

  // Rubric modifiers
  const handleAddCriterion = () => {
    setRubric([...rubric, { name: '', description: '', weight: 3 }]);
  };

  const handleRemoveCriterion = (index: number) => {
    if (rubric.length <= 1) return;
    setRubric(rubric.filter((_, i) => i !== index));
  };

  const handleCriterionChange = (index: number, key: keyof Omit<RubricCriterion, 'id'>, value: any) => {
    const updated = [...rubric];
    updated[index] = { ...updated[index], [key]: value };
    setRubric(updated);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError(null);

    if (!name.trim()) return setSubmitError('Loop Name is required.');
    if (!goal.trim()) return setSubmitError('System Goal is required.');

    const invalidCriterion = rubric.some(c => !c.name.trim() || !c.description.trim());
    if (invalidCriterion) return setSubmitError('All rubric criteria must have a name and description.');

    setIsSubmitting(true);

    try {
      const created = await store.createLoop({
        name: name.trim(),
        goal: goal.trim(),
        generatorSystemPrompt: generatorSystemPrompt.trim() || undefined,
        rubric: rubric.map(c => ({
          id: crypto.randomUUID(),
          name: c.name.trim(),
          description: c.description.trim(),
          weight: c.weight,
        })),
        passScore,
        maxIterations,
        maxTurnsPerIteration: 1,
        maxBudgetUsd,
        effort,
        allowWebSearch: false,
      });

      await store.startRun(created.id);
      onClearDraft?.();
      onLoopCreated(created.id);
    } catch (err: any) {
      console.error(err);
      setIsSubmitting(false);
      setSubmitError(err.message || 'An error occurred while launching the loop.');
    }
  };

  return (
    <div className="w-full max-w-3xl mx-auto bg-lf-surface border border-lf-border rounded-xl p-6 md:p-8 shadow-[0_4px_30px_rgba(0,0,0,0.4)] backdrop-blur-md">
      <div className="mb-6">
        <h2 className="text-xl font-bold font-mono tracking-wide text-white border-b border-lf-border pb-3 flex items-center justify-between gap-3">
          <span>// CREATE SELF-IMPROVEMENT LOOP</span>
          <div className="flex items-center gap-2">
            {initialDraft && onClearDraft && (
              <button
                type="button"
                onClick={onClearDraft}
                className="text-[10px] font-mono px-2 py-0.5 rounded border border-lf-border text-lf-text-dim hover:text-white"
              >
                [Clear Clone]
              </button>
            )}
            <span className="text-[10px] text-lf-accent uppercase font-normal tracking-widest px-2 py-0.5 rounded border border-lf-accent/30 bg-lf-accent/5">
              Engine Configurator
            </span>
          </div>
        </h2>
        <p className="text-xs text-lf-text-dim mt-2 leading-relaxed">
          Define the objective, rubric evaluation vectors, resource budgets, and reasoning thresholds. The system will iterate autonomously until success criteria are met.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* 1. Loop name */}
        <div>
          <label className="block text-xs font-mono uppercase tracking-wider text-lf-accent mb-2">
            1. Loop Name
          </label>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Dialogue Terminology Optimizer"
            className="w-full px-4 py-2.5 rounded bg-lf-bg border border-lf-border text-white text-sm font-sans focus:outline-none focus:border-lf-accent focus:shadow-[0_0_10px_rgba(249,115,22,0.15)] transition-all duration-200"
          />
        </div>

        {/* 2. Goal textarea */}
        <div>
          <label className="block text-xs font-mono uppercase tracking-wider text-lf-accent mb-2">
            2. System Goal / Task Objective
          </label>
          <textarea
            rows={3}
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder="Describe the ultimate objective here. For example: Write a screenplay dialogue between two astronauts debating orbital physics."
            className="w-full px-4 py-3 rounded bg-lf-bg border border-lf-border text-white text-sm leading-relaxed focus:outline-none focus:border-lf-accent focus:shadow-[0_0_10px_rgba(249,115,22,0.15)] transition-all duration-200"
          />
        </div>

        {/* 3. Generator system prompt */}
        <div className="border border-lf-border/50 rounded bg-lf-bg/40 p-4">
          <button
            type="button"
            onClick={() => setShowSystemPrompt(!showSystemPrompt)}
            className="flex items-center justify-between w-full text-xs font-mono uppercase tracking-wider text-lf-text-dim hover:text-white transition-colors duration-200"
          >
            <span>3. Generator System Prompt (Optional)</span>
            <span className="text-[#f97316] font-bold text-sm">
              {showSystemPrompt ? '[-]' : '[+]'}
            </span>
          </button>

          {showSystemPrompt && (
            <div className="mt-3">
              <p className="text-[10px] text-lf-text-dim mb-2 leading-relaxed">
                Add system role definitions, style specifications, or negative prompts. Leave blank to let the generator proceed with basic instructions.
              </p>
              <textarea
                rows={4}
                value={generatorSystemPrompt}
                onChange={(e) => setGeneratorSystemPrompt(e.target.value)}
                placeholder="You are an expert screenwriter trained in technical astrophysics dialog. Maintain suspense and keep responses strictly in screenplay format..."
                className="w-full px-3 py-2 rounded bg-lf-bg border border-lf-border text-white text-xs font-mono leading-relaxed focus:outline-none focus:border-lf-accent focus:shadow-[0_0_10px_rgba(249,115,22,0.15)] transition-all duration-200"
              />
            </div>
          )}
        </div>

        {/* 4. Pass score threshold & Web search status */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-mono uppercase tracking-wider text-lf-accent mb-2">
              4. Pass Score Threshold
            </label>
            <div className="flex items-center space-x-3">
              <input
                type="range"
                min="5.0"
                max="10.0"
                step="0.5"
                value={passScore}
                onChange={(e) => setPassScore(parseFloat(e.target.value))}
                className="flex-1 accent-lf-accent bg-lf-bg"
              />
              <span className="w-12 text-center text-sm font-mono font-bold text-white bg-lf-bg border border-lf-border px-2 py-1 rounded">
                {passScore.toFixed(1)}
              </span>
            </div>
            <p className="text-[9px] text-lf-text-dim mt-1">
              Minimum overall weighted average required to mark the run as successful.
            </p>
          </div>

          <div className="flex flex-col justify-end pb-1.5 opacity-50">
            <label className="flex items-center cursor-not-allowed select-none space-x-3 mt-4 md:mt-0">
              <div className="relative">
                <input type="checkbox" checked={false} disabled className="sr-only" />
                <div className="w-10 h-6 bg-lf-bg rounded-full border border-lf-border"></div>
                <div className="absolute top-1 left-1 w-4 h-4 rounded-full bg-gray-600"></div>
              </div>
              <div>
                <span className="text-xs font-mono uppercase tracking-wider text-white">
                  Enable Web Search Tools{' '}
                  <span className="text-[9px] text-lf-accent">(Single-turn mode)</span>
                </span>
                <p className="text-[9px] text-lf-text-dim">Unavailable in single-turn Groq generator mode.</p>
              </div>
            </label>
          </div>
        </div>

        {/* 5. Rubric criteria dynamic list */}
        <div className="border border-lf-border rounded bg-lf-bg/25 p-4">
          <div className="flex items-center justify-between border-b border-lf-border/50 pb-2 mb-4">
            <span className="text-xs font-mono uppercase tracking-wider text-lf-accent">
              5. Rubric Evaluation Criteria
            </span>
            <button
              type="button"
              onClick={handleAddCriterion}
              className="px-2.5 py-1 text-[10px] font-mono border border-lf-accent/30 text-lf-accent hover:bg-lf-accent/15 hover:border-lf-accent rounded transition-all duration-200"
            >
              [+ Add Vector]
            </button>
          </div>

          <div className="space-y-4">
            {rubric.map((criterion, idx) => (
              <div key={idx} className="bg-lf-bg/50 border border-lf-border/60 rounded p-3 relative space-y-3">
                {rubric.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleRemoveCriterion(idx)}
                    className="absolute top-2 right-2 text-lf-text-dim hover:text-lf-red font-mono text-[10px]"
                  >
                    [Remove]
                  </button>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <div className="md:col-span-2">
                    <input
                      type="text"
                      placeholder="Criterion Name (e.g. Dialogue Realism)"
                      value={criterion.name}
                      onChange={(e) => handleCriterionChange(idx, 'name', e.target.value)}
                      className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-white text-xs focus:outline-none focus:border-lf-accent"
                    />
                  </div>
                  <div>
                    <div className="flex items-center space-x-2">
                      <span className="text-[10px] font-mono text-lf-text-dim">Weight:</span>
                      <input
                        type="range"
                        min="1"
                        max="5"
                        value={criterion.weight}
                        onChange={(e) => handleCriterionChange(idx, 'weight', parseInt(e.target.value))}
                        className="flex-1 accent-lf-accent bg-lf-bg"
                      />
                      <span className="text-xs font-mono font-bold text-lf-accent w-4 text-center">
                        {criterion.weight}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  <input
                    type="text"
                    placeholder="Rubric Description (what represents passing value for this dimension)"
                    value={criterion.description}
                    onChange={(e) => handleCriterionChange(idx, 'description', e.target.value)}
                    className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-white text-xs focus:outline-none focus:border-lf-accent"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 6. Max iterations, 7. Max turns, 8. Budget, 9. Effort */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 border-t border-lf-border pt-4">
          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-lf-accent mb-1.5">
              6. Max Iterations
            </label>
            <input
              type="number"
              min="1"
              max="50"
              value={maxIterations}
              onChange={(e) => setMaxIterations(parseInt(e.target.value) || 5)}
              className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-white text-xs font-mono focus:outline-none focus:border-lf-accent"
            />
          </div>

          <div className="opacity-50">
            <label className="block text-[10px] font-mono uppercase tracking-wider text-lf-accent mb-1.5">
              7. Max Turns <span className="text-[9px] text-lf-text-dim">(Fixed: 1)</span>
            </label>
            <input
              type="number"
              disabled
              value={1}
              className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-gray-400 text-xs font-mono cursor-not-allowed"
            />
          </div>

          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-lf-accent mb-1.5">
              8. Budget (USD)
            </label>
            <input
              type="number"
              step="0.05"
              min="0.05"
              max="100"
              value={maxBudgetUsd}
              onChange={(e) => setMaxBudgetUsd(parseFloat(e.target.value) || 1.00)}
              className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-white text-xs font-mono focus:outline-none focus:border-lf-accent"
            />
          </div>

          <div>
            <label className="block text-[10px] font-mono uppercase tracking-wider text-lf-accent mb-1.5">
              9. Effort Level
            </label>
            <select
              value={effort}
              onChange={(e) => setEffort(e.target.value as Effort)}
              className="w-full px-3 py-1.5 rounded bg-lf-bg border border-lf-border text-white text-xs font-mono focus:outline-none focus:border-lf-accent"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
              <option value="xhigh">X-High</option>
              <option value="max">Max</option>
            </select>
          </div>
        </div>

        {submitError && (
          <div className="p-3 bg-lf-red/10 border border-lf-red/30 rounded text-xs text-lf-red font-mono">
            Error: {submitError}
          </div>
        )}

        <div className="pt-2">
          <button
            type="submit"
            disabled={isSubmitting}
            className={`w-full py-3 rounded-lg text-sm font-mono uppercase font-semibold border transition-all duration-300 ${
              isSubmitting
                ? 'bg-lf-accent/5 border-lf-accent/30 text-lf-accent cursor-wait animate-pulse'
                : 'bg-lf-accent text-[#07080a] border-transparent hover:bg-transparent hover:text-lf-accent hover:border-lf-accent hover:shadow-[0_0_20px_rgba(249,115,22,0.35)]'
            }`}
          >
            {isSubmitting ? 'Initializing Self-Improving Loop...' : '[ Execute Loop Operations ]'}
          </button>
        </div>
      </form>
    </div>
  );
}
