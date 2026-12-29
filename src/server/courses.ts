import { tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { emptyCourse, type Course } from "../core/courses.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { applyOrganizationAction, chatKey, isChatItemKey, type ItemKey, type OrganizationAction, type OrganizationV2 } from "../core/organization.ts";
import type { ChatStore } from "../core/ports.ts";
import type { OrganizationV2Store } from "../store/chat-organization.ts";

type CourseChatStore = Pick<ChatStore, "listChats" | "getChat"> & { listRevision?(): string | undefined };

const noLegacyGroups = new WeakMap<OrganizationV2Store, string>();

const checkedLegacyGroups = new WeakMap<OrganizationV2Store, {
	chats: CourseChatStore;
	organizationRevision: string;
	chatRevision: string;
}>();

/** Legacy groups qualify only when every immediate entry belongs to the split. */
export function readCourseOrganization(store: OrganizationV2Store, chats: CourseChatStore, summariesList?: ReturnType<CourseChatStore["listChats"]>): OrganizationV2 {
	return resolveCourseOrganization(store, chats, summariesList, false);
}

export function readCourseSnapshot(store: OrganizationV2Store, chats: CourseChatStore): Readonly<OrganizationV2> {
	return resolveCourseOrganization(store, chats, undefined, true);
}

function resolveCourseOrganization(store: OrganizationV2Store, chats: CourseChatStore, summariesList: ReturnType<CourseChatStore["listChats"]> | undefined, readOnly: boolean): OrganizationV2 {
	const snapshot = readOnly ? store.readSnapshot?.() : undefined;
	const organization = snapshot ?? store.read();
	const organizationRevision = store.readRevision?.();
	if (organizationRevision && noLegacyGroups.get(store) === organizationRevision) return organization;
	const previous = checkedLegacyGroups.get(store);

	const parents = new Set(organization.folders.map((folder) => folder.parentId));
	const candidates = new Map(organization.folders.flatMap((folder) =>
		!folder.course && folder.id.startsWith("folder_grp_") && !parents.has(folder.id) ? [[folder.id, folder] as const] : []));
	if (candidates.size === 0) {
		if (organizationRevision) noLegacyGroups.set(store, organizationRevision);
		return organization;
	}
	const chatRevision = organizationRevision ? chats.listRevision?.() : undefined;
	if (previous && previous.chats === chats && previous.organizationRevision === organizationRevision
		&& previous.chatRevision === chatRevision) return organization;

	const entries = new Map<string, Array<{ key: string; order: number }>>();
	for (const [key, placement] of Object.entries(organization.placements)) {
		if (!placement.folderId || !candidates.has(placement.folderId)) continue;
		const grouped = entries.get(placement.folderId) ?? [];
		grouped.push({ key, order: placement.order ?? Number.MAX_SAFE_INTEGER });
		entries.set(placement.folderId, grouped);
	}
	if (entries.size === 0) return organization;

	const summaries = new Map((summariesList ?? chats.listChats()).map((chat) => [chatKey(chat.id), chat]));
	const separated = new Set<string>();
	for (const [key, chat] of summaries) {
		if (chat.studyGroupId && organization.placements[key]?.folderId !== chat.studyGroupId) separated.add(chat.studyGroupId);
	}
	const changes = new Map<string, Course>();
	for (const id of candidates.keys()) {
		const placed = entries.get(id);
		if (!placed || separated.has(id)) continue;
		const members = placed.flatMap(({ key, order }) => {
			const chat = isChatItemKey(key) ? summaries.get(key) : undefined;
			return chat?.studyGroupId === id ? [{ chat, order }] : [];
		});
		if (members.length !== placed.length) continue;

		members.sort((a, b) => a.order - b.order || a.chat.createdAt.localeCompare(b.chat.createdAt));
		changes.set(id, {
			...emptyCourse(),
			lessons: members.map(({ chat }) => ({
				chatId: chat.id,
				title: chat.title,
				goal: lessonGoal(chats.getChat(chat.id)),
			})),
		});
	}
	if (changes.size === 0 && organizationRevision && chatRevision) {
		checkedLegacyGroups.set(store, { chats, organizationRevision, chatRevision });
	}
	if (changes.size > 0) {
		const migrated = { ...organization, folders: organization.folders.map((folder) => {
			const course = changes.get(folder.id);
			return course ? { ...folder, course } : folder;
		}) };
		const release = tryEnterAdmittedWrite();
		if (release) {
			try { store.write(migrated); } finally { release(); }
		}
		return migrated;
	}
	return organization;
}

export function courseLessonOf(organization: OrganizationV2, chatId: string) {
	for (const { course } of organization.folders) {
		const lesson = course?.lessons.find((entry) => entry.chatId === chatId);
		if (course && lesson) return { course, lesson };
	}
	return undefined;
}

const indexedLessons = new WeakMap<Readonly<OrganizationV2>, ReadonlyMap<string, { course: Course; lesson: Course["lessons"][number] }>>();

export function courseLessonsByChat(organization: Readonly<OrganizationV2>) {
	const cached = indexedLessons.get(organization);
	if (cached) return cached;
	const index = new Map<string, { course: Course; lesson: Course["lessons"][number] }>();
	for (const { course } of organization.folders) {
		if (!course) continue;
		for (const lesson of course.lessons) {
			if (!index.has(lesson.chatId)) index.set(lesson.chatId, { course, lesson });
		}
	}
	indexedLessons.set(organization, index);
	return index;
}

export function projectCourseChat<T extends ChatRecord>(chat: T, organization: Readonly<OrganizationV2>): T {
	const lesson = courseLessonsByChat(organization).get(chat.id)?.lesson;
	if (!lesson) return chat;
	return {
		...chat,
		title: lesson.title,
		...(chat.pendingStart ? {
			pendingStart: { ...chat.pendingStart, topicTitle: lesson.title, goal: lesson.goal || lesson.title },
		} : {}),
	};
}

export function preserveCourseLessonTitle(
	chats: Pick<ChatStore, "getChat" | "renameChat">,
	lesson: Course["lessons"][number],
): void {
	const chat = chats.getChat(lesson.chatId);
	if (chat && (chat.title !== lesson.title || (chat.pendingStart && chat.pendingStart.topicTitle !== lesson.title))) {
		chats.renameChat(lesson.chatId, lesson.title);
	}
}

export function forgetCourseLesson(organization: OrganizationV2, chatId: string): void {
	for (const { course } of organization.folders) {
		if (course) course.lessons = course.lessons.filter((lesson) => lesson.chatId !== chatId);
	}
}

export function lessonGoal(chat: ReturnType<ChatStore["getChat"]>): string {
	if (chat?.pendingStart) return chat.pendingStart.goal;
	const seed = chat?.messages.find((message) => message.id === `topic_seed_${chat.id}`);
	return seed && "details" in seed && seed.details && typeof seed.details === "object"
		&& "goal" in seed.details && typeof seed.details.goal === "string" ? seed.details.goal : "";
}

export function changeCoursePlacement(
	organization: OrganizationV2,
	action: OrganizationAction,
	itemKeys: ReadonlySet<ItemKey>,
	fresh: { id: string; createdAt: string },
	chats: Pick<ChatStore, "getChat" | "renameChat">,
): OrganizationV2 {
	const destination = action.action === "restore" ? action.targetParentId
		: action.action === "move" || action.action === "create-folder" ? action.parentId : undefined;
	if (destination && organization.folders.some((folder) => folder.id === destination && folder.course)
		&& (action.action === "create-folder" || ("kind" in action && action.kind !== "chat"))) {
		throw new Error("A course contains lesson chats.");
	}
	if (action.action === "delete-folder" && organization.folders.some((folder) => folder.id === action.id && folder.course)) {
		throw new Error("Archive the course to keep its lessons and documents.");
	}
	const placements = { ...organization.placements };
	for (const { course } of organization.folders) {
		course?.lessons.forEach((lesson, order) => {
			const key = chatKey(lesson.chatId);
			const placement = placements[key];
			if (placement) placements[key] = { ...placement, order };
		});
	}
	const next = applyOrganizationAction({ ...organization, placements }, action, itemKeys, fresh);
	if ((action.action === "move" || action.action === "restore") && action.kind === "chat") {
		const key = chatKey(action.id);
		const previous = organization.placements[key]?.folderId;
		const parent = next.placements[key]?.folderId;
		if (parent !== previous) {
			const target = next.folders.find((folder) => folder.id === parent)?.course;
			const lesson = next.folders.flatMap((folder) => folder.course?.lessons ?? []).find((entry) => entry.chatId === action.id);
			forgetCourseLesson(next, action.id);
			if (target) {
				const chat = chats.getChat(action.id);
				if (!chat) throw new Error("This chat is unavailable.");
				target.lessons.push({ chatId: chat.id, title: lesson?.title ?? chat.title, goal: lesson?.goal ?? lessonGoal(chat) });
				if (action.action !== "move" || action.targetOrder === undefined) {
					const placement = next.placements[key];
					if (placement) placement.order = target.lessons.length - 1;
				}
			} else if (lesson) preserveCourseLessonTitle(chats, lesson);
		}
	}
	const reorderParent = action.action === "reorder-siblings" || action.action === "reorder-mixed-siblings"
		? action.parentId
		: ("kind" in action && action.kind === "chat" && (action.action === "reorder" || action.action === "move"))
			? next.placements[chatKey(action.id)]?.folderId : undefined;
	const reordered = next.folders.find((folder) => folder.id === reorderParent)?.course;
	if (reordered) {
		const order = (id: string) => next.placements[chatKey(id)]?.order ?? Number.MAX_SAFE_INTEGER;
		reordered.lessons.sort((first, second) => order(first.chatId) - order(second.chatId));
	}
	return next;
}
