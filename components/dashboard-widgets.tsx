"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import {
	ArrowRightIcon,
	ArrowUpRightIcon,
	CalendarIcon,
	ClipboardCheckIcon,
	RotateCcwIcon,
	StickyNoteIcon,
} from "lucide-react";
import type { PluginDashboardCardSize, ReviewQueueItem } from "@/src/core";
import type { CollectionFieldDef } from "@/components/collection-view";
import type { CourseLessonRow, LessonStatus } from "@/components/course-dashboard-types";
import type { DashboardCardDescriptor } from "@/components/dashboard-layout";
import { activePluginDashboardCards, PluginDashboardCardMount } from "@/components/plugin-dashboard-card";

type ActivePluginDashboardCard = ReturnType<typeof activePluginDashboardCards>[number];
import { EditableCardTitle } from "@/components/widget-board";
import { cn } from "@/lib/utils";

export const LESSON_STATUS_LABEL: Record<LessonStatus, string> = {
	probing: "Probing",
	free_recall: "Explain back",
	ready_to_evaluate: "Ready to evaluate",
	evaluating: "Evaluating",
	review_due: "Review due",
	evaluated: "Explained",
	in_progress: "In progress",
	not_started: "Not started",
};

export const LESSON_STATUS_RANK: Record<LessonStatus, number> = {
	probing: 0,
	free_recall: 1,
	ready_to_evaluate: 2,
	evaluating: 2,
	review_due: 3,
	in_progress: 4,
	evaluated: 5,
	not_started: 6,
};

export function toPluginCardDescriptors(
	pluginCards: readonly ActivePluginDashboardCard[],
	options?: { defaultHidden?: boolean },
): DashboardCardDescriptor[] {
	return pluginCards.map((card) => ({
		id: `plugin:${card.key}`,
		title: card.title,
		description: card.description,
		icon: card.icon,
		category: "plugins" as const,
		isPlugin: true,
		...(options?.defaultHidden ? { defaultHidden: true } : {}),
		defaultSize: card.defaultSize,
		allowedSizes: card.allowedSizes,
	}));
}

export function WidgetCardFrame({
	id,
	headingId,
	icon,
	cardTitle,
	defaultTitle,
	editing,
	onRename,
	rightSlot,
	headerClassName,
	className,
	children,
}: {
	id: string;
	headingId: string;
	icon: ReactNode;
	cardTitle: string;
	defaultTitle: string;
	editing: boolean;
	onRename: (next: string) => void;
	rightSlot?: ReactNode;
	headerClassName?: string;
	className?: string;
	children: ReactNode;
}) {
	return (
		<section aria-labelledby={headingId} className={cn("lh-surface-subtle rounded-xl border border-border p-4", className)}>
			<div className={cn("flex items-center justify-between gap-2", headerClassName)}>
				<h2 id={headingId} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
					{icon}
					<EditableCardTitle
						id={id}
						value={cardTitle}
						defaultTitle={defaultTitle}
						editing={editing}
						onRename={onRename}
					/>
				</h2>
				{rightSlot}
			</div>
			{children}
		</section>
	);
}

