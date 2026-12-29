import { deleteTeachBack, getTeachBackForClient, saveTeachBackDraft } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const teachBack = getTeachBackForClient(id);
	if (!teachBack) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
	return Response.json({ teachBack });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: {
		monologue?: unknown;
		elapsedSeconds?: unknown;
	};
	try {
		body = await req.json() as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const monologue = typeof body.monologue === "string" ? body.monologue : undefined;
	const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
		? body.elapsedSeconds
		: undefined;

	try {
		const updated = saveTeachBackDraft(id, { monologue, elapsedSeconds });
		if (!updated) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
		return Response.json({ teachBack: updated });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to save draft.";
		return Response.json({ error: message }, { status: 409 });
	}
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const ok = deleteTeachBack(id);
	if (!ok) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
	return Response.json({ ok: true });
}
