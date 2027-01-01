"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, type ReactNode } from "react";
import {
	ArrowRightIcon,
	ArrowUpRightIcon,
	BookOpenCheckIcon,
	BookOpenIcon,
	CalendarIcon,
	CheckCircle2Icon,
	ClipboardCheckIcon,
	FileTextIcon,
	GraduationCapIcon,
	LayersIcon,
	Maximize2Icon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	SparklesIcon,
	StickyNoteIcon,
	XIcon,
} from "lucide-react";
import type { PluginDashboardCardSize } from "@/src/core";
import { CourseIcon } from "@/components/sidebar/course-icon";
import { usePlugins } from "@/components/plugins";
import { activePluginDashboardCards, PluginDashboardCardMount } from "@/components/plugin-dashboard-card";
import { DashboardCoverBanner } from "@/components/dashboard-cover";
import { CollectionView, type CollectionFieldDef } from "@/components/collection-view";
import {
	EditableCardTitle,
	WidgetBoardGrid,
	WidgetCatalogDrawer,
	useWidgetBoardState,
} from "@/components/widget-board";
import {
	CORE_COURSE_CARDS,
	courseLayoutStorageKey,
	renameDashboardCard,
	setDashboardCardHidden,
	setDashboardCover,
	setDashboardNote,
	setDashboardViewConfig,
	type DashboardCardDescriptor,
} from "@/components/dashboard-layout";
import { SessionStarter } from "@/components/start-session";
import { useReviewQueue } from "@/components/review-today";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CourseDetailData, CourseLessonRow, LessonStatus } from "@/components/course-dashboard-types";

const shortDates = new Intl.DateTimeFormat("en", { month: "short", day: "numeric" });

export function formatShortDate(value: string): string {
	const ts = Date.parse(value);
	return Number.isFinite(ts) ? shortDates.format(ts) : "—";
}

const STATUS_LABEL: Record<LessonStatus, string> = {
	probing: "Probing",
	free_recall: "Explain back",
	ready_to_evaluate: "Ready to evaluate",
	evaluating: "Evaluating",
	review_due: "Review due",
	evaluated: "Explained",
	in_progress: "In progress",
	not_started: "Not started",
};

const STATUS_RANK: Record<LessonStatus, number> = {
	probing: 0,
	free_recall: 1,
	ready_to_evaluate: 2,
	evaluating: 2,
	review_due: 3,
	in_progress: 4,
	evaluated: 5,
	not_started: 6,
};

export function LessonStatusPill({ status, dueCount = 0 }: { status: LessonStatus; dueCount?: number }) {
	const config: Record<LessonStatus, { label: string; dot: string; tone: string }> = {
		probing: {
			label: "Probing",
			dot: "bg-warning",
			tone: "text-warning",
		},
		free_recall: {
			label: "Explain back",
			dot: "bg-warning",
			tone: "text-warning",
		},
		ready_to_evaluate: {
			label: "Ready to evaluate",
			dot: "bg-warning",
			tone: "text-warning",
		},
		evaluating: {
			label: "Evaluating",
			dot: "bg-muted-foreground",
			tone: "text-muted-foreground",
		},
		review_due: {
			label: dueCount > 1 ? `${dueCount} due` : "Review due",
			dot: "bg-warning",
			tone: "text-warning",
		},
		evaluated: {
			label: "Explained",
			dot: "bg-success",
			tone: "text-success",
		},
		in_progress: {
			label: "In progress",
			dot: "bg-foreground/70",
			tone: "text-foreground",
		},
		not_started: {
			label: "Not started",
			dot: "bg-muted-foreground/45",
			tone: "text-muted-foreground",
		},
	};
	const { label, dot, tone } = config[status];
	return (
		<span className={cn("inline-flex items-center gap-2 text-xs font-medium", tone)}>
			<span className={cn("size-1.5 shrink-0 rounded-full", dot)} aria-hidden="true" />
			<span>{label}</span>
		</span>
	);
}

