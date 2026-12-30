import { clarifyAssessmentQuestion } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: { questionId?: unknown; message?: unknown };
	try {
		body = await req.json() as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const questionId = typeof body.questionId === "string" ? body.questionId.trim() : "";
	const message = typeof body.message === "string" ? body.message.trim() : "";
	if (!questionId || !message) {
		return Response.json({ error: "questionId and message are required." }, { status: 400 });
	}

	try {
		const clarifications = await clarifyAssessmentQuestion(id, questionId, message, { signal: req.signal });
		return Response.json({ clarifications });
	} catch (err) {
		const msg = err instanceof Error ? err.message : "Failed to answer clarification.";
		const status = msg.includes("not found") ? 404 : msg.includes("only available after") ? 409 : 500;
		return Response.json({ error: msg }, { status });
	}
}
