import { isStateConflictMessage, readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import type { AssessmentResponse } from "@/src/core";
import { deleteAssessment, getAssessmentForClient, saveAssessmentDraft } from "@/src/server";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const assessment = getAssessmentForClient(id);
	if (!assessment) return Response.json({ error: "Assessment not found." }, { status: 404 });
	return Response.json({ assessment });
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body as {
			responses?: Record<string, Partial<AssessmentResponse>>;
			elapsedSeconds?: unknown;
		};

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
			const status = isStateConflictMessage(message) || message.includes("not in progress") ? 409 : 500;
			return Response.json({ error: message }, { status });
		}
	});
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const ok = deleteAssessment(id);
		if (!ok) return Response.json({ error: "Assessment not found." }, { status: 404 });
		return Response.json({ ok: true });
	});
}
