/**
 * HTTP handlers for topic-split v3 `/plan`, `/refine`, and draft cancel.
 * Kept in `src/server/` so routes stay thin and tests can inject a faux
 * `strong`-slot engine without hitting real providers.
 */

import { MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { effectiveMaxTopics, modelsNotConfigured, providerKeyMissing } from "../core/settings.ts";
import { resolveConversationSpec, resolveSettings } from "../core/settings-resolution.ts";
import { countLines, type SplitDraft, type TopicDraft } from "../core/topic-split.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { planTopics, refineTopics } from "../agent/subagents/topic-planner.ts";
import { readSettings as readSettingsRecord } from "../store/settings.ts";
import { providerKeyPresent } from "./keys.ts";
import { FormBodyLimitError, readBoundedForm } from "./notes-file.ts";
import { stores } from "./stores.ts";
import { assertNotRestoring } from "./sync/active-work.ts";
import {
	cancelTopicSplitDraft,
	createTopicSplitDraft,
	hasTopicSplitCommit,
	isValidDraftId,
	toPublicDraftDocuments,
	validateDraftTopics,
	withDraftLease,
} from "./topic-split-drafts.ts";
import { commitTopicSplit, type TopicSplitCommitDeps } from "./topic-split-commit.ts";

const MAX_INSTRUCTION_CHARS = 2_000;

export interface TopicSplitRouteDeps {
	/** Off-network test seam for the `strong` slot engine. */
	engine?: PiEngine;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return error instanceof Error && error.name === "AbortError";
}

function resolvePlannerEngine(deps?: TopicSplitRouteDeps): { ok: true; engine: PiEngine; maxTopics: number } | { ok: false; response: Response } {
	const rawSettings = readSettingsRecord();
	const maxTopics = effectiveMaxTopics(rawSettings ?? undefined);
	if (deps?.engine) return { ok: true, engine: deps.engine, maxTopics };

	const resolved = resolveSettings(rawSettings);
	const spec = resolveConversationSpec(undefined, resolved.models.strong);
	if (!spec) {
		return { ok: false, response: Response.json(modelsNotConfigured(["strong"]), { status: 503 }) };
	}
	if (!providerKeyPresent(spec.provider)) {
		return { ok: false, response: Response.json(providerKeyMissing(spec.provider, ["strong"]), { status: 503 }) };
	}
	try {
		const engine = piEngineForSpec(spec, false, undefined, () => readSettingsRecord()?.models?.strong?.cacheRetention);
		return { ok: true, engine, maxTopics };
	} catch {
		return {
			ok: false,
			response: Response.json({ error: "The configured model is unavailable. Choose another model and try again." }, { status: 503 }),
		};
	}
}

function validateTargetGroup(targetGroupId: string): { ok: true; groupId: string; existingTopicTitles: string[] } | { ok: false; response: Response } {
	let organization: ReturnType<typeof stores.chatOrganizationStore.read>;
	try {
		organization = stores.chatOrganizationStore.read();
	} catch (error) {
		return { ok: false, response: Response.json({ error: (error as Error).message }, { status: 500 }) };
	}
	const folder = organization.folders.find((entry) => entry.id === targetGroupId);
	if (!folder || folder.archivedAt) {
		return { ok: false, response: Response.json({ error: "Destination folder no longer exists or is archived." }, { status: 400 }) };
	}

	const chats = stores.chatStore.listChats()
		.filter((chat) => {
			const placement = organization.placements[chat.id];
			return placement?.folderId === targetGroupId && !placement.archivedAt;
		});
	chats.sort((a, b) => {
		const orderA = organization.placements[a.id]?.order ?? Number.MAX_SAFE_INTEGER;
		const orderB = organization.placements[b.id]?.order ?? Number.MAX_SAFE_INTEGER;
		return orderA - orderB || a.createdAt.localeCompare(b.createdAt);
	});
	return { ok: true, groupId: targetGroupId, existingTopicTitles: chats.map((chat) => chat.title) };
}

export async function handleTopicSplitPlan(req: Request, deps?: TopicSplitRouteDeps): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });

	try {
		if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
			return Response.json({ error: "Expected multipart/form-data request." }, { status: 400 });
		}

		let form: FormData;
		try {
			form = await readBoundedForm(req, MAX_IMPORT_BODY_BYTES);
		} catch (error) {
			const oversized = error instanceof FormBodyLimitError;
			return Response.json(
				{ error: oversized ? "Session documents are too large. Attach fewer or smaller files." : "Could not read the request. Try sending again." },
				{ status: oversized ? 413 : 400 },
			);
		}

		let meta: { targetGroupId?: unknown; instructions?: unknown } = {};
		const rawRequest = form.get("request");
		if (typeof rawRequest === "string" && rawRequest.trim()) {
			try {
				const parsed = JSON.parse(rawRequest);
				if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
					return Response.json({ error: "Invalid topic-split request." }, { status: 400 });
				}
				meta = parsed as typeof meta;
			} catch {
				return Response.json({ error: "Invalid topic-split request." }, { status: 400 });
			}
		}

		if (meta.targetGroupId !== undefined && meta.targetGroupId !== null && typeof meta.targetGroupId !== "string") {
			return Response.json({ error: "Invalid target group ID." }, { status: 400 });
		}
		if (meta.instructions !== undefined && meta.instructions !== null && typeof meta.instructions !== "string") {
			return Response.json({ error: "Invalid instructions." }, { status: 400 });
		}
		const targetGroupId = typeof meta.targetGroupId === "string" && meta.targetGroupId.trim() ? meta.targetGroupId.trim() : undefined;
		const instructions = typeof meta.instructions === "string" && meta.instructions.trim()
			? meta.instructions.trim().slice(0, MAX_INSTRUCTION_CHARS)
			: undefined;

		const files = form.getAll("files").filter((file): file is File => file instanceof File);
		if (!files.length) return Response.json({ error: "Attach at least one document." }, { status: 400 });
		if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
			return Response.json({ error: "Session documents are too large. Max 25 MB in total." }, { status: 413 });
		}

		const engineCheck = resolvePlannerEngine(deps);
		if (!engineCheck.ok) return engineCheck.response;

		let existingTopicTitles: string[] | undefined;
		if (targetGroupId) {
			const groupCheck = validateTargetGroup(targetGroupId);
			if (!groupCheck.ok) return groupCheck.response;
			existingTopicTitles = groupCheck.existingTopicTitles;
		}

		const staged = await createTopicSplitDraft(files, { targetGroupId });
		if (!staged.ok) return Response.json({ error: staged.error }, { status: 400 });

		const leased = await withDraftLease(staged.draft.draftId, req.signal, async (draft, signal) => {
			try {
				const plan = await planTopics({
					engine: engineCheck.engine,
					documents: draft.documents,
					maxTopics: engineCheck.maxTopics,
					instructions,
					existingTopicTitles,
					abortSignal: signal,
				});
				const responseDraft: SplitDraft = {
					draftId: draft.draftId,
					subject: plan.subject,
					topics: plan.topics,
					documents: toPublicDraftDocuments(draft.documents),
				};
				return Response.json({ draft: responseDraft });
			} catch (error) {
				const aborted = isAbortError(error, signal);
				cancelTopicSplitDraft(draft.draftId);
				if (aborted) {
					return Response.json({ error: "Planning cancelled." }, { status: 499 });
				}
				return Response.json({ error: error instanceof Error ? error.message : "Could not plan topics." }, { status: 500 });
			}
		});

		if (!leased.ok) {
			cancelTopicSplitDraft(staged.draft.draftId);
			return Response.json({ error: "Draft is no longer available." }, { status: 409 });
		}
		return leased.value;
	} finally {
		release();
	}
}

