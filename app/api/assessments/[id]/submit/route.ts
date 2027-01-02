import { readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import type { AssessmentResponse } from "@/src/core";
import { submitColdAssessment } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req, { allowEmpty: true });
		if (!parsed.ok) return parsed.response;
		const body = parsed.body as {
			responses?: Record<string, Partial<AssessmentResponse>>;
			elapsedSeconds?: unknown;
		};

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
	});
}
