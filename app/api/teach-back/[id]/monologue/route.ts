import { submitTeachBackMonologue } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	let body: { monologue?: unknown; elapsedSeconds?: unknown };
	try {
		body = await req.json() as typeof body;
	} catch {
		return Response.json({ error: "Invalid JSON body." }, { status: 400 });
	}

	const monologue = typeof body.monologue === "string" ? body.monologue : "";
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
		const status = message.includes("not found") ? 404 : message.includes("cannot be empty") ? 400 : 500;
		return Response.json({ error: message }, { status });
	}
}
