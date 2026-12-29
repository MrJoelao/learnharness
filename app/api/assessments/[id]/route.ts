import type { AssessmentResponse } from "@/src/core";
import { deleteAssessment, getAssessmentForClient, saveAssessmentDraft } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const assessment = getAssessmentForClient(id);
	if (!assessment) return Response.json({ error: "Assessment not found." }, { status: 404 });
	return Response.json({ assessment });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: {
		responses?: Record<string, Partial<AssessmentResponse>>;
		elapsedSeconds?: unknown;
	};
	try {
		body = await req.json() as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
		? body.elapsedSeconds
		: undefined;

	try {
		const updated = saveAssessmentDraft(id, {
			responses: body.responses,
			elapsedSeconds,
		});
		if (!updated) return Response.json({ error: "Assessment not found." }, { status: 404 });
		return Response.json({ assessment: updated });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to save draft.";
		return Response.json({ error: message }, { status: 409 });
	}
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const ok = deleteAssessment(id);
	if (!ok) return Response.json({ error: "Assessment not found." }, { status: 404 });
	return Response.json({ ok: true });
}