export function buildCommonLessonFields(options: {
	editing: boolean;
	getLessonHref: (lesson: CourseLessonRow) => string;
	renderStatusPill: (lesson: CourseLessonRow) => ReactNode;
	formatDate: (value: string) => string;
	includeCourseInSearch?: boolean;
	compactWidths?: boolean;
	lastStudiedDefaultVisible?: boolean;
	onNavigate?: () => void;
}): {
	name: CollectionFieldDef<CourseLessonRow>;
	status: CollectionFieldDef<CourseLessonRow>;
	goal: CollectionFieldDef<CourseLessonRow>;
	nextReview: CollectionFieldDef<CourseLessonRow>;
	lastStudied: CollectionFieldDef<CourseLessonRow>;
} {
	const {
		editing,
		getLessonHref,
		renderStatusPill,
		formatDate,
		includeCourseInSearch = false,
		compactWidths = false,
		lastStudiedDefaultVisible = true,
		onNavigate,
	} = options;
	return {
		name: {
			id: "name",
			label: "Name",
			required: true,
			defaultVisible: true,
			minWidth: compactWidths ? 140 : 160,
			defaultWidth: compactWidths ? 200 : 240,
			sortValue: (l) => l.title,
			searchText: (l) => (includeCourseInSearch ? `${l.title} ${l.goal} ${l.courseName}` : `${l.title} ${l.goal}`),
			renderCell: (l) => (
				<Link
					href={getLessonHref(l)}
					title={l.title}
					onClick={(event) => {
						if (editing) {
							event.preventDefault();
							return;
						}
						onNavigate?.();
					}}
					className="block truncate font-medium text-foreground hover:underline"
				>
					{l.title}
				</Link>
			),
		},
		status: {
			id: "status",
			label: "Status",
			defaultVisible: true,
			minWidth: compactWidths ? 96 : 105,
			defaultWidth: compactWidths ? 112 : 130,
			sortValue: (l) => LESSON_STATUS_RANK[l.status],
			facetValue: (l) => ({ value: l.status, label: LESSON_STATUS_LABEL[l.status] }),
			renderCell: (l) => renderStatusPill(l),
		},
		goal: {
			id: "goal",
			label: "Goal",
			defaultVisible: false,
			minWidth: 140,
			defaultWidth: 220,
			truncate: true,
			searchText: (l) => l.goal,
			renderCell: (l) => <span className="text-xs text-muted-foreground" title={l.goal}>{l.goal || "—"}</span>,
		},
		nextReview: {
			id: "nextReview",
			label: "Next review",
			icon: <CalendarIcon className="size-3 shrink-0" aria-hidden="true" />,
			defaultVisible: true,
			minWidth: compactWidths ? 96 : 105,
			defaultWidth: compactWidths ? 108 : 120,
			sortValue: (l) => l.nextReviewSortMs ?? Number.POSITIVE_INFINITY,
			renderCell: (l) => (
				<span className="font-mono text-xs tabular-nums text-muted-foreground">{l.nextReviewLabel}</span>
			),
			renderCardMeta: (l) =>
				l.nextReviewLabel !== "—" ? (
					<span className="font-mono text-xs tabular-nums text-muted-foreground">{l.nextReviewLabel}</span>
				) : null,
		},
		lastStudied: {
			id: "lastStudied",
			label: "Last studied",
			defaultVisible: lastStudiedDefaultVisible,
			minWidth: compactWidths ? 96 : 105,
			defaultWidth: compactWidths ? 108 : 120,
			align: "right",
			sortValue: (l) => (l.started ? Date.parse(l.updatedAt) || 0 : 0),
			renderCell: (l) => (
				<span className="font-mono text-xs tabular-nums text-muted-foreground">
					{l.started ? formatDate(l.updatedAt) : "—"}
				</span>
			),
			renderCardMeta: (l) =>
				l.started ? (
					<span className="font-mono text-xs tabular-nums text-muted-foreground">{formatDate(l.updatedAt)}</span>
				) : null,
		},
	};
}

