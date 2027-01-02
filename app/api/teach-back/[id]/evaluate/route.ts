import { readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { evaluateTeachBack } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req, { allowEmpty: true });
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const selfConfidence =
			typeof body.selfConfidence === "number" && Number.isFinite(body.selfConfidence)
				? body.selfConfidence
				: null;
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		try {
			const teachBack = await evaluateTeachBack(
				id,
				{ selfConfidence, elapsedSeconds },
				{ signal: req.signal },
			);
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to evaluate teach-back.";
			const status = message.includes("not found") ? 404 : message.includes("cannot be empty") ? 400 : 500;
			return Response.json({ error: message }, { status });
		}
	});
}
