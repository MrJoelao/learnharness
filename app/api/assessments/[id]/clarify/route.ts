import { isStateConflictMessage, readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { clarifyAssessmentQuestion } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const questionId = typeof body.questionId === "string" ? body.questionId.trim() : "";
		const message = typeof body.message === "string" ? body.message.trim().slice(0, 8000) : "";
		if (!questionId || !message) {
			return Response.json({ error: "questionId and message are required." }, { status: 400 });
		}

		try {
			const clarifications = await clarifyAssessmentQuestion(id, questionId, message, { signal: req.signal });
			return Response.json({ clarifications });
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Failed to answer clarification.";
			const status = msg.includes("not found") ? 404 : isStateConflictMessage(msg) ? 409 : 500;
			return Response.json({ error: msg }, { status });
		}
	});
}
