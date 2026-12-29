import { finishTeachBackProbing } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: { monologue?: unknown; elapsedSeconds?: unknown } = {};
	try {
		body = await req.json() as typeof body;
	} catch {
		body = {};
	}

	const monologue = typeof body.monologue === "string" ? body.monologue : undefined;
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
}
