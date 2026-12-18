import { parseTutorVoice } from "@/src/core";
import { previewTutorVoice } from "@/src/server";

export const dynamic = "force-dynamic";

/** Body: a draft tutor voice (not saved). Returns a model-written sample. */
export async function POST(request: Request) {
	const voice = parseTutorVoice(await request.json().catch(() => null));
	if (!voice) return Response.json({ error: "body must be a tutor voice with one allowed value per dimension" }, { status: 400 });
	const preview = await previewTutorVoice(voice, request.signal);
	if (preview.kind === "error") return Response.json({ error: preview.error }, { status: preview.status });
	return Response.json({ text: preview.text });
}
