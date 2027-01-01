"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
	useEffect,
	useMemo,
	useRef,
	useState,
	type ReactNode,
} from "react";
import {
	ArrowRightIcon,
	ArrowUpRightIcon,
	BookOpenIcon,
	CalendarIcon,
	ClipboardCheckIcon,
	ClockIcon,
	FileTextIcon,
	GraduationCapIcon,
	LayoutGridIcon,
	MessageSquarePlusIcon,
	PencilIcon,
	PlusIcon,
	RotateCcwIcon,
	SparklesIcon,
	StickyNoteIcon,
} from "lucide-react";
import {
	DEFAULT_REVIEW_BATCH_SIZE,
	type CalibrationSummary,
	type PluginDashboardCardSize,
} from "@/src/core";
import { SidebarToggle } from "@/components/sidebar";
import { HostDialog } from "@/components/host-dialog";
import { StudyTimeOverlay } from "@/components/study-time-overlay";
import type { ReviewTarget } from "@/components/review-today";
import { CourseIcon } from "@/components/sidebar/course-icon";
import { CourseCreateWizard } from "@/components/sidebar/course-create-wizard";
import { usePlugins } from "@/components/plugins";
import { CoursePageContent, LessonStatusPill, formatShortDate } from "@/components/course-page-content";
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
	CORE_DASHBOARD_CARDS,
	renameDashboardCard,
	setDashboardCardHidden,
	setDashboardCover,
	setDashboardNote,
	setDashboardTitle,
	setDashboardViewConfig,
	type DashboardCardDescriptor,
} from "@/components/dashboard-layout";
import { SessionStarter } from "@/components/start-session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { CourseDetailData, CourseLessonRow, CoursesDashboardData, LessonStatus } from "@/components/course-dashboard-types";

