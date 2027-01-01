import {
	chatDirectory,
	checkAssessmentEligibility,
	graphView,
	indexCourseNodes,
	listAssessments,
	listTeachBacks,
	reviewQueueSnapshot,
	studyHistory,
} from "@/src/server";
import { TEACH_BACK_MIN_PROPOSITIONS, type NodeMemoryView } from "@/src/core";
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

function buildNodeIdsByChat(nodes: ReturnType<typeof graphView>["propositions"]): Map<string, Set<string>> {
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

interface SharedCourseIndexes {
	courseNodes: ReturnType<typeof indexCourseNodes>;
	prerequisiteIds: ReadonlySet<string>;
	nowMs: number;
	chatsById: Map<string, ReturnType<typeof chatDirectory.read>["chats"][number]>;
	chatTitleById: Map<string, string>;
	lessonTitleByChatId: Map<string, string>;
	clusterByNodeId: Map<string, { id: string; label: string }>;
	nodeIdsByChat: Map<string, Set<string>>;
	teachBacksByChatId: Map<string, ReturnType<typeof listTeachBacks>>;
	assessmentsByCourseId: Map<string, ReturnType<typeof listAssessments>>;
	practicesByCourseId: Map<string, ReturnType<typeof chatDirectory.read>["chats"]>;
}

function buildSharedCourseIndexes(
	directory: ReturnType<typeof chatDirectory.read>,
	graph: ReturnType<typeof graphView>,
	allTeachBacks: ReturnType<typeof listTeachBacks>,
	allAssessments: ReturnType<typeof listAssessments>,
	courseIds: readonly string[],
): SharedCourseIndexes {
	const chatsById = new Map<string, ReturnType<typeof chatDirectory.read>["chats"][number]>();
	const chatTitleById = new Map<string, string>();
	const practicesByCourseId = new Map<string, ReturnType<typeof chatDirectory.read>["chats"]>();
	for (const chat of directory.chats) {
		chatsById.set(chat.id, chat);
		chatTitleById.set(chat.id, chat.title);
		if (chat.folderId && chat.kind === "practice") {
			const list = practicesByCourseId.get(chat.folderId);
			if (list) list.push(chat);
			else practicesByCourseId.set(chat.folderId, [chat]);
		}
	}

	const lessonTitleByChatId = new Map<string, string>();
	for (const folder of directory.organization.folders) {
		if (folder.archivedAt || !folder.course) continue;
		for (const lesson of folder.course.lessons) {
			lessonTitleByChatId.set(lesson.chatId, lesson.title);
		}
	}

	const clusterByNodeId = new Map<string, { id: string; label: string }>();
	for (const cluster of graph.clusters) {
		const label = cluster.label?.trim() || "Topic cluster";
		for (const memberId of cluster.members) {
			clusterByNodeId.set(memberId, { id: cluster.id, label });
		}
	}

	const teachBacksByChatId = new Map<string, ReturnType<typeof listTeachBacks>>();
	for (const tb of allTeachBacks) {
		if (!tb.chatId) continue;
		const list = teachBacksByChatId.get(tb.chatId);
		if (list) list.push(tb);
		else teachBacksByChatId.set(tb.chatId, [tb]);
	}

	const assessmentsByCourseId = new Map<string, ReturnType<typeof listAssessments>>();
	for (const item of allAssessments) {
		if (!item.courseId) continue;
		const list = assessmentsByCourseId.get(item.courseId);
		if (list) list.push(item);
		else assessmentsByCourseId.set(item.courseId, [item]);
	}

	return {
		courseNodes: indexCourseNodes(directory.organization, graph.propositions, courseIds),
		prerequisiteIds: new Set(graph.chains.flatMap((chain) => chain.premises)),
		nowMs: Date.now(),
		chatsById,
		chatTitleById,
		lessonTitleByChatId,
		clusterByNodeId,
		nodeIdsByChat: buildNodeIdsByChat(graph.propositions),
		teachBacksByChatId,
		assessmentsByCourseId,
		practicesByCourseId,
	};
}

export function buildCourseDetail(
	courseId: string,
	directory = chatDirectory.read(),
	graph = graphView(),
	allTeachBacks = listTeachBacks(),
	allAssessments = listAssessments(),
	sharedIndexes?: SharedCourseIndexes,
): CourseDetailData | null {
	const { organization } = directory;
	const folder = organization.folders.find((item) => item.id === courseId && !item.archivedAt);
	if (!folder?.course) return null;

	const idx = sharedIndexes ?? buildSharedCourseIndexes(directory, graph, allTeachBacks, allAssessments, [courseId]);
	const { nowMs, chatsById, nodeIdsByChat, teachBacksByChatId } = idx;
	const memoryById = graph.memory ?? {};
	const courseNodes = idx.courseNodes.get(courseId) ?? [];
	const assessments = idx.assessmentsByCourseId.get(courseId) ?? [];
	const reviewQueue = reviewQueueSnapshot({ courseId, graph, nowMs, organization, courseNodes, prerequisiteIds: idx.prerequisiteIds });

	const rawLessons = folder.course.lessons.filter((entry) => {
		const chat = chatsById.get(entry.chatId);
		return chat && chat.kind !== "practice";
	});

	const recalls: ReturnType<typeof listTeachBacks> = [];
	const lessons: CourseLessonRow[] = rawLessons.map((entry) => {
		const chat = chatsById.get(entry.chatId);
		const started = Boolean(chat?.messageCount);
		const lessonRecalls = teachBacksByChatId.get(entry.chatId) ?? [];
		for (const item of lessonRecalls) recalls.push(item);
		const pending = lessonRecalls.find((item) => item.status !== "evaluated") ?? null;
		const evaluated = lessonRecalls
			.filter((item) => item.status === "evaluated")
			.sort((a, b) => (b.completedAt ?? b.createdAt).localeCompare(a.completedAt ?? a.createdAt))[0] ?? null;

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
			teachBackEligible: (nodeIdsByChat.get(entry.chatId)?.size ?? 0) >= TEACH_BACK_MIN_PROPOSITIONS,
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
		assessmentEligibility: checkAssessmentEligibility(
			{ courseId: folder.id },
			assessments,
			{
				graph,
				courseNodes,
				organization,
				chatTitleById: idx.chatTitleById,
				lessonTitleByChatId: idx.lessonTitleByChatId,
				clusterByNodeId: idx.clusterByNodeId,
			},
		).eligibility,
		assessments,
		recalls,
		practices: idx.practicesByCourseId.get(folder.id) ?? [],
		reviewQueue,
	};
}

export function buildCoursesDashboardData(): CoursesDashboardData {
	const directory = chatDirectory.read();
	const { organization } = directory;
	const courseFolders = organization.folders
		.filter((folder) => !folder.archivedAt && folder.course)
		.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

	const sharedGraph = graphView();
	const teachBacks = listTeachBacks();
	const assessments = listAssessments();
	const sharedIndexes = buildSharedCourseIndexes(
		directory, sharedGraph, teachBacks, assessments, courseFolders.map((folder) => folder.id),
	);
	const courses: CourseDetailData[] = [];
	for (const folder of courseFolders) {
		const detail = buildCourseDetail(folder.id, directory, sharedGraph, teachBacks, assessments, sharedIndexes);
		if (detail) courses.push(detail);
	}

	const allLessons = courses
		.flatMap((course) => course.lessons)
		.sort((a, b) => {
			const priorityDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
			if (priorityDiff !== 0) return priorityDiff;
			return b.updatedAt.localeCompare(a.updatedAt);
		});

	const globalReviewQueue = reviewQueueSnapshot({ graph: sharedGraph, prerequisiteIds: sharedIndexes.prerequisiteIds });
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
