import { handleCourseAction } from "@/src/server";

export function POST(request: Request) {
	return handleCourseAction(request);
}
