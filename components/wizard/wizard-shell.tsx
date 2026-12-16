"use client";
/**
 * The wizard shell: a stepped frame that knows nothing about its steps. The
 * caller injects the ordered list (id, title, component); the shell owns only
 * the position and the Back / Next / Done navigation. One step is mounted at a
 * time.
 */

import { useState, type ComponentType } from "react";

export interface WizardStep {
	readonly id: string;
	readonly title: string;
	readonly Component: ComponentType;
}

export function WizardShell({ steps, onDone }: { steps: readonly WizardStep[]; onDone: () => void }) {
	const [index, setIndex] = useState(0);
	const step = steps[index];
	if (!step) return null;
	const last = index === steps.length - 1;
	const { Component } = step;
	return (
		<div data-testid="wizard-shell" className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-baseline gap-3 px-6 pt-4">
				<h3 data-testid="wizard-step-title" className="font-title text-lg tracking-tight">{step.title}</h3>
				<span data-testid="wizard-progress" className="ml-auto text-xs text-muted-foreground/70">Step {index + 1} of {steps.length}</span>
			</div>
			<div data-testid={`wizard-step-${step.id}`} className="min-h-0 flex-1 overflow-y-auto px-6 py-4">
				<Component />
			</div>
			<footer className="flex shrink-0 items-center gap-2 border-t border-border px-6 py-3">
				<button type="button" data-testid="wizard-back" disabled={index === 0} onClick={() => setIndex(index - 1)} className="lh-pill flex cursor-pointer items-center border border-border text-xs text-muted-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-40">Back</button>
				<button type="button" data-testid="wizard-next" onClick={() => (last ? onDone() : setIndex(index + 1))} className="lh-pill ml-auto flex cursor-pointer items-center border border-foreground bg-foreground text-xs text-background transition-opacity hover:opacity-90">{last ? "Done" : "Next"}</button>
			</footer>
		</div>
	);
}
