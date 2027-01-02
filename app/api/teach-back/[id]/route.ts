import { isStateConflictMessage, readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { deleteTeachBack, getTeachBackForClient, saveTeachBackDraft } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const teachBack = getTeachBackForClient(id);
	if (!teachBack) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
	return Response.json({ teachBack });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const monologue = typeof body.monologue === "string" ? body.monologue.slice(0, 40_000) : undefined;
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		try {
			const updated = saveTeachBackDraft(id, { monologue, elapsedSeconds });
			if (!updated) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
			return Response.json({ teachBack: updated });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to save draft.";
			const status = isStateConflictMessage(message) || message.includes("cannot edit") ? 409 : 500;
			return Response.json({ error: message }, { status });
		}
	});
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const ok = deleteTeachBack(id);
		if (!ok) return Response.json({ error: "Teach-back session not found." }, { status: 404 });
		return Response.json({ ok: true });
	});
}
