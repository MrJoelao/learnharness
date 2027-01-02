import { tryEnterAdmittedWrite } from "@/src/core";
import { assertNotRestoring } from "@/src/server";

const DEFAULT_MAX_JSON_BYTES = 256 * 1024;

export async function withAdmittedWrite(fn: () => Response | Promise<Response>): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) {
		return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	}
	try {
		return await fn();
	} finally {
		release();
	}
}

export async function readJsonObject(
	req: Request,
	options?: { maxBytes?: number; allowEmpty?: boolean },
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
	const maxBytes = options?.maxBytes ?? DEFAULT_MAX_JSON_BYTES;
	const contentLength = Number(req.headers.get("content-length") ?? "");
	if (Number.isFinite(contentLength) && contentLength > maxBytes) {
		return {
			ok: false,
			response: Response.json({ error: "Request body is too large." }, { status: 413 }),
		};
	}
	let raw: string;
	try {
		raw = await req.text();
	} catch {
		return {
			ok: false,
			response: Response.json({ error: "Invalid JSON body." }, { status: 400 }),
		};
	}
	if (Buffer.byteLength(raw, "utf8") > maxBytes) {
		return {
			ok: false,
			response: Response.json({ error: "Request body is too large." }, { status: 413 }),
		};
	}
	if (!raw.trim()) {
		if (options?.allowEmpty) return { ok: true, body: {} };
		return {
			ok: false,
			response: Response.json({ error: "Invalid JSON body." }, { status: 400 }),
		};
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return {
			ok: false,
			response: Response.json({ error: "Invalid JSON body." }, { status: 400 }),
		};
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		return {
			ok: false,
			response: Response.json({ error: "Expected a JSON object body." }, { status: 400 }),
		};
	}
	return { ok: true, body: parsed as Record<string, unknown> };
}

export function isStateConflictMessage(message: string): boolean {
	return (
		message.includes("already being processed")
		|| message.includes("not currently in probing mode")
		|| message.includes("already been submitted")
		|| message.includes("already been evaluated")
		|| message.includes("only available after")
		|| message.includes("no longer editable")
	);
}
