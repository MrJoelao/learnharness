import {
	checkAssessmentEligibility,
	createColdAssessment,
	listAssessments,
} from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const courseId = url.searchParams.get("courseId")?.trim() || undefined;
	const clusterId = url.searchParams.get("clusterId")?.trim() || undefined;
	const nodeIdsParam = url.searchParams.get("nodeIds")?.trim() || undefined;
	const nodeIds = nodeIdsParam
		? nodeIdsParam.split(",").map((id) => id.trim()).filter(Boolean)
		: undefined;
	const checkEligibility = url.searchParams.get("eligibility") === "1" || url.searchParams.get("eligibility") === "true";

	if (checkEligibility || clusterId || (nodeIds && nodeIds.length > 0)) {
		const result = checkAssessmentEligibility({ courseId, clusterId, nodeIds });
		return Response.json(result);
	}

	return Response.json({ assessments: listAssessments({ courseId }) });
}

export async function POST(req: Request) {
	let body: {
		courseId?: unknown;
		clusterId?: unknown;
		nodeIds?: unknown;
		questionCount?: unknown;
		title?: unknown;
	};
	try {
		body = await req.json() as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const courseId = typeof body.courseId === "string" && body.courseId.trim() ? body.courseId.trim() : undefined;
	const clusterId = typeof body.clusterId === "string" && body.clusterId.trim() ? body.clusterId.trim() : undefined;
	const nodeIds = Array.isArray(body.nodeIds)
		? body.nodeIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
		: undefined;
	const questionCount = typeof body.questionCount === "number" && Number.isFinite(body.questionCount)
		? body.questionCount
		: undefined;
	const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : undefined;

	if (!courseId && !clusterId && (!nodeIds || nodeIds.length === 0)) {
		return Response.json({ error: "Provide courseId, clusterId, or nodeIds." }, { status: 400 });
	}

	try {
		const assessment = await createColdAssessment(
			{ courseId, clusterId, nodeIds, questionCount, title },
			{ signal: req.signal },
		);
		return Response.json({ assessment }, { status: 201 });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to create cold assessment.";
		const status = message.includes("Need at least") || message.includes("Select at least") || message.includes("no covered concepts")
			? 400
			: 500;
		return Response.json({ error: message }, { status });
	}
}
