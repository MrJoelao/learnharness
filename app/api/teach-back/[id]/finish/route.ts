import { readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { finishTeachBackProbing } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req, { allowEmpty: true });
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const monologue = typeof body.monologue === "string" ? body.monologue.slice(0, 40_000) : undefined;
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		try {
			const teachBack = finishTeachBackProbing(id, { monologue, elapsedSeconds });
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to finish probing.";
			const status = message.includes("not found") ? 404 : message.includes("before finishing") ? 400 : 500;
			return Response.json({ error: message }, { status });
		}
	});
}
