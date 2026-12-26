import { handleTopicSplitCancel } from "@/src/server";

export async function DELETE(
	_req: Request,
	{ params }: { params: Promise<{ draftId: string }> },
) {
	const { draftId } = await params;
	return handleTopicSplitCancel(draftId);
}
