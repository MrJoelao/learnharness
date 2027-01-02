import { isStateConflictMessage, readJsonObject, withAdmittedWrite } from "@/app/api/_shared/json-write";
import { deleteTeachBackProbeTurn, editTeachBackProbeTurn, replyTeachBackProbe } from "@/src/server";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const text = typeof body.text === "string" ? body.text.slice(0, 16_000) : "";
		const dontKnow = body.dontKnow === true;
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		try {
			const teachBack = await replyTeachBackProbe(
				id,
				{ text, dontKnow, elapsedSeconds },
				{ signal: req.signal },
			);
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to process reply.";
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

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const turnId = typeof body.turnId === "string" ? body.turnId : "";
		const text = typeof body.text === "string" ? body.text.slice(0, 16_000) : "";
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		if (!turnId) {
			return Response.json({ error: "turnId is required." }, { status: 400 });
		}

		try {
			const teachBack = await editTeachBackProbeTurn(
				id,
				{ turnId, text, elapsedSeconds },
				{ signal: req.signal },
			);
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to edit reply.";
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

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
	return withAdmittedWrite(async () => {
		const { id } = await params;
		const parsed = await readJsonObject(req);
		if (!parsed.ok) return parsed.response;
		const body = parsed.body;

		const turnId = typeof body.turnId === "string" ? body.turnId : "";
		const elapsedSeconds = typeof body.elapsedSeconds === "number" && Number.isFinite(body.elapsedSeconds)
			? body.elapsedSeconds
			: undefined;

		if (!turnId) {
			return Response.json({ error: "turnId is required." }, { status: 400 });
		}

		try {
			const teachBack = deleteTeachBackProbeTurn(id, { turnId, elapsedSeconds });
			return Response.json({ teachBack });
		} catch (err) {
			const message = err instanceof Error ? err.message : "Failed to delete reply.";
			const status = message.includes("not found") ? 404 : isStateConflictMessage(message) ? 409 : 500;
			return Response.json({ error: message }, { status });
		}
	});
}
