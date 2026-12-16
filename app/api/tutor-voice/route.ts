import { DEFAULT_TUTOR_VOICE, parseTutorVoice, tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, readSavedTutorVoice, writeTutorVoiceFile } from "@/src/server";

export const dynamic = "force-dynamic";

/** `configured` is false until the learner saves a voice; only a saved voice
 *  reaches the tutor's prompt. */
export async function GET() {
	const saved = readSavedTutorVoice();
	return Response.json({ voice: saved ?? DEFAULT_TUTOR_VOICE, configured: saved !== null });
}

export async function PUT(request: Request) {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	try {
		const voice = parseTutorVoice(await request.json().catch(() => null));
		if (!voice) return Response.json({ error: "body must be a tutor voice with one allowed value per dimension" }, { status: 400 });
		writeTutorVoiceFile(voice);
		return Response.json({ voice, configured: true });
	} finally {
		release();
	}
}
