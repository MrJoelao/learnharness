import type { AssessmentResponse } from "@/src/core";
import { submitColdAssessment } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: {
		responses?: Record<string, Partial<AssessmentResponse>>;
		elapsedSeconds?: unknown;
	} = {};
	try {
		const text = await req.text();
		if (text.trim()) body = JSON.parse(text) as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
		? body.elapsedSeconds
		: undefined;

	try {
		const assessment = await submitColdAssessment(
			id,
			{ responses: body.responses, elapsedSeconds },
			{ signal: req.signal },
		);
		return Response.json({ assessment });
	} catch (err) {
		const message = err instanceof Error ? err.message : "Failed to submit assessment.";
		const status = message.includes("not found") ? 404 : 500;
		return Response.json({ error: message }, { status });
	}
}
