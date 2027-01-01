import {
	chatDirectory,
	checkAssessmentEligibility,
	checkTeachBackEligibility,
	graphView,
	listAssessments,
	listTeachBacks,
	reviewQueueSnapshot,
	studyHistory,
} from "@/src/server";
import type {
	NodeMemoryView,
} from "@/src/core";
import type {
	CourseDetailData,
	CourseLessonRow,
	CoursesDashboardData,
	LessonStatus,
} from "@/components/course-dashboard-types";

export type {
	CourseDetailData,
	CourseLessonRow,
	CoursesDashboardData,
	LessonStatus,
};

const STATUS_PRIORITY: Record<LessonStatus, number> = {
	probing: 0,
	free_recall: 1,
	ready_to_evaluate: 2,
	evaluating: 2,
	review_due: 3,
	in_progress: 4,
	evaluated: 5,
	not_started: 6,
};

function computeLessonReview(
	chatId: string,
	started: boolean,
	nodeIdsByChat: Map<string, Set<string>>,
	memoryById: Record<string, NodeMemoryView>,
	nowMs: number,
): { dueCount: number; nextReviewLabel: string; nextReviewSortMs: number | null } {
	if (!started) {
		return { dueCount: 0, nextReviewLabel: "—", nextReviewSortMs: null };
	}
	const nodeIds = nodeIdsByChat.get(chatId);
	if (!nodeIds || nodeIds.size === 0) {
		return { dueCount: 0, nextReviewLabel: "—", nextReviewSortMs: null };
	}
	let dueCount = 0;
	let soonestNextMs = Number.POSITIVE_INFINITY;

	for (const nodeId of nodeIds) {
		const view = memoryById[nodeId];
		if (!view) continue;
		if (view.state === "fragile" || view.state === "decaying") {
			dueCount += 1;
		} else if (view.state === "solid") {
			if (view.lastReviewedAt && view.stabilityDays) {
				const nextMs = Date.parse(view.lastReviewedAt) + view.stabilityDays * 86_400_000;
				if (Number.isFinite(nextMs) && nextMs < soonestNextMs) soonestNextMs = nextMs;
			}
		}
	}

	let nextReviewLabel = "—";
	let nextReviewSortMs: number | null = null;
	if (dueCount > 0) {
		nextReviewLabel = "Today";
		nextReviewSortMs = 0;
	} else if (Number.isFinite(soonestNextMs)) {
		const days = Math.max(1, Math.round((soonestNextMs - nowMs) / 86_400_000));
		nextReviewLabel = `In ${days}d`;
		nextReviewSortMs = soonestNextMs;
	}

	return { dueCount, nextReviewLabel, nextReviewSortMs };
}

function buildNodeIdsByChat(nodes: ReturnType<typeof graphView>["nodes"]): Map<string, Set<string>> {
	const map = new Map<string, Set<string>>();
	for (const node of nodes) {
		for (const prov of node.provenance) {
			let set = map.get(prov.chatId);
			if (!set) {
				set = new Set();
				map.set(prov.chatId, set);
			}
			set.add(node.id);
		}
	}
	return map;
}

export function buildCourseDetail(
	courseId: string,
	sharedGraph?: ReturnType<typeof graphView>,
): CourseDetailData | null {
	const { organization, chats } = chatDirectory.read();
	const folder = organization.folders.find((item) => item.id === courseId && !item.archivedAt);
	if (!folder?.course) return null;

	const nowMs = Date.now();
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const graph = sharedGraph ?? graphView();
	const memoryById = graph.memory ?? {};
	const allTeachBacks = listTeachBacks();
	const reviewQueue = reviewQueueSnapshot({ courseId, nowMs });
	const nodeIdsByChat = buildNodeIdsByChat(graph.nodes);

	const rawLessons = folder.course.lessons.filter((entry) => {
		const chat = byId.get(entry.chatId);
		return chat && chat.kind !== "practice";
	});

	const lessonChatIds = new Set(rawLessons.map((entry) => entry.chatId));
	const recalls = allTeachBacks.filter((item) => item.chatId && lessonChatIds.has(item.chatId));

	const lessons: CourseLessonRow[] = rawLessons.map((entry) => {
		const chat = byId.get(entry.chatId);
		const started = Boolean(chat?.messageCount);
		const lessonRecalls = recalls.filter((item) => item.chatId === entry.chatId);
		const pending = lessonRecalls.find((item) => item.status !== "evaluated") ?? null;
		const evaluated = lessonRecalls
			.filter((item) => item.status === "evaluated")
			.sort((a, b) => (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt))[0] ?? null;

		const eligibility = checkTeachBackEligibility({ chatId: entry.chatId }).eligibility;
		const review = computeLessonReview(entry.chatId, started, nodeIdsByChat, memoryById, nowMs);
		const status: LessonStatus = pending
			? pending.status === "probing"
				? "probing"
				: pending.status === "free_recall"
					? "free_recall"
					: pending.status
			: review.dueCount > 0
				? "review_due"
				: evaluated
					? "evaluated"
					: started
						? "in_progress"
						: "not_started";

		return {
			chatId: entry.chatId,
			courseId: folder.id,
			courseName: folder.name,
			title: entry.title,
			goal: entry.goal ?? "",
			started,
			updatedAt: chat?.updatedAt ?? "",
			status,
			dueCount: review.dueCount,
			nextReviewLabel: review.nextReviewLabel,
			nextReviewSortMs: review.nextReviewSortMs,
			teachBackEligible: eligibility.eligible,
			pendingTeachBackId: pending?.id ?? null,
			latestEvaluatedTeachBack: evaluated
				? {
					id: evaluated.id,
					gapCount: evaluated.gapCount ?? 0,
					completedAt: evaluated.completedAt ?? evaluated.createdAt,
				}
				: null,
		};
	});

	return {
		id: folder.id,
		name: folder.name,
		icon: folder.course.icon,
		instructions: folder.course.instructions ?? "",
		sourcesCount: folder.course.sources.length,
		lessons,
		assessmentEligibility: checkAssessmentEligibility({ courseId: folder.id }).eligibility,
		assessments: listAssessments({ courseId: folder.id }),
		recalls,
		practices: chats.filter((chat) => chat.folderId === folder.id && chat.kind === "practice"),
		reviewQueue,
	};
}

export function buildCoursesDashboardData(): CoursesDashboardData {
	const { organization } = chatDirectory.read();
	const courseFolders = organization.folders
		.filter((folder) => !folder.archivedAt && folder.course)
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

	const sharedGraph = graphView();
	const courses: CourseDetailData[] = [];
	for (const folder of courseFolders) {
		const detail = buildCourseDetail(folder.id, sharedGraph);
		if (detail) courses.push(detail);
	}

	const allLessons = courses
		.flatMap((course) => course.lessons)
		.sort((a, b) => {
			const priorityDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
			if (priorityDiff !== 0) return priorityDiff;
			return b.updatedAt.localeCompare(a.updatedAt);
		});

	const globalReviewQueue = reviewQueueSnapshot();
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
	const study = studyHistory(timeZone, "last7");

	return {
		courses,
		allLessons,
		globalReviewQueue,
		studyTodaySeconds: Math.round(study.cards.todayMs / 1000),
		studyWeekSeconds: Math.round(study.cards.weekMs / 1000),
		studyMetacognition: study.metacognition ?? null,
	};
}