export async function handleTopicSplitRefine(req: Request, deps?: TopicSplitRouteDeps): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });

	try {
		const raw = await req.json().catch(() => null) as {
			draftId?: unknown;
			subject?: unknown;
			topics?: unknown;
			instruction?: unknown;
		} | null;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			return Response.json({ error: "Invalid JSON body." }, { status: 400 });
		}
		if (!isValidDraftId(raw.draftId)) {
			return Response.json({ error: "Invalid draftId." }, { status: 400 });
		}
		if (typeof raw.instruction !== "string" || !raw.instruction.trim()) {
			return Response.json({ error: "Provide a refinement instruction." }, { status: 400 });
		}
		const instruction = raw.instruction.trim();
		if (instruction.length > MAX_INSTRUCTION_CHARS) {
			return Response.json({ error: `Refinement instruction must be at most ${MAX_INSTRUCTION_CHARS} characters.` }, { status: 400 });
		}

		const engineCheck = resolvePlannerEngine(deps);
		if (!engineCheck.ok) return engineCheck.response;

		const leased = await withDraftLease(raw.draftId, req.signal, async (draft, signal) => {
			const validated = validateDraftTopics({ subject: raw.subject, topics: raw.topics }, draft);
			if (!validated.ok) return Response.json({ error: validated.error }, { status: 400 });

			let existingTopicTitles: string[] | undefined;
			if (draft.targetGroupId) {
				const groupCheck = validateTargetGroup(draft.targetGroupId);
				if (!groupCheck.ok) return groupCheck.response;
				existingTopicTitles = groupCheck.existingTopicTitles;
			}

			try {
				const refined = await refineTopics({
					engine: engineCheck.engine,
					documents: draft.documents,
					maxTopics: engineCheck.maxTopics,
					existingTopicTitles,
					current: { subject: validated.subject, topics: validated.topics as readonly TopicDraft[] },
					instruction,
					abortSignal: signal,
				});
				if (hasTopicSplitCommit(draft.draftId)) {
					return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
				}
				if (signal.aborted || req.signal.aborted) {
					return Response.json({ error: "Refinement cancelled." }, { status: 499 });
				}
				const responseDraft: SplitDraft = {
					draftId: draft.draftId,
					subject: refined.subject,
					topics: refined.topics,
					documents: toPublicDraftDocuments(draft.documents),
				};
				return Response.json({ draft: responseDraft });
			} catch (error) {
				if (hasTopicSplitCommit(draft.draftId)) {
					return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
				}
				if (isAbortError(error, signal) || req.signal.aborted) {
					return Response.json({ error: "Refinement cancelled." }, { status: 499 });
				}
				return Response.json({ error: error instanceof Error ? error.message : "Could not refine topics." }, { status: 500 });
			}
		});

		if (!leased.ok) {
			if (leased.reason === "committed") {
				return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
			}
			return Response.json({ error: "Draft not found or expired." }, { status: 404 });
		}
		return leased.value;
	} finally {
		release();
	}
}

