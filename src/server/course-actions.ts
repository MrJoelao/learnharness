import { createHash } from "node:crypto";
import fs from "node:fs";
import * as fsp from "node:fs/promises";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { PATHS } from "../../config.ts";
import { IMPORT_EXTENSIONS, MAX_IMPORT_BYTES, validNotesPath } from "../../lib/notes-import-limits.ts";
import { courseDetailsFields, courseIconSchema, courseOutlineTopicSchema, emptyCourse, type Course, type CourseOutlineTopic } from "../core/courses.ts";
import { planChatContextSchema, planChatInstructionSchema } from "../core/contracts/topic-split.ts";
import { converseAboutTopicPlan, loadTopicDocuments, validateSubmittedPlan } from "../agent/subagents/topic-planner.ts";
import { formatAndLogPlannerError, resolvePlannerEngine, type TopicSplitRouteDeps } from "./topic-split-http.ts";
import { applyOrganizationAction, chatKey, type OrganizationV2 } from "../core/organization.ts";
import { mapInBatches } from "../core/map-in-batches.ts";
import { datasetGeneration, isRestoreBlocked, tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { writeFileAtomic } from "../store/atomic-write.ts";
import { forgetCourseLesson, lessonGoal, preserveCourseLessonTitle, readCourseOrganization } from "./courses.ts";
import { readBoundedActionJson } from "./directory.ts";
import { readBoundedForm, readNotesFile } from "./notes-file.ts";
import { materialPathFor } from "./session-documents.ts";
import { stores } from "./stores.ts";

class CourseInputError extends Error {}
class CourseRestoreConflict extends Error {
	constructor() { super("Restore from sync is in progress."); }
}

function admitCourseWrite(generation: number): () => void {
	const release = generation === datasetGeneration() ? tryEnterAdmittedWrite() : null;
	if (!release) throw new CourseRestoreConflict();
	return release;
}

const token = Type.String({ pattern: "^[a-f0-9-]{36}$" });
const key = Type.String({ minLength: 1, maxLength: 256 });
const title = Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" });
const goal = Type.String({ maxLength: 4000 });
const outlineTopics = Type.Array(courseOutlineTopicSchema, { maxItems: 100 });
const reviseShape = Type.Object({
	action: Type.Literal("revise-outline"),
	courseId: key,
	base: Type.Optional(key),
	topics: Type.Optional(outlineTopics),
	instruction: planChatInstructionSchema,
	conversation: planChatContextSchema,
});
const applyOutlineShape = Type.Object({
	action: Type.Literal("apply-outline"),
	courseId: key,
	requestId: token,
	base: key,
	topics: outlineTopics,
	removed: Type.Array(Type.Object({ chatId: key, keepInCourse: Type.Boolean() }), { maxItems: 100 }),
});
const createCourseShape = Type.Object({
	...courseDetailsFields, action: Type.Literal("create"), requestId: token, name: title,
	instructions: Type.Optional(Type.String({ maxLength: 12000 })), icon: Type.Optional(courseIconSchema),
});
const actionShape = Type.Union([
	createCourseShape,
	Type.Object({ action: Type.Literal("add-lesson"), courseId: key, requestId: token, title, goal }),
	Type.Object({ action: Type.Literal("move-chat"), courseId: key, chatId: key }),
	Type.Object({ action: Type.Literal("remove-chat"), courseId: key, chatId: key }),
	Type.Object({ ...courseDetailsFields, action: Type.Literal("instructions"), courseId: key, instructions: Type.String({ maxLength: 12000 }), icon: Type.Optional(courseIconSchema) }),
	Type.Object({ action: Type.Literal("remove-source"), courseId: key, sourceId: key, affectedChatIds: Type.Array(key) }),
]);

function courseVersion(name: string, course: Course): string {
	return createHash("sha256").update(JSON.stringify([name, course])).digest("hex");
}

function courseDocuments(course: Course) {
	return course.sources.map((source) => ({
		...source, path: materialPathFor(source.sourceId),
	})).filter((source) => fs.existsSync(source.path));
}

function courseTopics(course: Course): CourseOutlineTopic[] {
	const sources = new Set(course.sources.map((source) => source.sourceId));
	return course.lessons.map((lesson) => ({
		id: lesson.chatId, title: lesson.title, goal: lesson.goal,
		material: (lesson.material ?? []).filter((range) => sources.has(range.sourceId)),
	}));
}

const readOrganization = () => readCourseOrganization(stores.organizationV2Store, stores.chatStore);

type CourseUpload = {
	documents: (Course["sources"][number] & { text: string; legacySourceId?: string })[];
	syllabusIndex: number;
};

function createCourse(raw: Static<typeof createCourseShape>, upload?: CourseUpload) {
	const id = `course_${raw.requestId}`;
	const organization = readOrganization();
	if (organization.folders.some((folder) => folder.id === id)) return { id };
	const next = applyOrganizationAction(organization, { action: "create-folder", name: raw.name.trim(), parentId: null },
		new Set(), { id, createdAt: new Date().toISOString() });
	const course: Course = {
		...emptyCourse(),
		instructions: raw.instructions?.trim() ?? "",
		...(raw.icon ? { icon: raw.icon } : {}),
		...(raw.academicYear?.trim() ? { academicYear: raw.academicYear.trim() } : {}),
		...(raw.instructor?.trim() ? { instructor: raw.instructor.trim() } : {}),
		...(raw.examFormat?.trim() ? { examFormat: raw.examFormat.trim() } : {}),
		...(raw.description?.trim() ? { description: raw.description.trim() } : {}),
	};
	if (upload) applySources(course, upload);
	next.folders.find((folder) => folder.id === id)!.course = course;
	stores.organizationV2Store.write(next);
	return { id };
}

function changeCourse(raw: unknown) {
	if (!Value.Check(actionShape, raw)) throw new CourseInputError("Invalid course action.");
	if (raw.action === "create") return createCourse(raw);
	const organization = readOrganization();
	const now = new Date().toISOString();

	const folder = organization.folders.find((entry) => entry.id === raw.courseId && !entry.archivedAt);
	const course = folder?.course;
	if (!folder || !course) throw new CourseInputError("This course is unavailable.");
	switch (raw.action) {
		case "instructions":
			course.instructions = raw.instructions.trim();
			if (raw.icon) course.icon = raw.icon;
			for (const field of ["academicYear", "instructor", "description", "examFormat"] as const) {
				if (raw[field] === undefined) continue;
				const value = raw[field].trim();
				if (value) course[field] = value;
				else delete course[field];
			}
			break;
		case "remove-source": {
			const affected = course.lessons.filter((lesson) => lesson.material?.some((range) => range.sourceId === raw.sourceId));
			if (affected.some((lesson) => !raw.affectedChatIds.includes(lesson.chatId))) {
				throw new CourseInputError("The affected lessons have changed. Review them before removing this source.");
			}
			course.sources = course.sources.filter((source) => source.sourceId !== raw.sourceId);
			if (course.syllabusSourceId === raw.sourceId) delete course.syllabusSourceId;
			break;
		}
		case "remove-chat": {
			const lesson = course.lessons.find((entry) => entry.chatId === raw.chatId);
			if (!lesson) return { id: folder.id };
			preserveCourseLessonTitle(stores.chatStore, lesson);
			forgetCourseLesson(organization, raw.chatId);
			organization.placements[chatKey(raw.chatId)] = { folderId: null };
			break;
		}
		case "move-chat":
		case "add-lesson": {
			const chatId = raw.action === "add-lesson" ? `chat_${raw.requestId}` : raw.chatId;
			if (course.lessons.some((lesson) => lesson.chatId === chatId)) return { id: folder.id, chatId };
			const chat = raw.action === "add-lesson"
				? stores.chatStore.createChatRecord({
					id: chatId, title: raw.title.trim(), createdAt: now, updatedAt: now, messages: [],
					pendingStart: { topicTitle: raw.title.trim(), goal: raw.goal.trim() || raw.title.trim() },
				}, { silent: true }).record
				: stores.chatStore.getChat(chatId);
			if (!chat || organization.placements[chatKey(chatId)]?.archivedAt) throw new CourseInputError("This chat is unavailable.");
			const existingLesson = organization.folders.flatMap((entry) => entry.course?.lessons ?? []).find((lesson) => lesson.chatId === chatId);
			const order = Object.values(organization.placements)
				.filter((placement) => placement.folderId === folder.id)
				.reduce((max, placement) => Math.max(max, placement.order ?? 0), -1) + 1;
			forgetCourseLesson(organization, chatId);
			course.lessons.push({ chatId, title: existingLesson?.title ?? chat.title, goal: existingLesson?.goal ?? lessonGoal(chat) });
			organization.placements[chatKey(chatId)] = { folderId: folder.id, order };
			stores.organizationV2Store.write(organization);
			return { id: folder.id, chatId };
		}
	}

	stores.organizationV2Store.write(organization);
	return { id: folder.id };
}

async function reviseOutline(raw: unknown, signal: AbortSignal, deps?: TopicSplitRouteDeps): Promise<Response> {
	if (!Value.Check(reviseShape, raw)) throw new CourseInputError("Invalid outline request.");
	const folder = readOrganization().folders.find((entry) => entry.id === raw.courseId && !entry.archivedAt);
	const course = folder?.course;
	if (!folder || !course) throw new CourseInputError("This course is unavailable.");
	const base = courseVersion(folder.name, course);
	if (raw.base && raw.base !== base) throw new CourseInputError("The course changed. Reopen the outline before continuing.");
	const engine = resolvePlannerEngine(deps);
	if (!engine.ok) return engine.response;
	const documents = courseDocuments(course);
	const savedTopics = courseTopics(course);
	const topics = raw.base ? raw.topics ?? savedTopics : savedTopics;
	const startedChats = new Set(stores.chatStore.listChats().filter((chat) => chat.messageCount > 0).map((chat) => chat.id));
	const startedTopicIds = course.lessons.filter((lesson) => startedChats.has(lesson.chatId))
		.map((lesson) => lesson.chatId);
	try {
		const result = await converseAboutTopicPlan({
			engine: engine.engine, maxTopics: engine.maxTopics, documents,
			current: { subject: folder.name, topics },
			instruction: raw.instruction,
			conversation: raw.conversation,
			styles: [],
			course: { instructions: course.instructions, startedTopicIds, syllabusSourceId: course.syllabusSourceId, examFormat: course.examFormat, savedTopics },
			abortSignal: signal,
		});
		return Response.json({ reply: result.reply, topics: result.plan?.topics, base });
	} catch (error) {
		if (signal.aborted) return Response.json({ error: "Outline request cancelled." }, { status: 499 });
		return formatAndLogPlannerError(error, "refine", { provider: engine.provider, model: engine.model });
	}
}

async function applyOutline(raw: unknown, generation: number) {
	if (!Value.Check(applyOutlineShape, raw)) throw new CourseInputError("Invalid outline confirmation.");
	const findCourse = (organization: OrganizationV2) => organization.folders.find((entry) => entry.id === raw.courseId && !entry.archivedAt);
	const initial = findCourse(readOrganization());
	if (!initial?.course) throw new CourseInputError("This course is unavailable.");
	if (initial.course.lastOutlineRequest === raw.requestId) return { id: initial.id };
	if (raw.base !== courseVersion(initial.name, initial.course)) throw new CourseInputError("The course changed. Reopen the outline before confirming.");
	const documents = await loadTopicDocuments(courseDocuments(initial.course));

	const oldTopics = new Map(courseTopics(initial.course).map((topic) => [topic.id, topic]));
	const checked = validateSubmittedPlan(
		{ subject: initial.name, topics: raw.topics }, documents,
		Math.max(initial.course.lessons.length, 20), [...oldTopics.values()],
	);
	if (!checked.ok) throw new CourseInputError(checked.error);
	const chatIdFor = (topicId: string) => `chat_${createHash("sha256").update(raw.requestId).update("\0").update(topicId).digest("hex").slice(0, 24)}`;
	const staged: NonNullable<Awaited<ReturnType<typeof stores.chatStore.stageChatRecord>>>[] = [];
	try {
		const now = new Date().toISOString();
		await mapInBatches(checked.plan.topics.filter((topic) => !oldTopics.has(topic.id)), 4, async (topic) => {
			if (generation !== datasetGeneration() || isRestoreBlocked()) throw new CourseRestoreConflict();
			const write = await stores.chatStore.stageChatRecord({
				id: chatIdFor(topic.id), title: topic.title, createdAt: now, updatedAt: now, messages: [],
				pendingStart: { topicTitle: topic.title, goal: topic.goal || topic.title },
			});
			if (write) staged.push(write);
		});
		const release = admitCourseWrite(generation);
		try {
			const organization = readOrganization();
			const folder = findCourse(organization);
			const course = folder?.course;
			if (!folder || !course) throw new CourseInputError("This course is unavailable.");
			if (course.lastOutlineRequest === raw.requestId) return { id: folder.id };
			if (raw.base !== courseVersion(folder.name, course)) throw new CourseInputError("The course changed. Reopen the outline before confirming.");
			const prior = new Map(course.lessons.map((lesson) => [lesson.chatId, lesson]));
			const edited = new Set(checked.plan.topics.map((topic) => topic.id));
			const dropped = course.lessons.filter((lesson) => !edited.has(lesson.chatId));
			const decisions = new Map(raw.removed.map((decision) => [decision.chatId, decision.keepInCourse]));
			if (dropped.some((lesson) => !decisions.has(lesson.chatId))) {
				throw new CourseInputError("Choose where to keep each chat removed from the outline.");
			}
			const updated = checked.plan.topics.map((topic): Course["lessons"][number] => {
				const existing = prior.get(topic.id);
				const chatId = existing?.chatId ?? chatIdFor(topic.id);
				const changedMaterial = JSON.stringify(oldTopics.get(topic.id)?.material ?? []) !== JSON.stringify(topic.material);
				return {
					...existing, chatId, title: topic.title, goal: topic.goal,
					...(changedMaterial ? {
						material: topic.material,
						materialEdited: true,
					} : {}),
				};
			});
			for (const write of staged) write.publish();
			for (const lesson of dropped) {
				if (decisions.get(lesson.chatId)) updated.push(lesson);
				else {
					preserveCourseLessonTitle(stores.chatStore, lesson);
					organization.placements[chatKey(lesson.chatId)] = { ...organization.placements[chatKey(lesson.chatId)], folderId: null };
				}
			}
			updated.forEach((lesson, order) => {
				const key = chatKey(lesson.chatId);
				organization.placements[key] = { ...organization.placements[key], folderId: folder.id, order };
			});
			course.lessons = updated;
			course.lastOutlineRequest = raw.requestId;
			stores.organizationV2Store.write(organization);
			return { id: folder.id };
		} finally {
			release();
		}
	} finally {
		for (const write of staged) write.discard();
	}
}

async function stageSources(form: FormData): Promise<CourseUpload> {
	const files = form.getAll("files");
	if (files.length === 0 || !files.every((file) => file instanceof File)) {
		throw new CourseInputError("Choose course documents to upload.");
	}
	if (files.reduce((size, file) => size + file.size, 0) > MAX_IMPORT_BYTES) throw new CourseInputError("The maximum is 25 MB.");
	const syllabus = form.get("syllabusIndex");
	const syllabusIndex = typeof syllabus === "string" && /^\d+$/.test(syllabus) ? Number(syllabus) : -1;
	if (syllabus !== null && (syllabusIndex < 0 || syllabusIndex >= files.length)) {
		throw new CourseInputError("Choose a syllabus from the uploaded documents.");
	}
	for (const file of files) {
		if (!validNotesPath(file.name, file.name) || !IMPORT_EXTENSIONS.test(file.name)) {
			throw new CourseInputError(`"${file.name}" is not a supported document.`);
		}
	}
	const documents = await mapInBatches(files, 2, async (file) => {
		const result = await readNotesFile(file);
		if (result.kind === "refused") throw new CourseInputError(`${file.name}: ${result.error}`);
		const hash = createHash("sha256").update(file.name).update("\0").update(result.text);
		const physicalPages = result.pageCount;
		const legacySourceId = `course_src_${hash.copy().digest("hex")}`;
		const sourceId = physicalPages === undefined ? legacySourceId
			: `course_src_${hash.update("\0").update(String(physicalPages)).digest("hex")}`;
		return {
			sourceId, name: file.name, text: result.text,
			...(physicalPages !== undefined ? { physicalPages, legacySourceId } : {}),
		};
	});
	return { documents, syllabusIndex };
}

function existingSource(course: Course, source: CourseUpload["documents"][number]) {
	return course.sources.find((entry) => entry.sourceId === source.sourceId)
		?? course.sources.find((entry) => entry.sourceId === source.legacySourceId
			&& (entry.physicalPages === undefined || entry.physicalPages === source.physicalPages));
}

function applySources(course: Course, { documents, syllabusIndex }: CourseUpload) {
	for (const [index, document] of documents.entries()) {
		const { text: _text, legacySourceId: _legacySourceId, ...source } = document;
		const existing = existingSource(course, document);
		if (!existing) course.sources.push(source);
		else if (source.physicalPages !== undefined) existing.physicalPages = source.physicalPages;
		if (index === syllabusIndex) course.syllabusSourceId = existing?.sourceId ?? source.sourceId;
	}
}

async function writeSourceFiles(documents: CourseUpload["documents"], generation: number): Promise<void> {
	if (!documents.length) return;
	await fsp.mkdir(PATHS.materials, { recursive: true });
	const unique = [...new Map(documents.map((source) => [source.sourceId, source])).values()];
	await mapInBatches(unique, 2, (source) => writeFileAtomic(materialPathFor(source.sourceId), source.text, () => {
		if (generation !== datasetGeneration()) throw new CourseRestoreConflict();
	}));
}

async function uploadCourseDocuments(request: Request, generation: number) {
	const form = await readBoundedForm(request, MAX_IMPORT_BYTES + 512 * 1024).catch(() => {
		throw new CourseInputError("Could not read the upload. The maximum is 25 MB.");
	});
	const creation = form.get("creation");
	if (creation !== null) {
		let raw: unknown;
		try {
			raw = typeof creation === "string" ? JSON.parse(creation) : null;
		} catch {
			throw new CourseInputError("Invalid course action.");
		}
		if (!Value.Check(createCourseShape, raw)) throw new CourseInputError("Invalid course action.");
		const upload = await stageSources(form);
		const release = admitCourseWrite(generation);
		try {
			const id = `course_${raw.requestId}`;
			if (readOrganization().folders.some((folder) => folder.id === id)) return { id };
			await writeSourceFiles(upload.documents, generation);
			return createCourse(raw, upload);
		} finally {
			release();
		}
	}
	const courseId = form.get("courseId");
	if (typeof courseId !== "string") throw new CourseInputError("Choose course documents to upload.");
	const upload = await stageSources(form);
	const release = admitCourseWrite(generation);
	try {
		const written = new Set<string>();
		for (;;) {
			const organization = readOrganization();
			const course = organization.folders.find((folder) => folder.id === courseId && !folder.archivedAt)?.course;
			if (!course) throw new CourseInputError("This course is unavailable.");
			const missing = upload.documents.filter((source) => !written.has(source.sourceId) && !existingSource(course, source));
			if (!missing.length) {
				applySources(course, upload);
				stores.organizationV2Store.write(organization);
				return { id: courseId };
			}
			await writeSourceFiles(missing, generation);
			for (const source of missing) written.add(source.sourceId);
		}
	} finally {
		release();
	}
}

export async function handleCourseAction(request: Request, deps?: TopicSplitRouteDeps): Promise<Response> {
	const generation = datasetGeneration();
	try {
		if (isRestoreBlocked()) throw new CourseRestoreConflict();
		if (request.headers.get("content-type")?.startsWith("multipart/form-data")) {
			return Response.json(await uploadCourseDocuments(request, generation));
		}
		const raw = await readBoundedActionJson(request, "Course", CourseInputError);
		if (generation !== datasetGeneration() || isRestoreBlocked()) throw new CourseRestoreConflict();
		if (raw && typeof raw === "object" && "action" in raw) {
			if (raw.action === "revise-outline") {
				const response = await reviseOutline(raw, request.signal, deps);
				if (generation !== datasetGeneration() || isRestoreBlocked()) throw new CourseRestoreConflict();
				return response;
			}
			if (raw.action === "apply-outline") return Response.json(await applyOutline(raw, generation));
		}
		const release = admitCourseWrite(generation);
		try {
			return Response.json(changeCourse(raw));
		} finally {
			release();
		}
	} catch (error) {
		const status = error instanceof CourseRestoreConflict ? 409 : error instanceof CourseInputError ? 400 : 500;
		return Response.json({ error: error instanceof Error ? error.message : "Course action failed." }, { status });
	}
}
