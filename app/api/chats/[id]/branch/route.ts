import { assertNotRestoring, branchChatSession, stores } from "@/src/server";
import { isChatArchived, tryEnterAdmittedWrite } from "@/src/core";

/** Branch the session after one teacher step, or at an edited learner message, into a new session. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const { id } = await params;
		const body = (await req.json().catch(() => null)) as { messageId?: unknown; editedText?: unknown } | null;
		if (typeof body?.messageId !== "string" || !body.messageId) return Response.json({ error: "messageId is required" }, { status: 400 });
		const { editedText } = body;
		if (editedText !== undefined && (typeof editedText !== "string" || !editedText.trim())) return Response.json({ error: "editedText must be non-empty text" }, { status: 400 });
		if (isChatArchived(stores.chatOrganizationStore.read(), id)) return Response.json({ error: "Archived conversations are read-only" }, { status: 400 });
		return branchChatSession(id, body.messageId, editedText?.trim());
	} finally {
		release();
	}
}
