import { handleTopicSplitCommit } from "@/src/server";

export async function POST(req: Request) {
	return handleTopicSplitCommit(req);
}
