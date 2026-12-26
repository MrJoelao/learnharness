"use client";

import { useRef, useState, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PencilIcon } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { BrailleSpinner } from "@/components/braille-spinner";
import { HostCloseButton } from "@/components/host-close-button";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { materialRangeLabel } from "@/components/topic-cards";
import { Button } from "@/components/ui/button";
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
	headerActions?: ReactNode;
	footerLeading?: ReactNode;
	hideCloseButton?: boolean;
	/** Compact mode for the right-side floating card when chat is expanded (title lives above the chat). */
	compact?: boolean;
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
	footerLeading,
	hideCloseButton = false,
	compact = false,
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
	const reduceMotion = useReducedMotion();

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
		<div data-testid="topic-split-outline" className={compact ? "flex w-full flex-col px-3.5 py-2.5" : "mx-auto flex w-full max-w-3xl flex-col px-4 pt-3 pb-5 sm:px-7"}>
			{!compact && (
				<header className="flex flex-wrap items-end justify-between gap-3 pb-4">
					<div className="min-w-0 flex-1 basis-52">
						<input
							type="text"
							spellCheck={false}
							maxLength={80}
							value={subject}
							disabled={editDisabled}
							aria-label="Subject name"
							data-testid="topic-split-subject"
							onChange={(event) => onSubjectChange(event.target.value)}
							className="w-full min-w-0 rounded-md bg-transparent font-title text-[clamp(1.5rem,4vw,2.25rem)] leading-tight tracking-tight text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-60"
						/>
						<p className="mt-1 text-xs text-muted-foreground">{documents.length} {documents.length === 1 ? "document" : "documents"}</p>
					</div>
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
			)}

			<ol data-testid="topic-split-list" className={compact ? "divide-y divide-border/40" : "divide-y divide-border border-y border-border"}>
				{topics.map((topic, index) => (
					<motion.li
						key={topic.id}
						layout={reduceMotion ? false : "position"}
						layoutDependency={topics}
						initial={reduceMotion ? false : { opacity: 0 }}
						animate={{ opacity: 1 }}
						data-testid={`topic-split-row-${topic.id}`}
						ref={(el) => {
							if (el) rowRefs.current.set(topic.id, el);
							else rowRefs.current.delete(topic.id);
						}}
					>
						<TopicOutlineRow
							topic={topic}
							number={index + 1}
							isFirst={index === 0}
							isLast={index === topics.length - 1}
							rangeLabel={topic.material.map((range) => {
								const doc = documents.find(({ sourceId }) => sourceId === range.sourceId);
								return [doc?.name, materialRangeLabel([range], documents)].filter(Boolean).join(" · ");
							}).join(" / ")}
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
					</motion.li>
				))}
			</ol>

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

			<footer className={compact ? "mt-3 flex flex-wrap items-center justify-between gap-2" : "mt-4 flex flex-wrap items-center justify-between gap-3"}>
				<div className="flex min-w-0 items-center gap-3">
					{footerLeading}
					<span role="status" data-testid="topic-split-selection-status" className="font-ui text-xs tabular-nums text-muted-foreground">
						{selectedCount} of {topics.length} selected
					</span>
				</div>
				<Button
					type="button"
					variant={compact ? "secondary" : "default"}
					size={compact ? "sm" : "default"}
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
	const goalId = `topic-split-goal-${topic.id}`;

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
		if (dirtyRef.current) {
			dirtyRef.current = false;
			const nextTitle = draftTitle.trim() || topic.title;
			const nextGoal = draftGoal.trim() || topic.goal;
			onCommitEdit({ title: nextTitle, goal: nextGoal });
		} else {
			onEndEdit();
		}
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
		<div className="grid grid-cols-[1.25rem_1.25rem_minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1 py-3 sm:gap-x-3">
			<span aria-hidden="true" className="pt-1 text-center font-ui text-xs tabular-nums text-muted-foreground">
				{number}
			</span>
			<input
				type="checkbox"
				checked={topic.selected}
				disabled={disabled}
				aria-label={`Include topic ${number}: ${topic.title}`}
				data-testid={`topic-split-check-${topic.id}`}
				onChange={onToggle}
				className="mt-1 size-4 cursor-pointer accent-primary disabled:cursor-default disabled:opacity-50"
			/>

			{editing ? (
				<div
					ref={editorRef}
					data-testid={`topic-split-editor-${topic.id}`}
					className="lh-field grid min-w-0 items-center rounded-md"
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
					<textarea
						rows={2}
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
						className="field-sizing-content max-h-32 min-w-0 resize-none rounded-(--lh-radius-md-in2) bg-transparent px-1 font-prose text-sm text-muted-foreground outline-none placeholder:text-muted-foreground/70 focus-visible:ring-1 focus-visible:ring-ring"
					/>
				</div>
			) : (
				<div className="min-w-0">
					<button
						ref={readRef}
						type="button"
						disabled={disabled}
						aria-label={`Edit topic ${number}: ${topic.title}`}
						aria-describedby={`${goalId} ${rangeId}`}
						title={`Edit ${topic.title}`}
						data-testid={`topic-split-read-${topic.id}`}
						onClick={beginEdit}
						className="group flex w-full min-w-0 cursor-pointer items-start justify-between gap-2 rounded-(--lh-radius-md-in2) px-1 text-left text-sm text-foreground transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-default disabled:opacity-60"
					>
						<span className="min-w-0 font-semibold [overflow-wrap:anywhere]">{topic.title}</span>
						<PencilIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
					</button>
					<p id={goalId} className="mt-1 px-1 font-prose text-sm text-muted-foreground [overflow-wrap:anywhere]">{topic.goal}</p>
				</div>
			)}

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

			<span
				id={rangeId}
				data-testid={`topic-split-range-${topic.id}`}
				className="col-start-3 col-span-2 px-1 font-ui text-xs tabular-nums text-muted-foreground [overflow-wrap:anywhere]"
			>
				{rangeLabel}
			</span>
		</div>
	);
}
