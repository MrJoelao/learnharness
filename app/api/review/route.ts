import { courseReviewCounts, reviewQueueSnapshot } from "@/src/server";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const courseId = url.searchParams.get("courseId")?.trim() || undefined;
	const clusterId = url.searchParams.get("clusterId")?.trim() || undefined;
	const rawNodeIds = url.searchParams.get("nodeIds")?.trim();
	const nodeIds = rawNodeIds
		? rawNodeIds.split(",").map((id) => id.trim()).filter(Boolean)
		: undefined;
	const rawMax = url.searchParams.get("maxItems");
	const parsedMax = rawMax ? Number.parseInt(rawMax, 10) : NaN;
	const maxItems = Number.isFinite(parsedMax) && parsedMax > 0 ? Math.min(parsedMax, 24) : undefined;
	const includeCourses = url.searchParams.get("includeCourses") === "true";

	const queue = reviewQueueSnapshot({ courseId, clusterId, nodeIds, maxItems });
	return Response.json({
		queue,
		...(includeCourses ? { courses: courseReviewCounts() } : {}),
	});
}