function formatDurationShort(seconds: number): string {
	const mins = Math.round(seconds / 60);
	if (mins < 60) return `${mins}m`;
	const h = Math.floor(mins / 60);
	const m = mins % 60;
	return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function calibrationVerdictMeta(verdict: CalibrationSummary["verdict"]): { label: string; color: string } {
	switch (verdict) {
		case "well_calibrated":
			return { label: "Well calibrated", color: "var(--primary)" };
		case "overconfident":
			return { label: "Overconfident", color: "color-mix(in oklab, var(--primary) 55%, var(--muted))" };
		case "underconfident":
			return { label: "Underconfident", color: "color-mix(in oklab, var(--primary) 72%, var(--muted))" };
		case "insufficient_data":
			return { label: "Needs more data", color: "var(--muted-foreground)" };
	}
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

export function CoursesDashboard({ data }: { data: CoursesDashboardData }) {
	const router = useRouter();
	const { snapshot } = usePlugins();

	useEffect(() => {
		router.refresh();
	}, [router]);

	const pluginCards = useMemo(() => activePluginDashboardCards(snapshot.plugins), [snapshot.plugins]);
	const pluginCardsById = useMemo(
		() => new Map(pluginCards.map((card) => [`plugin:${card.key}`, card])),
		[pluginCards],
	);

	const availableDescriptors = useMemo<DashboardCardDescriptor[]>(() => [
		...CORE_DASHBOARD_CARDS,
		...pluginCards.map((card) => ({
			id: `plugin:${card.key}`,
			title: card.title,
			description: card.description,
			icon: card.icon,
			category: "plugins" as const,
			isPlugin: true,
			defaultSize: card.defaultSize,
			allowedSizes: card.allowedSizes,
		})),
	], [pluginCards]);

	const board = useWidgetBoardState({ availableDescriptors });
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

	const [peekCourseId, setPeekCourseId] = useState<string | null>(null);
	const [studyTimeOpen, setStudyTimeOpen] = useState(false);
	const [createCourseRequestId, setCreateCourseRequestId] = useState<string | null>(null);
	const [startingReview, setStartingReview] = useState(false);
	const [reviewError, setReviewError] = useState("");
	const starter = useRef(new SessionStarter());
	const [titleDraft, setTitleDraft] = useState(layout.title ?? "Dashboard");
	const [titleFocused, setTitleFocused] = useState(false);

	useEffect(() => {
		if (!titleFocused) setTitleDraft(layout.title ?? "Dashboard");
	}, [layout.title, editing, titleFocused]);

	const peekCourse: CourseDetailData | null = peekCourseId
		? data.courses.find((course) => course.id === peekCourseId) ?? null
		: null;

	const allExams = useMemo(() => {
		return data.courses
			.flatMap((course) =>
				course.assessments.map((a) => ({
					id: a.id,
					title: a.title,
					courseName: course.name,
					status: a.status,
					accuracyPct: a.accuracyPct,
					questionCount: a.questionCount,
					date: a.submittedAt ?? a.createdAt,
					href: `/courses/${encodeURIComponent(course.id)}?assessment=${encodeURIComponent(a.id)}`,
				})),
			)
			.sort((a, b) => b.date.localeCompare(a.date));
	}, [data.courses]);

	const allRecalls = useMemo(() => {
		return data.courses
			.flatMap((course) =>
				course.recalls
					.filter((r) => Boolean(r.chatId))
					.map((r) => ({
						id: r.id,
						title: r.scopeLabel,
						courseName: course.name,
						status: r.status,
						gapCount: r.gapCount,
						date: r.completedAt ?? r.createdAt,
						href: `/courses/${encodeURIComponent(course.id)}?lesson=${encodeURIComponent(r.chatId!)}&recall=${encodeURIComponent(r.id)}`,
					})),
			)
			.sort((a, b) => b.date.localeCompare(a.date));
	}, [data.courses]);

	const openItems = useMemo(() => {
		return data.courses.flatMap((course) => {
			const base = `/courses/${encodeURIComponent(course.id)}`;
			const exams = course.assessments
				.filter((a) => a.status !== "graded")
				.map((a) => ({
					id: `exam:${a.id}`,
					title: a.title,
					courseName: course.name,
					kind: a.status === "grading" ? "Grading exam" : "Exam draft",
					date: a.createdAt,
					href: `${base}?assessment=${encodeURIComponent(a.id)}`,
				}));
			const recalls = course.recalls
				.filter((r) => r.status !== "evaluated" && r.chatId)
				.map((r) => ({
					id: `recall:${r.id}`,
					title: r.scopeLabel,
					courseName: course.name,
					kind: r.status === "probing" ? "Probing" : "Explain back",
					date: r.createdAt,
					href: `${base}?lesson=${encodeURIComponent(r.chatId!)}&recall=${encodeURIComponent(r.id)}`,
				}));
			return [...exams, ...recalls];
		}).sort((a, b) => b.date.localeCompare(a.date));
	}, [data.courses]);

	// Reusable CollectionView field definitions for Courses
	const courseFields = useMemo<readonly CollectionFieldDef<CourseDetailData>[]>(() => [
		{
			id: "name",
			label: "Course",
			required: true,
			defaultVisible: true,
			minWidth: 160,
			defaultWidth: 240,
			sortValue: (c) => c.name,
			searchText: (c) => `${c.name} ${c.instructions}`,
			renderCell: (c) => (
				<button
					type="button"
					onClick={() => {
						if (!editing) setPeekCourseId(c.id);
					}}
					className="inline-flex cursor-pointer items-center gap-2 font-medium text-foreground hover:underline"
				>
					<CourseIcon icon={c.icon} className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate">{c.name}</span>
				</button>
			),
		},
		{
			id: "lessons",
			label: "Lessons",
			defaultVisible: true,
			minWidth: 100,
			defaultWidth: 120,
			sortValue: (c) => c.lessons.length,
			renderCell: (c) => {
				const started = c.lessons.filter((l) => l.started).length;
				return (
					<span className="font-mono text-xs tabular-nums text-muted-foreground">
						{started}/{c.lessons.length} lessons
					</span>
				);
			},
		},
		{
			id: "due",
			label: "Due",
			defaultVisible: true,
			minWidth: 80,
			defaultWidth: 96,
			align: "right",
			sortValue: (c) => c.reviewQueue.totalDue,
			facetValue: (c) => (c.reviewQueue.totalDue > 0 ? { value: "due", label: "Has due reviews" } : { value: "clear", label: "Up to date" }),
			renderCell: (c) =>
				c.reviewQueue.totalDue > 0 ? (
					<span className="font-mono text-xs tabular-nums text-warning">{c.reviewQueue.totalDue} due</span>
				) : (
					<span className="font-mono text-xs text-muted-foreground">—</span>
				),
			renderCardMeta: (c) =>
				c.reviewQueue.totalDue > 0 ? (
					<span className="font-mono text-xs tabular-nums text-warning">{c.reviewQueue.totalDue} due</span>
				) : null,
		},
		{
			id: "sources",
			label: "Sources",
			defaultVisible: false,
			minWidth: 85,
			defaultWidth: 100,
			align: "right",
			sortValue: (c) => c.sourcesCount,
			renderCell: (c) => (
				<span className="font-mono text-xs tabular-nums text-muted-foreground">
					{c.sourcesCount} {c.sourcesCount === 1 ? "source" : "sources"}
				</span>
			),
		},
	], [editing]);

	// Reusable CollectionView field definitions for Lessons
	const lessonFields = useMemo<readonly CollectionFieldDef<CourseLessonRow>[]>(() => [
		{
			id: "name",
			label: "Name",
			required: true,
			defaultVisible: true,
			minWidth: 160,
			defaultWidth: 240,
			sortValue: (l) => l.title,
			searchText: (l) => `${l.title} ${l.goal} ${l.courseName}`,
			renderCell: (l) => (
				<Link
					href={`/courses/${encodeURIComponent(l.courseId)}?lesson=${encodeURIComponent(l.chatId)}`}
					title={l.title}
					onClick={(event) => {
						if (editing) event.preventDefault();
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
			minWidth: 105,
			defaultWidth: 130,
			sortValue: (l) => STATUS_RANK[l.status],
			facetValue: (l) => ({ value: l.status, label: STATUS_LABEL[l.status] }),
			renderCell: (l) => <LessonStatusPill status={l.status} dueCount={l.dueCount} />,
		},
		{
			id: "course",
			label: "Course",
			defaultVisible: true,
			minWidth: 110,
			defaultWidth: 160,
			truncate: true,
			sortValue: (l) => l.courseName,
			facetValue: (l) => ({ value: l.courseId, label: l.courseName }),
			renderCell: (l) => (
				<button
					type="button"
					disabled={editing}
					title={l.courseName}
					onClick={() => setPeekCourseId(l.courseId)}
					className="block max-w-full cursor-pointer truncate text-left text-xs text-muted-foreground hover:text-foreground hover:underline disabled:cursor-grab"
				>
					{l.courseName}
				</button>
			),
			renderCardMeta: (l) => <span className="text-xs text-muted-foreground">{l.courseName}</span>,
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
			id: "due",
			label: "Due",
			defaultVisible: false,
			minWidth: 72,
			defaultWidth: 84,
			align: "right",
			sortValue: (l) => l.dueCount,
			renderCell: (l) =>
				l.dueCount > 0 ? (
					<span className="font-mono text-xs tabular-nums text-warning">{l.dueCount}</span>
				) : (
					<span className="font-mono text-xs text-muted-foreground">—</span>
				),
		},
		{
			id: "nextReview",
			label: "Next review",
			icon: <CalendarIcon className="size-3 shrink-0" aria-hidden="true" />,
			defaultVisible: true,
			minWidth: 105,
			defaultWidth: 120,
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
			id: "lastStudied",
			label: "Last studied",
			defaultVisible: true,
			minWidth: 105,
			defaultWidth: 120,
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
	], [editing]);

	async function startTargetedPractice(targets: ReviewTarget[], title: string) {
		if (startingReview || targets.length === 0) return;
		setStartingReview(true);
		setReviewError("");
		try {
			const target = await starter.current.start({
				title,
				kind: "practice",
				graphContext: {
					propositions: targets.map((item) => ({
						id: item.id,
						name: item.name,
						statement: item.statement,
						...(item.retestKind ? { retestKind: item.retestKind } : {}),
					})),
				},
			}, fetch);
			router.push(target);
		} catch (cause) {
			setReviewError(cause instanceof Error ? cause.message : "Could not start review.");
		} finally {
			setStartingReview(false);
		}
	}

	async function startGlobalReview() {
		if (startingReview || !data.globalReviewQueue.batch.length) return;
		await startTargetedPractice(
			data.globalReviewQueue.batch.map((item) => ({
				id: item.id,
				name: item.name,
				statement: item.statement,
				...(item.hypercorrectionRetest ? { retestKind: "hypercorrection" as const } : {}),
			})),
			"Daily review",
		);
	}

	const dashboardTitle = layout.title ?? "Dashboard";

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

		if (id === "core:courses") {
			return (
				<CollectionView
					viewId="courses"
					headingId={`${headingPrefix}dashboard-courses-heading`}
					icon={<LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
					title={
						<EditableCardTitle
							id={id}
							value={cardTitle}
							defaultTitle={defaultTitle}
							editing={cardEditing}
							onRename={onRename}
						/>
					}
					items={data.courses}
					getId={(c) => c.id}
					fields={courseFields}
					defaultLayout="gallery"
					cardSize={size}
					config={layout.views?.courses}
					editing={cardEditing}
					onChangeConfig={(next) => commitLayout(setDashboardViewConfig(layoutRef.current, "courses", next))}
					onItemClick={(c) => setPeekCourseId(c.id)}
					maxRows={isPreview ? 1 : undefined}
					renderGalleryPreview={(course) => (
						<div className="flex h-20 items-center justify-center border-b border-border bg-muted/35 transition-colors group-hover:bg-muted/50">
							<CourseIcon icon={course.icon} className="size-7 text-foreground/80" />
						</div>
					)}
					renderGalleryTitle={(course) => (
						<div className="flex min-w-0 items-start gap-2">
							<CourseIcon icon={course.icon} className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
							<span title={course.name} className="min-w-0 flex-1 break-words line-clamp-2 text-sm font-medium leading-snug text-foreground">
								{course.name}
							</span>
						</div>
					)}
					emptyMessage="No courses yet. Create a course to organize lessons, reviews, and exams here."
					emptyAction={!isPreview && !cardEditing ? (
						<Button
							type="button"
							size="sm"
							variant="default"
							data-testid="dashboard-create-course-btn"
							onClick={() => setCreateCourseRequestId(crypto.randomUUID())}
						>
							<PlusIcon className="size-3.5" aria-hidden="true" />
							<span>Create course</span>
						</Button>
					) : undefined}
				/>
			);
		}

		if (id === "core:lessons") {
			return (
				<CollectionView
					viewId="lessons"
					headingId={`${headingPrefix}dashboard-lessons-heading`}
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
					items={data.allLessons}
					getId={(l) => l.chatId}
					fields={lessonFields}
					defaultLayout="table"
					cardSize={size}
					config={layout.views?.lessons}
					editing={cardEditing}
					onChangeConfig={(next) => commitLayout(setDashboardViewConfig(layoutRef.current, "lessons", next))}
					getItemHref={(l) => `/courses/${encodeURIComponent(l.courseId)}?lesson=${encodeURIComponent(l.chatId)}`}
					maxRows={isPreview ? 2 : 12}
					renderGalleryPreview={(lesson) => (
						<div className="flex h-24 flex-col justify-between border-b border-border bg-muted/25 p-3">
							<span className="font-mono text-[11px] text-muted-foreground">{lesson.courseName}</span>
							<p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
								{lesson.goal || "Open lesson to continue studying."}
							</p>
						</div>
					)}
					renderGalleryTitle={(lesson) => (
						<span className="line-clamp-1 text-sm font-medium text-foreground">{lesson.title}</span>
					)}
					emptyMessage="Lessons from your courses appear here with their live status and review schedules."
				/>
			);
		}

		if (id === "core:daily-review") {
			const due = data.globalReviewQueue.totalDue;
			const batch = data.globalReviewQueue.batch;
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-daily-review-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-daily-review-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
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
							{due} due
						</span>
					</div>

					{due > 0 ? (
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
								disabled={startingReview}
								onClick={() => void startGlobalReview()}
								className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50"
							>
								<span>{startingReview ? "Opening review…" : `Start daily review (${due})`}</span>
								<ArrowRightIcon className="size-3.5" aria-hidden="true" />
							</button>
						</div>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							All spaced-repetition concepts are up to date.
						</p>
					)}
				</section>
			);
		}

		if (id === "core:in-progress") {
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-open-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-open-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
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
						<ul className={cn("mt-3", size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2" : "divide-y divide-border", editing && "pointer-events-none")}>
							{openItems.slice(0, size === "wide" ? 8 : size === "medium" ? 5 : 3).map((item) => (
								<li key={item.id} className={cn(size === "wide" ? "py-1" : "py-2 first:pt-0")}>
									<Link
										href={item.href}
										className="flex items-start justify-between gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{item.title}</span>
											<span className="block text-xs text-muted-foreground">
												{size === "compact" ? item.kind : `${item.kind} · ${item.courseName}`}
											</span>
										</span>
										<ArrowUpRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
									</Link>
								</li>
							))}
						</ul>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							Open exams and explain-back drafts appear here.
						</p>
					)}
				</section>
			);
		}

		if (id === "core:study-time") {
			const meta = data.studyMetacognition;
			const autonomy = meta?.autonomy ?? null;
			const calibration = meta?.calibration ?? null;
			const blindSpots = meta?.blindSpots ?? null;
			const openBlindSpots = blindSpots ? blindSpots.items.filter((item) => item.status === "open") : [];
			const calMeta = calibration ? calibrationVerdictMeta(calibration.verdict) : null;
			const bias = calibration?.calibrationBias ?? null;
			const hasAutonomy = Boolean(autonomy && autonomy.totalChecks > 0);
			const totalChecks = autonomy?.totalChecks ?? 0;
			const soloPct = totalChecks > 0 ? Math.round(((autonomy?.autonomousCount ?? 0) / totalChecks) * 100) : 0;
			const guidedPct = totalChecks > 0 ? Math.round(((autonomy?.guidedCount ?? 0) / totalChecks) * 100) : 0;
			const hintsPct = totalChecks > 0 ? Math.max(0, 100 - soloPct - guidedPct) : 0;
			const isWide = size === "wide";

			const launchBlindSpotRetest = () => {
				if (openBlindSpots.length === 0) return;
				const targets: ReviewTarget[] = openBlindSpots.slice(0, DEFAULT_REVIEW_BATCH_SIZE).map((item) => ({
					id: item.nodeId,
					name: item.name,
					statement: item.statement,
					retestKind: "hypercorrection",
				}));
				void startTargetedPractice(targets, "Hypercorrection retest: open high-confidence misses");
			};

			return (
				<section
					aria-labelledby={`${headingPrefix}dashboard-study-time-heading`}
					data-testid={isPreview ? undefined : "dashboard-study-time-card"}
					className="lh-surface-subtle rounded-xl border border-border p-4"
				>
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-study-time-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<ClockIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						{!cardEditing && !isPreview && (
							<button
								type="button"
								data-testid="dashboard-study-time-details"
								onClick={() => setStudyTimeOpen(true)}
								className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<span>Details</span>
								<ArrowUpRightIcon className="size-3.5" aria-hidden="true" />
							</button>
						)}
					</div>

					<div className={cn("mt-3", isWide ? "grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:gap-0" : "flex flex-col gap-3", editing && "pointer-events-none")}>
						{/* Left / Primary column: Focus time + Autonomy pie + Calibration */}
						<div className={cn("flex min-w-0 flex-col gap-3", isWide && "md:pr-5")}>
							<div className="grid grid-cols-2 gap-3">
								<div>
									<p className="text-[11px] text-muted-foreground">Today</p>
									<p className="mt-0.5 font-mono text-2xl font-medium tabular-nums text-foreground">
										{formatDurationShort(data.studyTodaySeconds)}
									</p>
								</div>
								<div>
									<p className="text-[11px] text-muted-foreground">This week</p>
									<p className="mt-0.5 font-mono text-2xl font-medium tabular-nums text-foreground">
										{formatDurationShort(data.studyWeekSeconds)}
									</p>
								</div>
							</div>

							<div className="flex flex-col gap-3 border-t border-border/70 pt-3">
								<div>
									<div className="flex items-baseline justify-between gap-2 text-xs">
										<span className="text-muted-foreground">Autonomy</span>
										{hasAutonomy && autonomy ? (
											<span className="font-mono font-medium tabular-nums text-foreground">
												{autonomy.autonomousRate}% solo
											</span>
										) : (
											<span className="text-muted-foreground/80">No checks yet</span>
										)}
									</div>
									{size !== "compact" && hasAutonomy && autonomy && (
										<>
											<div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
												{soloPct > 0 && <span className="h-full" style={{ width: `${soloPct}%`, background: "var(--primary)" }} />}
												{guidedPct > 0 && <span className="h-full" style={{ width: `${guidedPct}%`, background: "color-mix(in oklab, var(--primary) 50%, var(--muted))" }} />}
												{hintsPct > 0 && <span className="h-full" style={{ width: `${hintsPct}%`, background: "color-mix(in oklab, var(--primary) 24%, var(--muted))" }} />}
											</div>
											<p className="mt-1.5 font-mono text-[11px] tabular-nums text-muted-foreground">
												{autonomy.autonomousCount} solo · {autonomy.guidedCount} guided · {autonomy.hintDependentCount} hints
											</p>
										</>
									)}
								</div>

								{size !== "compact" && (
									<div className="flex items-baseline justify-between gap-2 text-xs">
										<span className="text-muted-foreground">Calibration</span>
										{calMeta ? (
											<span className="inline-flex min-w-0 items-center gap-1.5 truncate font-medium text-foreground">
												{calibration?.verdict !== "insufficient_data" && (
													<span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: calMeta.color }} aria-hidden="true" />
												)}
												{calibration?.verdict !== "insufficient_data" && bias !== null ? (
													<>
														<span className="font-mono tabular-nums">{bias > 0 ? `+${bias}%` : `${bias}%`}</span>
														<span className="text-muted-foreground">·</span>
														<span className="truncate">{calMeta.label}</span>
													</>
												) : (
													<span className="text-muted-foreground">{calMeta.label}</span>
												)}
											</span>
										) : (
											<span className="text-muted-foreground/80">—</span>
										)}
									</div>
								)}
							</div>
						</div>

						{/* Right / Secondary column: High-confidence misses (medium shows link, wide shows full list) */}
						{(isWide || (size === "medium" && openBlindSpots.length > 0)) && (
							<div
								className={cn(
									"flex min-w-0 flex-col gap-2.5",
									openBlindSpots.length > 0 ? "justify-between" : "justify-start",
									isWide ? "md:border-l md:border-border/70 md:pl-5" : "border-t border-border/70 pt-3",
								)}
							>
								<div className="flex items-baseline justify-between gap-2 text-xs">
									<span className="font-medium text-foreground">High-confidence misses</span>
									{blindSpots && blindSpots.totalCount > 0 && (
										<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
											{blindSpots.openCount} open · {blindSpots.repairedCount} repaired
										</span>
									)}
								</div>

								{openBlindSpots.length > 0 ? (
									<>
										{isWide && (
											<ul className="divide-y divide-border/60">
												{openBlindSpots.slice(0, 3).map((item) => (
													<li key={item.nodeId} className="flex items-center justify-between gap-2 py-1.5 text-xs first:pt-0 last:pb-0">
														<span className="flex min-w-0 flex-1 items-center gap-2">
															<span
																aria-hidden="true"
																className="size-1.5 shrink-0 rounded-full"
																style={{ backgroundColor: "var(--primary)" }}
															/>
															<span className="truncate text-foreground" title={item.statement}>
																{item.name}
															</span>
														</span>
														{item.confidence !== null && (
															<span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
																{item.confidence}%
															</span>
														)}
													</li>
												))}
											</ul>
										)}
										<button
											type="button"
											data-testid={isPreview ? undefined : "dashboard-study-time-retest"}
											disabled={startingReview}
											onClick={launchBlindSpotRetest}
											className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground disabled:cursor-default disabled:opacity-50"
										>
											<span>{startingReview ? "Opening retest…" : `Retest blind spots (${openBlindSpots.length})`}</span>
											<ArrowRightIcon className="size-3.5" aria-hidden="true" />
										</button>
									</>
								) : blindSpots && blindSpots.openCount > 0 ? (
									<p className="text-xs leading-relaxed text-muted-foreground">
										{blindSpots.openCount} open {blindSpots.openCount === 1 ? "miss" : "misses"} recorded on removed concepts.
									</p>
								) : (
									<p className="text-xs leading-relaxed text-muted-foreground">
										No open high-confidence misses in the last 7 days.
									</p>
								)}
							</div>
						)}
					</div>
				</section>
			);
		}

		if (id === "core:exams") {
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-exams-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-exams-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<GraduationCapIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						<span className="font-mono text-xs tabular-nums text-muted-foreground">{allExams.length}</span>
					</div>
					{allExams.length > 0 ? (
						<ul className={cn("mt-2.5", size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2" : "divide-y divide-border/70", editing && "pointer-events-none")}>
							{allExams.slice(0, size === "wide" ? 8 : size === "medium" ? 5 : 3).map((exam) => {
								const isGraded = exam.status === "graded" && exam.accuracyPct !== null;
								return (
									<li key={exam.id}>
										<Link
											href={exam.href}
											className="group flex items-center gap-3 rounded-md px-1.5 py-2 transition-colors hover:bg-accent/70"
										>
											<span
												className="h-7 w-[3px] shrink-0 rounded-full"
												style={{ backgroundColor: isGraded ? "var(--primary)" : "color-mix(in oklab, var(--primary) 45%, var(--muted))" }}
												aria-hidden="true"
											/>
											<span className="min-w-0 flex-1">
												<span className="block truncate text-sm font-medium text-foreground">{exam.title}</span>
												{size !== "compact" && (
													<span className="block truncate text-xs text-muted-foreground">{exam.courseName}</span>
												)}
											</span>
											<span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-xs tabular-nums">
												<span className={isGraded ? "font-medium text-foreground" : "text-muted-foreground"}>
													{isGraded ? `${exam.accuracyPct}%` : exam.status === "grading" ? "Grading…" : "Resume"}
												</span>
												<ArrowUpRightIcon className="size-3.5 text-muted-foreground opacity-70 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
											</span>
										</Link>
									</li>
								);
							})}
						</ul>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							Cold assessments created inside your courses appear here.
						</p>
					)}
				</section>
			);
		}

		if (id === "core:recalls") {
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-recalls-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-recalls-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
						<span className="font-mono text-xs tabular-nums text-muted-foreground">{allRecalls.length}</span>
					</div>
					{allRecalls.length > 0 ? (
						<ul className={cn("mt-3", size === "wide" ? "grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2" : "divide-y divide-border", editing && "pointer-events-none")}>
							{allRecalls.slice(0, size === "wide" ? 8 : size === "medium" ? 5 : 3).map((recall) => (
								<li key={recall.id} className={cn(size === "wide" ? "py-1" : "py-2 first:pt-0")}>
									<Link
										href={recall.href}
										className="flex items-center justify-between gap-2 rounded-md px-1.5 py-1 transition-colors hover:bg-accent"
									>
										<span className="min-w-0">
											<span className="block truncate text-sm font-medium text-foreground">{recall.title}</span>
											{size !== "compact" && (
												<span className="block text-xs text-muted-foreground">{recall.courseName}</span>
											)}
										</span>
										<span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
											{recall.status === "evaluated"
												? `${recall.gapCount ?? 0} gaps`
												: recall.status === "probing"
													? "Probing"
													: "Draft"}
										</span>
									</Link>
								</li>
							))}
						</ul>
					) : (
						<p className="mt-2.5 text-xs text-muted-foreground">
							Explain-back sessions from your lessons appear here.
						</p>
					)}
				</section>
			);
		}

		if (id === "core:scratchpad") {
			const noteText = layout.notes?.[id] ?? "";
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-scratchpad-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-scratchpad-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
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
						placeholder="Jot down study goals, exam dates, or topics to revisit…"
						onPointerDown={(event) => event.stopPropagation()}
						onChange={(event) => commitLayout(setDashboardNote(layoutRef.current, id, event.target.value))}
						className="mt-2.5 w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
					/>
				</section>
			);
		}

		if (id === "core:new-session") {
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-new-session-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-new-session-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<MessageSquarePlusIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
					</div>
					<p className="mt-1.5 text-xs text-muted-foreground">
						Open a free tutor chat outside of a specific course.
					</p>
					<Link
						href="/chat/new"
						onClick={(event) => {
							if (editing) event.preventDefault();
						}}
						className="mt-3 flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						<span>Start free session</span>
						<ArrowUpRightIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
					</Link>
				</section>
			);
		}

		if (id === "core:activities") {
			return (
				<section aria-labelledby={`${headingPrefix}dashboard-activities-heading`} className="lh-surface-subtle rounded-xl border border-border p-4">
					<div className="flex items-center justify-between gap-2">
						<h2 id={`${headingPrefix}dashboard-activities-heading`} className="flex items-center gap-2 font-ui text-[15px] font-semibold tracking-[-0.01em] text-foreground">
							<SparklesIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<EditableCardTitle
								id={id}
								value={cardTitle}
								defaultTitle={defaultTitle}
								editing={cardEditing}
								onRename={onRename}
							/>
						</h2>
					</div>
					<p className="mt-1.5 text-xs text-muted-foreground">
						Browse interactive exercises and learning widgets.
					</p>
					<Link
						href="/activities"
						onClick={(event) => {
							if (editing) event.preventDefault();
						}}
						className="mt-3 flex items-center justify-between rounded-lg border border-border bg-background px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
					>
						<span>Open activities</span>
						<ArrowUpRightIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
					</Link>
				</section>
			);
		}

		const pluginCard = pluginCardsById.get(id);
		if (pluginCard) {
			return (
				<section
					aria-label={cardTitle}
					className={cn("lh-surface-subtle flex flex-col rounded-xl border border-border p-4 lg:p-5", editing && "pointer-events-none")}
				>
					<PluginDashboardCardMount card={pluginCard} size={size} />
				</section>
			);
		}

		return null;
	}

	return (
		<div data-testid="courses-dashboard" className="relative flex h-dvh min-w-0 flex-col overflow-hidden bg-background font-prose">
			<div className="pointer-events-none absolute left-3 top-2 z-20 flex items-center">
				<div className="pointer-events-auto">
					<SidebarToggle />
				</div>
			</div>

			<div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
				<div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
				<DashboardCoverBanner
					cover={layout.cover}
					onChange={(next) => commitLayout(setDashboardCover(layoutRef.current, next))}
				/>

				<div className="mx-auto max-w-7xl px-6 pb-12 pt-9 lg:px-10">
					<header className="mb-6 flex flex-wrap items-end justify-between gap-4">
						<div className="min-w-0">
							{editing ? (
								<input
									type="text"
									data-testid="dashboard-title-input"
									aria-label="Dashboard title"
									value={titleDraft}
									placeholder="Dashboard"
									onFocus={() => setTitleFocused(true)}
									onBlur={() => {
										setTitleFocused(false);
										const cleaned = titleDraft.trim();
										if (!cleaned) {
											setTitleDraft("Dashboard");
											commitLayout(setDashboardTitle(layoutRef.current, ""));
										} else {
											commitLayout(setDashboardTitle(layoutRef.current, cleaned));
										}
									}}
									onChange={(event) => {
										const next = event.target.value;
										setTitleDraft(next);
										if (next.trim()) commitLayout(setDashboardTitle(layoutRef.current, next));
									}}
									className="-ml-2 w-full max-w-md rounded-lg border border-transparent bg-transparent px-2 font-title text-4xl leading-tight text-foreground transition-colors hover:border-border focus:border-foreground/50 focus:bg-background focus:outline-none xl:text-5xl"
								/>
							) : (
								<h1 className="font-title text-4xl leading-tight text-foreground xl:text-5xl">{dashboardTitle}</h1>
							)}
							<p className="mt-1 text-sm text-muted-foreground">
								{editing
									? "Drag cards or edges to arrange · Click titles to rename · Change cover above"
									: `${data.courses.length} ${data.courses.length === 1 ? "course" : "courses"} · ${data.globalReviewQueue.totalDue} concepts due for review`}
							</p>
						</div>
						<div className="flex items-center gap-2">
							{editing ? (
								<>
									<Button
										type="button"
										size="sm"
										variant="outline"
										data-testid="dashboard-add-widget-btn"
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
										data-testid="dashboard-edit-toggle"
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
									data-testid="dashboard-edit-toggle"
									aria-label="Edit dashboard layout"
									title="Edit layout"
									onClick={() => setEditing(true)}
									className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:text-foreground"
								>
									<PencilIcon className="size-3.5" aria-hidden="true" />
								</button>
							)}
						</div>
					</header>

					{reviewError && <p role="alert" className="mb-4 text-sm text-destructive">{reviewError}</p>}
					{board.saveError && <p role="alert" className="mb-4 text-sm text-destructive">{board.saveError}</p>}

					<WidgetBoardGrid
						board={board}
						renderCard={(id, size, customTitle, defaultTitle) =>
							renderCardBody(id, size, customTitle, defaultTitle, false)
						}
					/>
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

			<HostDialog
				open={peekCourse !== null}
				onClose={() => {
					setPeekCourseId(null);
					return "closed";
				}}
				aria-label={peekCourse ? `${peekCourse.name} preview` : "Course preview"}
				backdropProps={{
					className: "lh-scrim fixed inset-0 flex items-center justify-center p-4 sm:p-6",
					"data-testid": "course-peek-backdrop",
				}}
				frame={
					<div
						data-testid="course-peek-dialog"
						className="lh-surface-raised flex h-[86dvh] w-full max-w-[860px] flex-col overflow-hidden rounded-xl border border-border"
					/>
				}
			>
				{peekCourse && (
					<CoursePageContent
						key={peekCourse.id}
						course={peekCourse}
						mode="peek"
						onClose={() => setPeekCourseId(null)}
						onExpand={() => setPeekCourseId(null)}
					/>
				)}
			</HostDialog>

			<StudyTimeOverlay
				open={studyTimeOpen}
				onClose={() => setStudyTimeOpen(false)}
				onStartReview={(targets, title) => {
					setStudyTimeOpen(false);
					void startTargetedPractice(targets, title);
				}}
			/>

			{createCourseRequestId && (
				<CourseCreateWizard
					requestId={createCourseRequestId}
					onClose={() => setCreateCourseRequestId(null)}
					onChanged={async () => {
						setCreateCourseRequestId(null);
						window.dispatchEvent(new Event("chat-organization-changed"));
						router.refresh();
					}}
				/>
			)}
		</div>
	);
}
