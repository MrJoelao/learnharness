import { isStateConflictMessage, readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { submitTeachBackMonologue } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const monologue = typeof body.monologue === "string" ? body.monologue.slice(0, 40_000) : "";
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		try {
			const teachBack = await submitTeachBackMonologue(
				id,
				{ monologue, elapsedSeconds },
				{ signal: req.signal },
			);
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to submit explanation.";
			const status = message.includes("not found")
				? 404
				: message.includes("cannot be empty")
					? 400
					: isStateConflictMessage(message)
						? 409
						: 500;
			return Response.json({ error: message }, { status });
		}
	});
}