export function CoursePageContent({
	course,
	mode,
	onClose,
	onExpand,
}: {
	course: CourseDetailData;
	mode: "peek" | "full";
	onClose?: () => void;
	onExpand?: () => void;
}) {
	const router = useRouter();
	const { snapshot } = usePlugins();
	const base = `/courses/${encodeURIComponent(course.id)}`;
	const lessonHref = (chatId: string) => `${base}?lesson=${encodeURIComponent(chatId)}`;
	const { queue } = useReviewQueue(course.id, course.reviewQueue);
	const starter = useRef(new SessionStarter());
	const [pending, setPending] = useState<string | null>(null);
	const [error, setError] = useState("");
	const [questionCount, setQuestionCount] = useState(course.assessmentEligibility?.defaultCount ?? 5);
	const [showAllExams, setShowAllExams] = useState(false);
	const [showAllRecalls, setShowAllRecalls] = useState(false);

	const pluginCards = useMemo(() => activePluginDashboardCards(snapshot.plugins), [snapshot.plugins]);
	const pluginCardsById = useMemo(
		() => new Map(pluginCards.map((card) => [`plugin:${card.key}`, card])),
		[pluginCards],
	);

	const availableDescriptors = useMemo<DashboardCardDescriptor[]>(() => [
		...CORE_COURSE_CARDS,
		...pluginCards.map((card) => ({
			id: `plugin:${card.key}`,
			title: card.title,
			description: card.description,
			icon: card.icon,
			category: "plugins" as const,
			isPlugin: true,
			defaultHidden: true,
			defaultSize: card.defaultSize,
			allowedSizes: card.allowedSizes,
		})),
	], [pluginCards]);

	const board = useWidgetBoardState({
		storageKey: courseLayoutStorageKey(course.id),
		availableDescriptors,
	});
	const {
		layout,
		layoutRef,
		editing,
		setEditing,
		widgetCatalogOpen,
		setWidgetCatalogOpen,
		commitLayout,
		resetLayout,
	} = board;

	const startedLessons = course.lessons.filter((entry) => entry.started);
	const nextLesson = [...startedLessons].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? course.lessons[0];
	const openAssessments = course.assessments.filter((item) => item.status !== "graded");
	const gradedAssessments = course.assessments.filter((item) => item.status === "graded");
	const openRecalls = course.recalls.filter((item) => item.status !== "evaluated");
	const evaluatedRecalls = course.recalls.filter((item) => item.status === "evaluated");
	const dueCount = queue?.totalDue ?? course.reviewQueue.totalDue;
	const dueBatch = queue?.batch ?? course.reviewQueue.batch;

	const openItems = useMemo(() => {
		const exams = openAssessments.map((a) => ({
			id: `exam:${a.id}`,
			title: a.title,
			kind: a.status === "grading" ? "Grading exam" : "Exam draft",
			date: a.createdAt,
			href: `${base}?assessment=${encodeURIComponent(a.id)}`,
		}));
		const recalls = openRecalls
			.filter((r) => Boolean(r.chatId))
			.map((r) => ({
				id: `recall:${r.id}`,
				title: r.scopeLabel,
				kind: r.status === "probing" ? "Probing" : "Explain back",
				date: r.createdAt,
				href: `${base}?lesson=${encodeURIComponent(r.chatId!)}&recall=${encodeURIComponent(r.id)}`,
			}));
		return [...exams, ...recalls].sort((a, b) => b.date.localeCompare(a.date));
	}, [openAssessments, openRecalls, base]);

	async function startReview() {
		if (pending || !dueBatch.length) return;
		setPending("review");
		setError("");
		try {
			const target = await starter.current.start({
				title: `Review: ${course.name}`,
				kind: "practice",
				folderId: course.id,
				graphContext: {
					propositions: dueBatch.map((item) => ({
						id: item.id,
						name: item.name,
						statement: item.statement,
						...(item.hypercorrectionRetest ? { retestKind: "hypercorrection" as const } : {}),
					})),
				},
			}, fetch);
			onClose?.();
			router.push(target);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not start review.");
		} finally {
			setPending(null);
		}
	}

	async function startAssessment() {
		if (pending) return;
		setPending("exam");
		setError("");
		try {
			const response = await fetch("/api/assessments", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ courseId: course.id, questionCount }),
			});
			const data: { assessment?: { id: string }; error?: string } = await response.json().catch(() => ({}));
			if (!response.ok || !data.assessment) throw new Error(data.error ?? "Could not start assessment.");
			onClose?.();
			router.push(`${base}?assessment=${encodeURIComponent(data.assessment.id)}`);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not start assessment.");
		} finally {
			setPending(null);
		}
	}

	async function startLessonTeachBack(lesson: CourseLessonRow) {
		if (pending) return;
		setPending(`tb:${lesson.chatId}`);
		setError("");
		try {
			const response = await fetch("/api/teach-back", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ chatId: lesson.chatId }),
			});
			const data: { teachBack?: { id: string }; error?: string } = await response.json().catch(() => ({}));
			if (!response.ok || !data.teachBack) throw new Error(data.error ?? "Could not start explain back.");
			onClose?.();
			router.push(`${lessonHref(lesson.chatId)}&recall=${encodeURIComponent(data.teachBack.id)}`);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : "Could not start explain back.");
		} finally {
			setPending(null);
		}
	}

	const startLessonTeachBackRef = useRef(startLessonTeachBack);
	startLessonTeachBackRef.current = startLessonTeachBack;

	const isPeek = mode === "peek";

	const lessonFields = useMemo<readonly CollectionFieldDef<CourseLessonRow>[]>(() => [
		{
			id: "name",
			label: "Name",
			required: true,
			defaultVisible: true,
			minWidth: 140,
			defaultWidth: 200,
			sortValue: (l) => l.title,
			searchText: (l) => `${l.title} ${l.goal}`,
			renderCell: (l) => (
				<Link
					href={`${base}?lesson=${encodeURIComponent(l.chatId)}`}
					title={l.title}
					onClick={(event) => {
						if (editing) {
							event.preventDefault();
							return;
						}
						onClose?.();
					}}
					className="block truncate font-medium text-foreground hover:underline"
				>
					{l.title}
				</Link>
			),
		},
		{
			id: "status",
			label: "Status",
			defaultVisible: true,
			minWidth: 96,
			defaultWidth: 112,
			sortValue: (l) => STATUS_RANK[l.status],
			facetValue: (l) => ({ value: l.status, label: STATUS_LABEL[l.status] }),
			renderCell: (l) => <LessonStatusPill status={l.status} dueCount={l.dueCount} />,
		},
		{
			id: "goal",
			label: "Goal",
			defaultVisible: false,
			minWidth: 140,
			defaultWidth: 220,
			truncate: true,
			searchText: (l) => l.goal,
			renderCell: (l) => <span className="text-xs text-muted-foreground" title={l.goal}>{l.goal || "—"}</span>,
		},
		{
			id: "nextReview",
			label: "Next review",
			icon: <CalendarIcon className="size-3 shrink-0" aria-hidden="true" />,
			defaultVisible: true,
			minWidth: 96,
			defaultWidth: 108,
			sortValue: (l) => l.nextReviewSortMs ?? Number.POSITIVE_INFINITY,
			renderCell: (l) => (
				<span className="font-mono text-xs tabular-nums text-muted-foreground">{l.nextReviewLabel}</span>
			),
			renderCardMeta: (l) =>
				l.nextReviewLabel !== "—" ? (
					<span className="font-mono text-xs tabular-nums text-muted-foreground">{l.nextReviewLabel}</span>
				) : null,
		},
		{
			id: "explainBack",
			label: "Explain back",
			defaultVisible: true,
			minWidth: 132,
			defaultWidth: 168,
			renderCardMeta: (l) =>
				l.pendingTeachBackId ? (
					<span className="text-xs font-medium text-warning">Resume draft</span>
				) : l.latestEvaluatedTeachBack ? (
					<span className="font-mono text-xs text-muted-foreground">
						{l.latestEvaluatedTeachBack.gapCount} gaps
					</span>
				) : l.teachBackEligible ? (
					<span className="text-xs text-muted-foreground">Explain back ready</span>
				) : null,
			renderCell: (l) =>
				l.pendingTeachBackId ? (
					<Link
						href={`${base}?lesson=${encodeURIComponent(l.chatId)}&recall=${encodeURIComponent(l.pendingTeachBackId)}`}
						onClick={(event) => {
							if (editing) {
								event.preventDefault();
								return;
							}
							onClose?.();
						}}
						className="inline-flex items-center gap-1 text-xs font-medium text-warning hover:underline"
					>
						<span>Resume draft</span>
						<ArrowUpRightIcon className="size-3" aria-hidden="true" />
					</Link>
				) : l.latestEvaluatedTeachBack ? (
					<div className="flex items-center gap-2">
						<Link
							href={`${base}?lesson=${encodeURIComponent(l.chatId)}&recall=${encodeURIComponent(l.latestEvaluatedTeachBack.id)}`}
							onClick={(event) => {
								if (editing) {
									event.preventDefault();
									return;
								}
								onClose?.();
							}}
							className="inline-flex items-center gap-1 font-mono text-xs text-foreground hover:underline"
						>
							<CheckCircle2Icon className="size-3 text-muted-foreground" aria-hidden="true" />
							<span>{l.latestEvaluatedTeachBack.gapCount} gaps</span>
						</Link>
						{l.teachBackEligible && (
							<button
								type="button"
								disabled={pending !== null || editing}
								onClick={() => void startLessonTeachBackRef.current(l)}
								className="cursor-pointer text-xs text-muted-foreground hover:text-foreground hover:underline disabled:opacity-50"
							>
								{pending === `tb:${l.chatId}` ? "Opening…" : "Retake"}
							</button>
						)}
					</div>
				) : l.teachBackEligible ? (
					<button
						type="button"
						disabled={pending !== null || editing}
						onClick={() => void startLessonTeachBackRef.current(l)}
						className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
					>
						<BookOpenCheckIcon className="size-3" aria-hidden="true" />
						<span>{pending === `tb:${l.chatId}` ? "Opening…" : "Explain back"}</span>
					</button>
				) : (
					<span className="text-xs text-muted-foreground">—</span>
				),
		},
		{
			id: "lastStudied",
			label: "Last studied",
			defaultVisible: !isPeek,
			minWidth: 96,
			defaultWidth: 108,
			align: "right",
			sortValue: (l) => (l.started ? Date.parse(l.updatedAt) || 0 : 0),
			renderCell: (l) => (
				<span className="font-mono text-xs tabular-nums text-muted-foreground">
					{l.started ? formatShortDate(l.updatedAt) : "—"}
				</span>
			),
			renderCardMeta: (l) =>
				l.started ? (
					<span className="font-mono text-xs tabular-nums text-muted-foreground">{formatShortDate(l.updatedAt)}</span>
				) : null,
		},
	], [editing, isPeek, pending, base, onClose]);

	function renderCardBody(
		id: string,
		size: PluginDashboardCardSize,
		customTitle: string | undefined,
		defaultTitle: string,
		isPreview = false,
	): ReactNode {
		const cardTitle = customTitle ?? defaultTitle;
		const cardEditing = editing && !isPreview;
		const headingPrefix = isPreview ? "preview-" : "";
		const onRename = (next: string) => commitLayout(renameDashboardCard(layoutRef.current, id, next, defaultTitle));

		if (id === "course:lessons") {
			return (
				<CollectionView
					viewId="course-lessons"
					headingId={`${headingPrefix}course-lessons-${course.id}`}
					icon={<BookOpenIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
					title={
						<EditableCardTitle
							id={id}
							value={cardTitle}
							defaultTitle={defaultTitle}
							editing={cardEditing}
							onRename={onRename}
						/>
					}
					items={course.lessons}
					getId={(l) => l.chatId}
					fields={lessonFields}
					defaultLayout="table"
					cardSize={size}
					config={layout.views?.["course-lessons"]}
					editing={cardEditing}
					onChangeConfig={(next) => commitLayout(setDashboardViewConfig(layoutRef.current, "course-lessons", next))}
					getItemHref={(l) => lessonHref(l.chatId)}
					maxRows={isPreview ? 2 : undefined}
					renderGalleryPreview={(lesson) => (
						<div className="flex h-24 flex-col justify-between border-b border-border bg-muted/25 p-3">
							<LessonStatusPill status={lesson.status} dueCount={lesson.dueCount} />
							<p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
								{lesson.goal || "Open lesson to continue studying."}
							</p>
						</div>
					)}
					renderGalleryTitle={(lesson) => (
						<span className="line-clamp-1 text-sm font-medium text-foreground">{lesson.title}</span>
					)}
					emptyMessage="No lessons in this course yet."
				/>
			);
		}

		if (id === "course:daily-review") {
			return (
				<section aria-labelledby={`${headingPrefix}course-review-${course.id}`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}course-review-${course.id}`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<RotateCcwIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						<span className="font-mono text-xs tabular-nums text-muted-foreground">
							{dueCount} due
						</span>
					</div>

					{dueCount > 0 ? (
						<div className={cn("mt-3 space-y-3", cardEditing && "pointer-events-none")}>
							<ul className={cn(size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1.5 sm:grid-cols-2" : "space-y-1.5")}>
								{dueBatch.slice(0, size === "wide" ? 8 : size === "medium" ? 5 : 3).map((item) => (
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
								disabled={pending !== null}
								onClick={() => void startReview()}
								className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50"
							>
								<span>{pending === "review" ? "Opening review…" : `Start course review (${dueCount})`}</span>
								<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							</button>
						</div>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							All concepts in this course are up to date.
						</p>
					)}
				</section>
			);
		}

		if (id === "course:exams") {
			const examLimit = isPreview ? 3 : showAllExams ? Number.POSITIVE_INFINITY : 6;
			const visibleOpen = openAssessments.slice(0, examLimit);
			const visibleGraded = gradedAssessments.slice(0, examLimit);
			const hasMoreExams = !isPreview && (openAssessments.length > 6 || gradedAssessments.length > 6);
			const showGroupHeaders = visibleOpen.length > 0 && visibleGraded.length > 0;
			return (
				<section aria-labelledby={`${headingPrefix}course-exams-${course.id}`} className="lh-surface-subtle flex flex-col rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2 pb-2.5">
						<div className="flex min-w-0 items-center gap-2">
							<h2 id={`${headingPrefix}course-exams-${course.id}`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
								<GraduationCapIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
								<EditableCardTitle
									id={id}
									value={cardTitle}
									defaultTitle={defaultTitle}
									editing={cardEditing}
									onRename={onRename}
								/>
							</h2>
							{course.assessments.length > 0 && (
								<span className="font-mono text-xs tabular-nums text-muted-foreground">
									{course.assessments.length}
								</span>
							)}
						</div>
						{course.assessmentEligibility?.eligible && !cardEditing && (
							<div className="flex items-center gap-1.5">
								{size !== "compact" && (
									<select
										aria-label="Question count"
										className="lh-field h-7 rounded-md border border-border px-1.5 text-xs text-foreground"
										value={questionCount}
										onChange={(event) => setQuestionCount(Number(event.currentTarget.value))}
									>
										{course.assessmentEligibility.suggestedCounts.map((count) => (
											<option key={count} value={count}>{count}q</option>
										))}
									</select>
								)}
								<button
									type="button"
									disabled={pending !== null}
									onClick={() => void startAssessment()}
									className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
								>
									<PlusIcon className="size-3" aria-hidden="true" />
									<span>{pending === "exam" ? "Preparing…" : "New"}</span>
								</button>
							</div>
						)}
					</div>

					{course.assessments.length > 0 ? (
						<div className={cn((size === "wide" || size === "full") && showGroupHeaders ? "grid grid-cols-1 gap-5 md:grid-cols-2" : "flex flex-col", cardEditing && "pointer-events-none")}>
							{visibleOpen.length > 0 && (
								<div>
									{showGroupHeaders && (
										<div className="flex items-center justify-between border-t border-border/70 py-1.5 text-[11px] font-medium text-muted-foreground">
											<span>In progress</span>
											<span className="font-mono tabular-nums">{openAssessments.length}</span>
										</div>
									)}
									<ul className="divide-y divide-border/70">
										{visibleOpen.map((item) => (
											<li key={item.id}>
												<Link
													href={`${base}?assessment=${encodeURIComponent(item.id)}`}
													onClick={() => onClose?.()}
													className="group flex items-center gap-3 rounded-md px-1.5 py-2.5 transition-colors hover:bg-accent/70"
												>
													<span className="h-7 w-[3px] shrink-0 rounded-full bg-warning" aria-hidden="true" />
													<span className="min-w-0 flex-1">
														<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
														<span className="mt-0.5 block font-mono text-[11px] tabular-nums text-muted-foreground">
															{item.status === "grading" ? "Grading…" : "Draft"} · {formatShortDate(item.createdAt)}
														</span>
													</span>
													<span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-warning">
														<span>{item.status === "grading" ? "View" : "Resume"}</span>
														<ArrowUpRightIcon className="size-3.5 opacity-70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
													</span>
												</Link>
											</li>
										))}
									</ul>
								</div>
							)}

							{visibleGraded.length > 0 && (
								<div className={cn(visibleOpen.length > 0 && "mt-1")}>
									{showGroupHeaders && (
										<div className="flex items-center justify-between border-t border-border/70 py-1.5 text-[11px] font-medium text-muted-foreground">
											<span>Completed</span>
											<span className="font-mono tabular-nums">{gradedAssessments.length}</span>
										</div>
									)}
									<ul className="divide-y divide-border/70">
										{visibleGraded.map((item) => {
											const score = item.accuracyPct ?? 0;
											return (
												<li key={item.id}>
													<Link
														href={`${base}?assessment=${encodeURIComponent(item.id)}`}
														onClick={() => onClose?.()}
														className="group flex items-center gap-3 rounded-md px-1.5 py-2.5 transition-colors hover:bg-accent/70"
													>
														<span className="h-7 w-[3px] shrink-0 rounded-full bg-success" aria-hidden="true" />
														<span className="min-w-0 flex-1">
															<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
															<span className="mt-0.5 block font-mono text-[11px] tabular-nums text-muted-foreground">
																Graded · {formatShortDate(item.submittedAt ?? item.createdAt)}
															</span>
														</span>
														<span className="flex shrink-0 items-center gap-2.5">
															{size !== "compact" && (
																<span className="h-1.5 w-12 overflow-hidden rounded-full bg-muted" aria-hidden="true">
																	<span
																		className="block h-full rounded-full bg-primary"
																		style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
																	/>
																</span>
															)}
															<span className="w-9 text-right font-mono text-xs font-medium tabular-nums text-foreground">
																{score}%
															</span>
															<ArrowUpRightIcon className="size-3.5 text-muted-foreground opacity-70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
														</span>
													</Link>
												</li>
											);
										})}
									</ul>
								</div>
							)}
							{hasMoreExams && (
								<button
									type="button"
									onClick={() => setShowAllExams((v) => !v)}
									className="mt-2 self-start cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
								>
									{showAllExams ? "Show fewer" : `Show all (${course.assessments.length})`}
								</button>
							)}
						</div>
					) : (
						<p className="text-xs text-muted-foreground">
							{course.assessmentEligibility?.eligible
								? "Start a closed-book cold assessment across your lessons."
								: "Available once the course has enough studied material."}
						</p>
					)}
				</section>
			);
		}

		if (id === "course:recalls") {
			return (
				<section aria-labelledby={`${headingPrefix}course-recalls-${course.id}`} className="lh-surface-subtle flex flex-col rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2 pb-3">
						<h2 id={`${headingPrefix}course-recalls-${course.id}`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<BookOpenCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						<span className="font-mono text-xs tabular-nums text-muted-foreground">
							{openRecalls.length + evaluatedRecalls.length + course.practices.length}
						</span>
					</div>

					{openRecalls.length > 0 || evaluatedRecalls.length > 0 || course.practices.length > 0 ? (
						<div className={cn(cardEditing && "pointer-events-none")}>
						<ul className="divide-y divide-border">
							{openRecalls.slice(0, isPreview ? 2 : showAllRecalls ? openRecalls.length : 5).map((item) => (
								<li key={item.id} className="py-2 first:pt-0">
									<Link
										href={`${lessonHref(item.chatId ?? "")}&recall=${encodeURIComponent(item.id)}`}
										onClick={() => onClose?.()}
										className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{item.scopeLabel}</span>
											<span className="block text-xs text-warning">
												{item.status === "evaluating" ? "Explain back · Evaluating…" : "Explain back · Resume draft"}
											</span>
										</span>
										<ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									</Link>
								</li>
							))}
							{evaluatedRecalls.slice(0, isPreview ? 2 : showAllRecalls ? evaluatedRecalls.length : 5).map((item) => (
								<li key={item.id} className="py-2 first:pt-0">
									<Link
										href={`${lessonHref(item.chatId ?? "")}&recall=${encodeURIComponent(item.id)}`}
										onClick={() => onClose?.()}
										className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{item.scopeLabel}</span>
											<span className="block font-mono text-xs tabular-nums text-muted-foreground">
												Explain back · {item.gapCount ?? 0} gaps · {formatShortDate(item.completedAt ?? item.createdAt)}
											</span>
										</span>
										<ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									</Link>
								</li>
							))}
							{course.practices.slice(0, isPreview ? 1 : showAllRecalls ? course.practices.length : 3).map((item) => (
								<li key={item.id} className="py-2 first:pt-0">
									<Link
										href={`/chat/${encodeURIComponent(item.id)}`}
										onClick={() => onClose?.()}
										className="flex items-center justify-between gap-3 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
											<span className="block font-mono text-xs text-muted-foreground">
												Review session · {formatShortDate(item.updatedAt)}
											</span>
										</span>
										<ArrowUpRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									</Link>
								</li>
							))}
						</ul>
						{!isPreview && (openRecalls.length > 5 || evaluatedRecalls.length > 5 || course.practices.length > 3) && (
							<button
								type="button"
								onClick={() => setShowAllRecalls((v) => !v)}
								className="mt-2 cursor-pointer text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
							>
								{showAllRecalls
									? "Show fewer"
									: `Show all (${openRecalls.length + evaluatedRecalls.length + course.practices.length})`}
							</button>
						)}
						</div>
					) : (
						<p className="text-xs text-muted-foreground">
							Explain-back sessions and review practices appear here.
						</p>
					)}
				</section>
			);
		}

		if (id === "course:in-progress") {
			return (
				<section aria-labelledby={`${headingPrefix}course-open-${course.id}`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}course-open-${course.id}`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<ClipboardCheckIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						<span className="font-mono text-xs tabular-nums text-muted-foreground">{openItems.length}</span>
					</div>

					{openItems.length > 0 ? (
						<ul className={cn("mt-3", size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2" : "divide-y divide-border", cardEditing && "pointer-events-none")}>
							{openItems.slice(0, isPreview ? 3 : size === "wide" ? 8 : size === "medium" ? 5 : 3).map((item) => (
								<li key={item.id} className={cn(size === "wide" ? "py-1" : "py-2 first:pt-0")}>
									<Link
										href={item.href}
										onClick={() => onClose?.()}
										className="flex items-start justify-between gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
											<span className="block text-xs text-muted-foreground">{item.kind}</span>
										</span>
										<ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									</Link>
								</li>
							))}
						</ul>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							No open drafts in this course.
						</p>
					)}
				</section>
			);
		}

		if (id === "course:quick-actions") {
			return (
				<section aria-labelledby={`${headingPrefix}course-actions-${course.id}`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<h2 id={`${headingPrefix}course-actions-${course.id}`} className="mb-3 flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
						<SparklesIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<EditableCardTitle
							id={id}
							value={cardTitle}
							defaultTitle={defaultTitle}
							editing={cardEditing}
							onRename={onRename}
						/>
					</h2>
					<div className={cn("flex flex-wrap items-center gap-2", cardEditing && "pointer-events-none")}>
						{nextLesson && (
							<Link
								href={lessonHref(nextLesson.chatId)}
								title={nextLesson.title}
								onClick={() => onClose?.()}
								className={cn(buttonVariants({ variant: "default", size: "sm" }), "max-w-full min-w-0 gap-1.5")}
							>
								<span className="truncate">{nextLesson.started ? `Continue: ${nextLesson.title}` : `Start: ${nextLesson.title}`}</span>
								<ArrowUpRightIcon className="size-3.5 shrink-0" aria-hidden="true" />
							</Link>
						)}

						{dueCount > 0 && (
							<Button
								type="button"
								size="sm"
								variant="outline"
								className="gap-1.5"
								disabled={pending !== null}
								onClick={() => void startReview()}
							>
								<RotateCcwIcon className="size-3.5" aria-hidden="true" />
								<span>{pending === "review" ? "Opening…" : `Review ${dueCount} due`}</span>
							</Button>
						)}

						{course.assessmentEligibility?.eligible && (
							<Button
								type="button"
								size="sm"
								variant="outline"
								className="gap-1.5"
								disabled={pending !== null}
								onClick={() => void startAssessment()}
							>
								<PlusIcon className="size-3.5" aria-hidden="true" />
								<span>{pending === "exam" ? "Preparing…" : "New exam"}</span>
							</Button>
						)}
					</div>
				</section>
			);
		}

		if (id === "course:scratchpad") {
			const noteText = layout.notes?.[id] ?? "";
			return (
				<section aria-labelledby={`${headingPrefix}course-scratchpad-${course.id}`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}course-scratchpad-${course.id}`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<StickyNoteIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						{noteText.length >= 3600 && (
							<span className="font-mono text-[11px] tabular-nums text-muted-foreground">
								{noteText.length} / 4000
							</span>
						)}
					</div>
					<textarea
						data-no-card-drag="true"
						aria-label={cardTitle}
						rows={size === "wide" ? 8 : size === "medium" ? 6 : 4}
						maxLength={4000}
						value={noteText}
						placeholder={`Notes, formulas, or exam dates for ${course.name}…`}
						onPointerDown={(event) => event.stopPropagation()}
						onChange={(event) => commitLayout(setDashboardNote(layoutRef.current, id, event.target.value))}
						className="mt-2.5 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
					/>
				</section>
			);
		}

		const pluginCard = pluginCardsById.get(id);
		if (pluginCard) {
			return (
				<section
					aria-label={cardTitle}
					className={cn("lh-surface-subtle flex flex-col rounded-xl border border-border p-4 lg:p-5", cardEditing && "pointer-events-none")}
				>
					<PluginDashboardCardMount card={pluginCard} size={size} />
				</section>
			);
		}

		return null;
	}

	return (
		<div data-testid={isPeek ? "course-peek-content" : "course-workspace"} className="flex min-h-0 min-w-0 flex-1 flex-col bg-background font-prose">
			{isPeek && (
				<div className="flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
					<div className="flex items-center gap-1">
						<button
							type="button"
							data-testid="course-peek-expand"
							title="Open as full page"
							aria-label="Open as full page"
							onClick={() => {
								onExpand?.();
								router.push(base);
							}}
							className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<Maximize2Icon className="size-3.5" aria-hidden="true" />
						</button>
						<span className="px-1.5 text-xs text-muted-foreground">Courses / {course.name}</span>
					</div>
					<button
						type="button"
						data-testid="course-peek-close"
						aria-label="Close course preview"
						onClick={onClose}
						className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					>
						<XIcon className="size-4" aria-hidden="true" />
					</button>
				</div>
			)}

			<div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
				<div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
				<DashboardCoverBanner
					cover={layout.cover}
					compact={isPeek}
					icon={<CourseIcon icon={course.icon} className="size-7 text-foreground" />}
					onChange={(next) => commitLayout(setDashboardCover(layoutRef.current, next))}
				/>

				<div className={cn(
					"mx-auto pb-12 pt-9",
					isPeek ? "max-w-none px-6" : "max-w-7xl px-6 lg:px-10",
				)}>
					<header className="flex flex-wrap items-end justify-between gap-4">
						<div className="min-w-0">
							<h1 className={cn(
								"break-words font-title leading-tight text-foreground",
								isPeek ? "text-3xl" : "text-4xl xl:text-5xl",
							)}>
								{course.name}
							</h1>
							{editing && (
								<p className="mt-1 text-sm text-muted-foreground">
									Drag cards or edges to arrange · Click titles to rename · Change cover above
								</p>
							)}
						</div>

						<div className="flex items-center gap-2">
							{editing ? (
								<>
									<Button
										type="button"
										size="sm"
										variant="outline"
										data-testid="course-add-widget-btn"
										onClick={() => setWidgetCatalogOpen(true)}
									>
										<PlusIcon className="size-3.5" aria-hidden="true" />
										<span>Add widget</span>
									</Button>
									<Button type="button" size="sm" variant="ghost" onClick={resetLayout}>
										Reset
									</Button>
									<Button
										type="button"
										size="sm"
										variant="default"
										data-testid="course-edit-toggle"
										onClick={() => {
											setEditing(false);
											setWidgetCatalogOpen(false);
										}}
									>
										Done
									</Button>
								</>
							) : (
								<button
									type="button"
									data-testid="course-edit-toggle"
									aria-label="Edit course layout"
									title="Edit layout"
									onClick={() => setEditing(true)}
									className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:text-foreground"
								>
									<PencilIcon className="size-3.5" aria-hidden="true" />
								</button>
							)}
						</div>
					</header>

					{/* Notion-style properties block */}
					<div className="mt-5 border-b border-border pb-5">
						<dl className="grid max-w-xl grid-cols-[136px_minmax(0,1fr)] gap-y-2 text-sm">
						<dt className="flex items-center gap-2 text-muted-foreground">
							<LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>Lessons</span>
						</dt>
						<dd className="font-mono text-xs tabular-nums text-foreground">
							{startedLessons.length} of {course.lessons.length} started
						</dd>

						<dt className="flex items-center gap-2 text-muted-foreground">
							<RotateCcwIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>Review due</span>
						</dt>
						<dd className="text-foreground">
							{dueCount > 0 ? (
								<span className="font-mono text-xs tabular-nums text-warning">{dueCount} concepts due</span>
							) : (
								<span className="text-xs text-muted-foreground">All caught up</span>
							)}
						</dd>

						<dt className="flex items-center gap-2 text-muted-foreground">
							<ClipboardCheckIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>Assessments</span>
						</dt>
						<dd className="font-mono text-xs tabular-nums text-foreground">
							{openAssessments.length} in progress · {gradedAssessments.length} completed
						</dd>

						<dt className="flex items-center gap-2 text-muted-foreground">
							<FileTextIcon className="size-3.5 shrink-0" aria-hidden="true" />
							<span>Sources</span>
						</dt>
						<dd className="text-xs text-muted-foreground">
							{course.sourcesCount > 0 ? `${course.sourcesCount} attached` : "None"}
						</dd>
						</dl>
					</div>

					{error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
					{board.saveError && <p role="alert" className="mt-4 text-sm text-destructive">{board.saveError}</p>}

					<div className="mt-6">
						<WidgetBoardGrid
							board={board}
							gapClassName="gap-3.5"
							renderCard={(id, size, customTitle, defaultTitle) =>
								renderCardBody(id, size, customTitle, defaultTitle, false)
							}
						/>
					</div>
				</div>
				</div>

				<WidgetCatalogDrawer
					open={widgetCatalogOpen}
					onClose={() => setWidgetCatalogOpen(false)}
					board={board}
					availableDescriptors={availableDescriptors}
					renderPreview={(desc, previewSize) => renderCardBody(desc.id, previewSize, undefined, desc.title, true)}
				/>
			</div>
		</div>
	);
}
