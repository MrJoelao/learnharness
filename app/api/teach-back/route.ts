import { readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import {
	checkTeachBackEligibility,
	createTeachBack,
	listTeachBacks,
} from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const chatId = url.searchParams.get("chatId")?.trim() || undefined;
	const courseId = url.searchParams.get("courseId")?.trim() || undefined;
	const lessonChatIdsParam = url.searchParams.get("lessonChatIds")?.trim() || undefined;
	const lessonChatIds = lessonChatIdsParam
		? lessonChatIdsParam.split(",").map((id) => id.trim()).filter(Boolean)
		: undefined;
	const clusterId = url.searchParams.get("clusterId")?.trim() || undefined;
	const nodeIdsParam = url.searchParams.get("nodeIds")?.trim() || undefined;
	const nodeIds = nodeIdsParam
		? nodeIdsParam.split(",").map((id) => id.trim()).filter(Boolean)
		: undefined;
	const checkEligibility =
		url.searchParams.get("eligibility") === "1" || url.searchParams.get("eligibility") === "true";

	if (checkEligibility || clusterId || (nodeIds && nodeIds.length > 0)) {
		const result = checkTeachBackEligibility({ chatId, courseId, lessonChatIds, clusterId, nodeIds });
		return Response.json(result);
	}

	return Response.json({ teachBacks: listTeachBacks({ chatId, courseId }) });
}

export async function POST(req: Request) {
	return withAdmittedWrite(async () => {
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const chatId = typeof body.chatId === "string" && body.chatId.trim() ? body.chatId.trim() : undefined;
		const courseId = typeof body.courseId === "string" && body.courseId.trim() ? body.courseId.trim() : undefined;
		const lessonChatIds = Array.isArray(body.lessonChatIds)
			? body.lessonChatIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 64)
			: undefined;
		const clusterId = typeof body.clusterId === "string" && body.clusterId.trim() ? body.clusterId.trim() : undefined;
		const nodeIds = Array.isArray(body.nodeIds)
			? body.nodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0).slice(0, 64)
			: undefined;
		const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 160) : undefined;

		if (!chatId && !courseId && !clusterId && (!nodeIds || nodeIds.length === 0)) {
			return Response.json({ error: "Provide chatId, courseId, clusterId, or nodeIds." }, { status: 400 });
		}

		try {
			const teachBack = createTeachBack({ chatId, courseId, lessonChatIds, clusterId, nodeIds, title });
			return Response.json({ teachBack }, { status: 201 });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to create teach-back session.";
			const status = message.includes("does not have extracted") || message.includes("no extracted") || message.includes("no concepts") || message.includes("Select at least")
				? 400
				: 500;
			return Response.json({ error: message }, { status });
		}
	});
}
