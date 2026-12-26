"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon } from "lucide-react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostCloseButton } from "@/components/host-close-button";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { materialRangeLabel } from "@/components/topic-cards";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { SplitDraftDocument, TopicDraft } from "@/src/core";

export interface OutlineTopicItem extends TopicDraft {
	selected: boolean;
}

export interface TopicSplitOutlineProps {
	/** Destination wording hook: "create" for Home split, "add" for T-4b folder append. */
	mode: "create" | "add";
	subject: string;
	onSubjectChange: (next: string) => void;
	topics: readonly OutlineTopicItem[];
	documents: readonly SplitDraftDocument[];
	onToggle: (id: string) => void;
	onInlineInput?: () => void;
	onEdit: (id: string, next: { title: string; goal: string }) => void;
	onMove: (index: number, direction: -1 | 1) => void;
	onSubmit: () => void;
	onClose: () => void;
	/** Optional extension slots for AI refine / extra controls; empty renders nothing. */
	headerActions?: ReactNode;
	refineSlot?: ReactNode;
	footerLeading?: ReactNode;
	hideCloseButton?: boolean;
	committing?: boolean;
	/** True when a retryable commit failure locked the canonical payload for safe replay. */
	locked?: boolean;
	error?: string | null;
	conflict?: boolean;
	onRetry?: () => void;
}

export function TopicSplitOutline({
	mode,
	subject,
	onSubjectChange,
	topics,
	documents,
	onToggle,
	onInlineInput,
	onEdit,
	onMove,
	onSubmit,
	onClose,
	headerActions,
	refineSlot,
	footerLeading,
	hideCloseButton = false,
	committing = false,
	locked = false,
	error = null,
	conflict = false,
	onRetry,
}: TopicSplitOutlineProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const editDisabled = committing || locked || conflict;
	const selectedCount = topics.filter((topic) => topic.selected).length;
	const noun = selectedCount === 1 ? "topic" : "topics";
	const confirmLabel = mode === "add" ? `Add ${selectedCount} ${noun}` : `Create ${selectedCount} ${noun}`;
	const canSubmit = selectedCount > 0 && subject.trim().length > 0 && !committing && !conflict;
	const rowRefs = useRef(new Map<string, HTMLLIElement>());

	const moveWithFocus = (index: number, direction: -1 | 1) => {
		const target = topics[index];
		const nextIndex = index + direction;
		if (!target || nextIndex < 0 || nextIndex >= topics.length || editDisabled) return;
		onMove(index, direction);
		const want = direction === -1
			? (nextIndex === 0 ? "down" : "up")
			: (nextIndex === topics.length - 1 ? "up" : "down");
		queueMicrotask(() => {
			rowRefs.current.get(target.id)?.querySelector<HTMLButtonElement>(`[data-move-dir="${want}"]`)?.focus({ preventScroll: true });
		});
	};

	return (
		<div data-testid="topic-split-outline" className="mx-auto flex w-full max-w-[48rem] flex-col px-4 pt-[clamp(1.5rem,7dvh,4rem)] pb-6">
			<header className={cn("flex items-center gap-2 pb-4", hideCloseButton && "pr-12")}>
				<input
					type="text"
					spellCheck={false}
					maxLength={80}
					value={subject}
					disabled={editDisabled}
					aria-label="Subject name"
					data-testid="topic-split-subject"
					onChange={(event) => onSubjectChange(event.target.value)}
					className="min-w-0 flex-1 rounded-md bg-transparent px-1 font-title text-[clamp(1.5rem,5vw,2.25rem)] leading-tight tracking-tight text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
				/>
				{headerActions}
				{!hideCloseButton && (
					<HostCloseButton
						aria-label="Close topic outline"
						data-testid="topic-split-close"
						disabled={committing}
						onClick={onClose}
						className="size-9 rounded-md border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
					/>
				)}
			</header>

			<ol data-testid="topic-split-list" className="border-y border-border">
				{topics.map((topic, index) => (
					<TopicOutlineRow
						key={topic.id}
						refCallback={(el) => {
							if (el) rowRefs.current.set(topic.id, el);
							else rowRefs.current.delete(topic.id);
						}}
						topic={topic}
						number={index + 1}
						isFirst={index === 0}
						isLast={index === topics.length - 1}
						rangeLabel={materialRangeLabel(topic.material, documents)}
						editing={editingId === topic.id && !editDisabled}
						disabled={editDisabled}
						onStartEdit={() => setEditingId(topic.id)}
						onEndEdit={() => setEditingId((current) => (current === topic.id ? null : current))}
						onToggle={() => onToggle(topic.id)}
						onInlineInput={onInlineInput}
						onCommitEdit={(next) => {
							onEdit(topic.id, next);
							setEditingId((current) => (current === topic.id ? null : current));
						}}
						onMove={(direction) => moveWithFocus(index, direction)}
					/>
				))}
			</ol>

			{refineSlot}

			{error && (
				<div role="alert" data-testid="topic-split-commit-error" className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive">
					<span className="min-w-0 flex-1 break-words">{error}</span>
					{locked && !conflict && onRetry && (
						<Button type="button" variant="outline" size="sm" data-testid="topic-split-retry" disabled={committing} onClick={onRetry}>
							Retry
						</Button>
					)}
				</div>
			)}

			<footer className="mt-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3">
					{footerLeading}
					<span role="status" data-testid="topic-split-selection-status" className="font-ui text-xs tabular-nums text-muted-foreground">
						{selectedCount} of {topics.length} selected
					</span>
				</div>
				<Button
					type="button"
					data-testid="topic-split-confirm"
					disabled={!canSubmit || (locked && !onRetry)}
					aria-busy={committing || undefined}
					onClick={locked && onRetry ? onRetry : onSubmit}
				>
					{committing && <BrailleSpinner />}
					{committing ? (mode === "add" ? "Adding…" : "Creating…") : locked && !conflict ? `Retry ${confirmLabel.toLowerCase()}` : confirmLabel}
				</Button>
			</footer>
		</div>
	);
}

