import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring, resetMemoryProfile } from "@/src/server";

export async function POST() {
	const release = tryEnterAdmittedWrite();
	if (!release) {
		return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	}
	try {
		resetMemoryProfile();
		return Response.json({ ok: true });
	} finally {
		release();
	}
}
