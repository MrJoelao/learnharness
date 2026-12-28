import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { MicIcon, SquareIcon } from "lucide-react";
import { motion } from "motion/react";
import { joinDictation, useDictation, type Dictation } from "@/components/dictation";
import { PlanModelControl } from "@/components/plan-model-control";
import { syncActionButton } from "@/components/topic-split-chat/controls";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { EffectiveModelSpec } from "@/src/core";

export function createPlannerInstruction(initial: string) {
	let value = initial;
	const listeners = new Set<() => void>();
	return {
		get: () => value,
		hasText: () => Boolean(value.trim()),
		subscribe(listener: () => void) {
			listeners.add(listener);
			return () => { listeners.delete(listener); };
		},
		set(update: string | ((current: string) => string)) {
			const next = typeof update === "function" ? update(value) : update;
			if (next === value) return;
			value = next;
			for (const listener of listeners) listener();
		},
	};
}

interface PlanChatComposerProps {
	instruction: ReturnType<typeof createPlannerInstruction>;
	composerRef: RefObject<HTMLTextAreaElement | null>;
	planModelTrigger: RefObject<HTMLButtonElement | null>;
	model: EffectiveModelSpec | undefined;
	onModelChange: (model: EffectiveModelSpec) => void;
	hasConversation: boolean;
	reduceMotion: boolean | null;
	chatExpanded: boolean;
	refining: boolean;
	closing: boolean;
	refineDisabled: boolean;
	refineError: string | null;
	refineCanSwitchModel: boolean;
	runRefine: (text: string) => Promise<unknown>;
	cancelInFlightRefine: () => void;
}

export function PlanChatComposer({
	instruction, composerRef, planModelTrigger, model, onModelChange, hasConversation,
	reduceMotion, chatExpanded, refining, closing, refineDisabled, refineError,
	refineCanSwitchModel, runRefine, cancelInFlightRefine,
}: PlanChatComposerProps) {
	const refineInstruction = useSyncExternalStore(instruction.subscribe, instruction.get, instruction.get);
	const dictation = useDictation({
		append: (text) => instruction.set((current) => joinDictation(current, text)),
		destination: "explicit",
		disabled: refineDisabled || closing,
	});
	const actionButtonRef = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (actionButtonRef.current) syncActionButton(actionButtonRef.current, refining);
	}, [refining]);

	return (
		<motion.form
			layout={reduceMotion ? false : "position"}
			layoutDependency={chatExpanded}
			data-testid="topic-split-refine-form"
			className="copilot-composer mt-auto"
			onSubmit={(event) => {
				event.preventDefault();
				composerRef.current?.focus({ preventScroll: true });
				void runRefine(instruction.get());
			}}
		>
			{refineError && (
				<div className="mb-1 flex flex-wrap items-center gap-2">
					<p role="alert" data-testid="topic-split-refine-error" className="text-sm text-destructive">{refineError}</p>
					{refineCanSwitchModel && (
						<Button type="button" variant="outline" size="xs" data-testid="topic-split-refine-switch-model" disabled={refineDisabled || refining || closing}
							onClick={() => planModelTrigger.current?.click()}>
							Switch model
						</Button>
					)}
				</div>
			)}
			<div className="copilot-composer-surface">
				{dictation.active ? (
					<ShellDeskDictationMeter dictation={dictation} />
				) : (
					<textarea
						ref={composerRef}
						rows={1}
						value={refineInstruction}
						disabled={refineDisabled}
						maxLength={2000}
						placeholder={!hasConversation ? "What do you want to learn?" : "Ask about the study plan or request a change…"}
						aria-label="Message the planner"
						data-testid="topic-split-refine-input"
						onChange={(event) => instruction.set(event.target.value)}
						onKeyDown={(event) => {
							if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
							event.preventDefault();
							event.currentTarget.form?.requestSubmit();
						}}
						className="copilot-composer-input font-sans lh-no-drag"
					/>
				)}
				<div className="copilot-composer-actions">
					<button
						type="button"
						onClick={dictation.toggle}
						disabled={refineDisabled || closing || dictation.phase === "stopping"}
						aria-label={dictation.active ? "Stop dictation" : "Dictate"}
						aria-pressed={dictation.active}
						data-testid="topic-split-mic"
						className={cn(
							"copilot-btn-pill-mic lh-no-drag",
							dictation.active && "is-recording",
						)}
					>
						{dictation.active ? <SquareIcon aria-hidden="true" className="size-3.5" fill="currentColor" /> : <MicIcon aria-hidden="true" className="size-[18px]" />}
					</button>
					<button
						ref={actionButtonRef}
						type={refining ? "button" : "submit"}
						className="slp-assistant-send lh-no-drag"
						data-testid={refining ? "topic-split-refine-cancel" : "topic-split-refine-submit"}
						disabled={!refining && (refineDisabled || !refineInstruction.trim())}
						aria-disabled={!refining && (refineDisabled || !refineInstruction.trim())}
						onClick={(event) => {
							if (!refining) return;
							event.preventDefault();
							cancelInFlightRefine();
							composerRef.current?.focus({ preventScroll: true });
						}}
					/>
				</div>
			</div>
			<div className="copilot-composer-footer flex min-h-7 flex-wrap items-center gap-1 lh-no-drag">
				<PlanModelControl selected={model} onChange={onModelChange} triggerRef={planModelTrigger} disabled={refineDisabled || refining || closing} />
			</div>
		</motion.form>
	);
}

const SHELLDESK_METER_CELLS = Array.from({ length: 40 }, (_, index) => index);

function ShellDeskDictationMeter({ dictation }: { dictation: Dictation }) {
	const meterRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const meter = meterRef.current;
		if (!meter) return;
		const bars = Array.from(meter.querySelectorAll("span"));
		const levels = new Uint8Array(bars.length).fill(2);
		const id = window.setInterval(() => {
			const normalized = Math.min(1, Math.max(0, dictation.levelRef.current * 3.5));
			const next = 2 + Math.round(normalized * 14);
			bars.forEach((bar, index) => {
				const height = levels[index + 1] ?? next;
				if (levels[index] !== height) bar.style.scale = `1 ${height / 16}`;
				levels[index] = height;
			});
		}, 60);
		return () => window.clearInterval(id);
	}, [dictation.levelRef]);

	return (
		<div
			role="status"
			aria-label="Recording voice input"
			data-testid="topic-split-dictation-bar"
			className="lh-shelldesk-dictation-bar flex min-h-9 min-w-0 flex-1 items-center gap-2 py-2"
		>
			<span aria-hidden="true" className="lh-shelldesk-dictation-dot size-1.5 shrink-0 rounded-full bg-destructive" />
			<div ref={meterRef} aria-hidden="true" className="lh-shelldesk-dictation-meter flex h-4 min-w-0 flex-1 items-center gap-[2px]">
				{SHELLDESK_METER_CELLS.map((index) => (
					<span
						key={index}
						className="h-full min-w-0 flex-1 rounded-full bg-destructive/70"
						style={{ scale: "1 0.125", ["--i" as string]: index }}
					/>
				))}
			</div>
		</div>
	);
}