function TopicOutlineRow({
	refCallback,
	topic,
	number,
	isFirst,
	isLast,
	rangeLabel,
	editing,
	disabled,
	onStartEdit,
	onEndEdit,
	onToggle,
	onInlineInput,
	onCommitEdit,
	onMove,
}: {
	refCallback: (el: HTMLLIElement | null) => void;
	topic: OutlineTopicItem;
	number: number;
	isFirst: boolean;
	isLast: boolean;
	rangeLabel: string;
	editing: boolean;
	disabled: boolean;
	onStartEdit: () => void;
	onEndEdit: () => void;
	onToggle: () => void;
	onInlineInput?: () => void;
	onCommitEdit: (next: { title: string; goal: string }) => void;
	onMove: (direction: -1 | 1) => void;
}) {
	const controller = useOptionalInteractionLayers();
	const readRef = useRef<HTMLButtonElement>(null);
	const titleRef = useRef<HTMLInputElement>(null);
	const editorRef = useRef<HTMLDivElement>(null);
	const dirtyRef = useRef(false);
	const [draftTitle, setDraftTitle] = useState(topic.title);
	const [draftGoal, setDraftGoal] = useState(topic.goal);
	const rangeId = `topic-split-range-${topic.id}`;

	const notifyInlineInput = () => {
		if (dirtyRef.current) return;
		dirtyRef.current = true;
		onInlineInput?.();
	};

	const beginEdit = () => {
		if (disabled) return;
		dirtyRef.current = false;
		setDraftTitle(topic.title);
		setDraftGoal(topic.goal);
		onStartEdit();
		queueMicrotask(() => {
			titleRef.current?.focus({ preventScroll: true });
		});
	};

	const commit = (restoreFocus: boolean) => {
		dirtyRef.current = false;
		const nextTitle = draftTitle.trim() || topic.title;
		const nextGoal = draftGoal.trim() || topic.goal;
		onCommitEdit({ title: nextTitle, goal: nextGoal });
		if (restoreFocus) {
			queueMicrotask(() => {
				readRef.current?.focus({ preventScroll: true });
			});
		}
	};

	const cancel = (restoreFocus: boolean) => {
		dirtyRef.current = false;
		setDraftTitle(topic.title);
		setDraftGoal(topic.goal);
		onEndEdit();
		if (restoreFocus) {
			queueMicrotask(() => {
				readRef.current?.focus({ preventScroll: true });
			});
		}
	};

	return (
		<li
			ref={refCallback}
			data-testid={`topic-split-row-${topic.id}`}
			className={cn(
				"relative grid h-[60px] grid-cols-[1.5rem_minmax(0,1fr)_auto_auto_1.25rem] items-center gap-x-1.5 rounded-md sm:grid-cols-[2rem_minmax(0,1fr)_auto_auto_1.5rem] sm:gap-x-3",
				!isLast && "after:pointer-events-none after:absolute after:top-[calc(50%+12px)] after:bottom-[calc(-50%+12px)] after:left-[0.75rem] after:w-px after:bg-border sm:after:left-[1rem]",
			)}
		>
			<span aria-hidden="true" className="text-center font-ui text-xs tabular-nums text-foreground">
				{number}
			</span>

			{editing ? (
				<div
					ref={editorRef}
					data-testid={`topic-split-editor-${topic.id}`}
					className="grid h-12 min-w-0 grid-rows-[1.5rem_1.5rem] items-center"
					onKeyDown={(event) => {
						if (event.nativeEvent.isComposing) return;
						if (event.key === "Escape") {
							controller?.claimEscape(event);
							event.preventDefault();
							event.stopPropagation();
							cancel(true);
							return;
						}
						if (event.key === "Enter") {
							event.preventDefault();
							event.stopPropagation();
							commit(true);
						}
					}}
					onBlur={(event) => {
						if (editorRef.current?.contains(event.relatedTarget)) return;
						commit(false);
					}}
				>
					<input
						ref={titleRef}
						type="text"
						spellCheck={false}
						maxLength={80}
						value={draftTitle}
						aria-label={`Title of topic ${number}`}
						data-testid={`topic-split-title-input-${topic.id}`}
						onChange={(event) => {
							notifyInlineInput();
							setDraftTitle(event.target.value);
						}}
						className="h-6 min-w-0 rounded-(--lh-radius-md-in2) bg-transparent px-1 font-prose text-sm font-semibold text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring sm:text-base"
					/>
					<input
						type="text"
						spellCheck={false}
						maxLength={600}
						value={draftGoal}
						placeholder="Goal"
						aria-label={`Goal of topic ${number}`}
						data-testid={`topic-split-goal-input-${topic.id}`}
						onChange={(event) => {
							notifyInlineInput();
							setDraftGoal(event.target.value);
						}}
						className="h-6 min-w-0 rounded-(--lh-radius-md-in2) bg-transparent px-1 font-prose text-xs text-muted-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring sm:text-sm"
					/>
				</div>
			) : (
				<button
					ref={readRef}
					type="button"
					disabled={disabled}
					aria-label={`Edit topic ${number}: ${topic.title}`}
					aria-describedby={rangeLabel ? rangeId : undefined}
					title={`Edit ${topic.title}`}
					data-testid={`topic-split-read-${topic.id}`}
					onClick={beginEdit}
					className="group flex min-h-9 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-(--lh-radius-md-in2) pr-2 pl-1 text-left text-sm font-semibold text-foreground transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-60 sm:text-base"
				>
					<span className="min-w-0 truncate">{topic.title}</span>
					<PencilIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
				</button>
			)}

			<span
				id={rangeId}
				data-testid={`topic-split-range-${topic.id}`}
				className="shrink-0 font-ui text-xs tabular-nums text-muted-foreground"
			>
				{rangeLabel}
			</span>

			<div className="flex shrink-0 items-center">
				<button
					type="button"
					data-move-dir="up"
					data-testid={`topic-split-move-up-${topic.id}`}
					aria-label={`Move topic ${number} up: ${topic.title}`}
					disabled={disabled || isFirst}
					onClick={() => onMove(-1)}
					className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
				>
					<ArrowUpIcon aria-hidden="true" className="size-3.5" />
				</button>
				<button
					type="button"
					data-move-dir="down"
					data-testid={`topic-split-move-down-${topic.id}`}
					aria-label={`Move topic ${number} down: ${topic.title}`}
					disabled={disabled || isLast}
					onClick={() => onMove(1)}
					className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-30 disabled:hover:bg-transparent"
				>
					<ArrowDownIcon aria-hidden="true" className="size-3.5" />
				</button>
			</div>

			<input
				type="checkbox"
				checked={topic.selected}
				disabled={disabled}
				aria-label={`Include topic ${number}: ${topic.title}`}
				data-testid={`topic-split-check-${topic.id}`}
				onChange={onToggle}
				className="size-4 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50"
			/>
		</li>
	);
}
