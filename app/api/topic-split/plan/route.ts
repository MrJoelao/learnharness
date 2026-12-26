import { handleTopicSplitPlan } from "@/src/server";

export async function POST(req: Request) {
	return handleTopicSplitPlan(req);
}