export async function handleTopicSplitCancel(draftId: string): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });

	try {
		if (!isValidDraftId(draftId)) {
			return Response.json({ error: "Invalid draftId." }, { status: 400 });
		}
		const result = cancelTopicSplitDraft(draftId);
		if (!result.ok) {
			return Response.json({ error: "This draft has already been committed." }, { status: 409 });
		}
		return Response.json({ ok: true, cancelled: result.cancelled, deferred: result.deferred });
	} finally {
		release();
	}
}

export async function handleTopicSplitCommit(req: Request, deps?: TopicSplitCommitDeps): Promise<Response> {
	const release = tryEnterAdmittedWrite();
	if (!release) return assertNotRestoring() ?? Response.json({ error: "Restore from sync is in progress" }, { status: 409 });

	try {
		const raw = await req.json().catch(() => null) as {
			draftId?: unknown;
			subject?: unknown;
			topics?: unknown;
			styleId?: unknown;
		} | null;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
			return Response.json({ error: "Invalid JSON body.", code: "invalid_request" }, { status: 400 });
		}

		const result = await commitTopicSplit(raw, deps);
		if (!result.ok) {
			return Response.json({ error: result.error, code: result.code }, { status: result.status });
		}
		return Response.json({
			groupId: result.groupId,
			firstChatId: result.firstChatId,
			chatIds: result.chatIds,
		});
	} finally {
		release();
	}
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

export async function handleTopicSplitMeasure(req: Request): Promise<Response> {
	if (req.signal.aborted) {
		return Response.json({ error: "Measurement cancelled." }, { status: 499 });
	}
	if (!(req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
		return Response.json({ error: "Expected multipart/form-data request." }, { status: 400 });
	}
	let form: FormData;
	try {
		form = await readBoundedForm(req, MAX_IMPORT_BODY_BYTES);
	} catch (error) {
		if (isAbortError(error, req.signal)) {
			return Response.json({ error: "Measurement cancelled." }, { status: 499 });
		}
		const oversized = error instanceof FormBodyLimitError;
		return Response.json(
			{ error: oversized ? "Session documents are too large." : "Could not read files." },
			{ status: oversized ? 413 : 400 },
		);
	}
	const files = form.getAll("files").filter((file): file is File => file instanceof File);
	if (files.reduce((total, file) => total + file.size, 0) > MAX_IMPORT_BYTES) {
		return Response.json({ error: "Session documents are too large. Max 25 MB in total." }, { status: 413 });
	}
	try {
		const documents: Array<{ name: string; pages?: number; lines?: number; nonblankLines?: number }> = [];
		for (const file of files) {
			req.signal.throwIfAborted();
			const bytes = new Uint8Array(await file.arrayBuffer());
			req.signal.throwIfAborted();
			const isPdf = PDF_MAGIC.every((byte, idx) => bytes[idx] === byte) || /\.pdf$/i.test(file.name);
			if (isPdf) {
				let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
				try {
					opened = await openPdfBytes(bytes, req.signal);
					const pages = opened.doc.numPages;
					documents.push(Number.isInteger(pages) && pages > 0 ? { name: file.name, pages } : { name: file.name });
				} catch (error) {
					if (isAbortError(error, req.signal)) {
						return Response.json({ error: "Measurement cancelled." }, { status: 499 });
					}
					documents.push({ name: file.name });
				} finally {
					await opened?.task.destroy().catch(() => {});
				}
				continue;
			}
			const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
			const counts = countLines(text);
			documents.push({ name: file.name, lines: counts.lines, nonblankLines: counts.nonblankLines });
		}
		if (req.signal.aborted) {
			return Response.json({ error: "Measurement cancelled." }, { status: 499 });
		}
		return Response.json({ documents });
	} catch (error) {
		if (isAbortError(error, req.signal)) {
			return Response.json({ error: "Measurement cancelled." }, { status: 499 });
		}
		throw error;
	}
}
