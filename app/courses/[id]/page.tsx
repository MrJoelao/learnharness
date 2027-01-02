import { notFound } from "next/navigation";
import "@/components/topic-split-chat/styles.css";
import { CourseWorkspace } from "@/components/course-workspace";
import { SessionSurface } from "../../chat/session-surface";
import { getChatBoot } from "@/src/server/boot";
import { CourseAttempt } from "@/components/course-attempt";
import {
	chatDirectory,
	getAssessmentForClient,
	getTeachBackForClient,
} from "@/src/server";
import { buildCourseDetail } from "../course-dashboard-data";

export const dynamic = "force-dynamic";

export default async function CoursePage({
	params, searchParams,
}: {
	params: Promise<{ id: string }>;
	searchParams: Promise<{ lesson?: string; assessment?: string; recall?: string }>;
}) {
	const [{ id }, { lesson: lessonId, assessment: assessmentId, recall: recallId }] =
		await Promise.all([params, searchParams]);
	const directory = chatDirectory.read();
	const { organization, chats } = directory;
	const folder = organization.folders.find((item) => item.id === id && !item.archivedAt);
	if (!folder?.course) notFound();

	const base = `/courses/${encodeURIComponent(id)}`;
	const byId = new Map(chats.map((chat) => [chat.id, chat]));
	const lessons = folder.course.lessons.filter((lesson) => {
		const chat = byId.get(lesson.chatId);
		return chat && chat.kind !== "practice";
	});
	const lesson = lessons.find((item) => item.chatId === lessonId);
	if (lessonId && !lesson) notFound();

	if (assessmentId) {
		const assessment = getAssessmentForClient(assessmentId);
		if (lesson || !assessment || assessment.scope.courseId !== id) notFound();
		return (
			<CourseAttempt
				key={assessment.id}
				attempt={{ kind: "assessment", record: assessment }}
				courseHref={base}
				courseId={id}
			/>
		);
	}

	const lessonHref = lesson ? `${base}?lesson=${encodeURIComponent(lesson.chatId)}` : base;
	if (recallId) {
		const recall = getTeachBackForClient(recallId);
		if (!lesson || !recall || recall.scope.chatId !== lesson.chatId) notFound();
		return (
			<CourseAttempt
				key={recall.id}
				attempt={{ kind: "recall", record: recall }}
				courseHref={base}
				courseId={id}
			/>
		);
	}

	if (lesson) {
		const chat = getChatBoot(lesson.chatId);
		if (!chat) notFound();
		return <SessionSurface key={chat.id} chat={chat} lesson={{ goal: lesson.goal }} />;
	}

	const detail = buildCourseDetail(id, directory);
	if (!detail) notFound();
	return <CourseWorkspace key={lessonHref} course={detail} />;
}
