import { handleTopicSplitRefine } from "@/src/server";

export async function POST(req: Request) {
	return handleTopicSplitRefine(req);
}