export function DailyReviewWidget({
	id,
	headingId,
	cardTitle,
	defaultTitle,
	size,
	editing,
	onRename,
	dueCount,
	batch,
	disabled,
	actionLabel,
	emptyText,
	onStart,
}: {
	id: string;
	headingId: string;
	cardTitle: string;
	defaultTitle: string;
	size: PluginDashboardCardSize;
	editing: boolean;
	onRename: (next: string) => void;
	dueCount: number;
	batch: readonly ReviewQueueItem[];
	disabled: boolean;
	actionLabel: string;
	emptyText: string;
	onStart: () => void;
}) {
	return (
		<WidgetCardFrame
			id={id}
			headingId={headingId}
			icon={<RotateCcwIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
			cardTitle={cardTitle}
			defaultTitle={defaultTitle}
			editing={editing}
			onRename={onRename}
			rightSlot={<span className="font-mono text-xs tabular-nums text-muted-foreground">{dueCount} due</span>}
		>
			{dueCount > 0 ? (
				<div className={cn("mt-3 space-y-3", editing && "pointer-events-none")}>
					<ul className={cn(size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2" : "space-y-1.5")}>
						{batch.slice(0, size === "wide" ? 8 : size === "medium" ? 5 : 3).map((item) => (
							<li key={item.id} className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
								<span className="flex min-w-0 items-center gap-2">
									<span
										aria-hidden="true"
										className="size-1.5 shrink-0 rounded-full"
										style={{ backgroundColor: item.state === "fragile" ? "var(--primary)" : "color-mix(in oklab, var(--primary) 50%, var(--muted))" }}
									/>
									<span className="truncate text-foreground">{item.name}</span>
								</span>
								{size !== "compact" && (
									<span className="shrink-0 font-mono text-[10px] text-muted-foreground">
										{item.state === "fragile" ? "Fragile" : "Due"}
									</span>
								)}
							</li>
						))}
					</ul>
					<button
						type="button"
						disabled={disabled}
						onClick={onStart}
						className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50"
					>
						<span>{actionLabel}</span>
						<ArrowRightIcon className="size-3.5" aria-hidden="true" />
					</button>
				</div>
			) : (
				<p className="mt-2.5 text-xs text-muted-foreground">
					{emptyText}
				</p>
			)}
		</WidgetCardFrame>
	);
}

export interface InProgressWidgetItem {
	id: string;
	title: string;
	subtitle: string;
	href: string;
}

export function InProgressWidget({
	id,
	headingId,
	cardTitle,
	defaultTitle,
	size,
	editing,
	onRename,
	items,
	maxItems,
	emptyText,
	onItemClick,
}: {
	id: string;
	headingId: string;
	cardTitle: string;
	defaultTitle: string;
	size: PluginDashboardCardSize;
	editing: boolean;
	onRename: (next: string) => void;
	items: readonly InProgressWidgetItem[];
	maxItems: number;
	emptyText: string;
	onItemClick?: () => void;
}) {
	return (
		<WidgetCardFrame
			id={id}
			headingId={headingId}
			icon={<ClipboardCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
			cardTitle={cardTitle}
			defaultTitle={defaultTitle}
			editing={editing}
			onRename={onRename}
			rightSlot={<span className="font-mono text-xs tabular-nums text-muted-foreground">{items.length}</span>}
		>
			{items.length > 0 ? (
				<ul className={cn("mt-3", size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2" : "divide-y divide-border", editing && "pointer-events-none")}>
					{items.slice(0, maxItems).map((item) => (
						<li key={item.id} className={cn(size === "wide" ? "py-1" : "py-2 first:pt-0")}>
							<Link
								href={item.href}
								onClick={onItemClick}
								className="flex items-start justify-between gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
							>
								<span className="min-w-0">
									<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
									<span className="block text-xs text-muted-foreground">{item.subtitle}</span>
								</span>
								<ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
							</Link>
						</li>
					))}
				</ul>
			) : (
				<p className="mt-2.5 text-xs text-muted-foreground">
					{emptyText}
				</p>
			)}
		</WidgetCardFrame>
	);
}

export function ScratchpadWidget({
	id,
	headingId,
	cardTitle,
	defaultTitle,
	size,
	editing,
	onRename,
	value,
	placeholder,
	onChange,
}: {
	id: string;
	headingId: string;
	cardTitle: string;
	defaultTitle: string;
	size: PluginDashboardCardSize;
	editing: boolean;
	onRename: (next: string) => void;
	value: string;
	placeholder: string;
	onChange: (next: string) => void;
}) {
	return (
		<WidgetCardFrame
			id={id}
			headingId={headingId}
			icon={<StickyNoteIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
			cardTitle={cardTitle}
			defaultTitle={defaultTitle}
			editing={editing}
			onRename={onRename}
			rightSlot={
				value.length >= 3600 ? (
					<span className="font-mono text-[11px] tabular-nums text-muted-foreground">
						{value.length} / 4000
					</span>
				) : undefined
			}
		>
			<textarea
				data-no-card-drag="true"
				aria-label={cardTitle}
				rows={size === "wide" ? 8 : size === "medium" ? 6 : 4}
				maxLength={4000}
				value={value}
				placeholder={placeholder}
				onPointerDown={(event) => event.stopPropagation()}
				onChange={(event) => onChange(event.target.value)}
				className="mt-2.5 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
			/>
		</WidgetCardFrame>
	);
}

export function PluginWidgetCard({
	card,
	cardTitle,
	size,
	editing,
	preview = false,
}: {
	card: ActivePluginDashboardCard;
	cardTitle: string;
	size: PluginDashboardCardSize;
	editing: boolean;
	preview?: boolean;
}) {
	return (
		<section
			aria-label={cardTitle}
			className={cn("lh-surface-subtle flex flex-col rounded-xl border border-border p-4 lg:p-5", editing && "pointer-events-none")}
		>
			{preview ? (
				<div className="space-y-1">
					<p className="font-ui text-sm font-semibold text-foreground">{cardTitle}</p>
					<p className="text-xs text-muted-foreground">{card.description ?? "Plugin widget"}</p>
				</div>
			) : (
				<PluginDashboardCardMount card={card} size={size} />
			)}
		</section>
	);
}
