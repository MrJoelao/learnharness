import { plannerUsageRecorder } from "./topic-planner-usage.ts";
import { mapInBatches } from "../core/map-in-batches.ts";
/**
 * HTTP handlers for topic-split v3 `/plan`, `/refine`, and draft cancel.
 * Kept in `src/server/` so routes stay thin and tests can inject a faux
 * `strong`-slot engine without hitting real providers.
 */

import { Value } from "typebox/value";
import { MAX_IMPORT_BODY_BYTES, MAX_IMPORT_BYTES } from "../../lib/notes-import-limits.ts";
import { planChatContextSchema, planChatModelSchema } from "../core/contracts/topic-split.ts";
import { datasetGeneration, tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { effectiveMaxTopics, modelsNotConfigured, providerKeyMissing } from "../core/settings.ts";
import { resolveConversationSpec, resolveSettings, type EffectiveModelSpec } from "../core/settings-resolution.ts";
import { countLines, supportsTopicPlanner, type SplitDraft } from "../core/topic-split.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { sanitizeDiagnostic } from "../core/turn-error.ts";
import { openPdfBytes } from "../agent/subagents/pdf-ops.ts";
import { converseAboutTopicPlan, loadTopicDocuments, planTopics, refineTopics } from "../agent/subagents/topic-planner.ts";
import { readSettings as readSettingsRecord } from "../store/settings.ts";
import { providerKeyPresent } from "./keys.ts";
import { readBoundedActionJson } from "./directory.ts";
import { FormBodyLimitError, readBoundedForm } from "./notes-file.ts";
import { stores } from "./stores.ts";
import { assertNotRestoring } from "./sync/active-work.ts";
import { listEffectiveBuiltinStyles } from "./teaching-styles.ts";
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
const MAX_TOPIC_SPLIT_JSON_BYTES = 4 * 1024 * 1024;

class TopicSplitJsonError extends Error {}

async function readBoundedTopicSplitJson(req: Request): Promise<{ ok: true; value: unknown } | { ok: false; status: 400 | 413; error: string }> {
	try {
		return { ok: true, value: await readBoundedActionJson(req, "Topic split", TopicSplitJsonError, MAX_TOPIC_SPLIT_JSON_BYTES) };
	} catch (error) {
		if (error instanceof TopicSplitJsonError && error.message.endsWith("too large.")) {
			return { ok: false, status: 413, error: error.message };
		}
		return { ok: false, status: 400, error: "Invalid JSON body." };
	}
}

export interface TopicSplitRouteDeps {
	/** Off-network test seam for the `strong` slot engine. */
	engine?: PiEngine;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return error instanceof Error && error.name === "AbortError";
}

interface PlannerHttpError {
	status: number;
	code: string;
	error: string;
	upstreamStatus?: number;
}

const MAX_JSON_UNWRAP_DEPTH = 4;
const QUOTA_SIGNAL_RE = /RESOURCE_EXHAUSTED|insufficient_quota|\bquota\b|usage limit|billing|credit balance|exceeded your current/i;
const RATE_LIMIT_SIGNAL_RE = /\b429\b|\b529\b|rate[ _-]?limit|too many requests|overloaded|throttl/i;
const AUTH_SIGNAL_RE = /unauthori[sz]ed|forbidden|invalid[ _-]?(?:x-)?api[ _-]?key|incorrect api key|authenticat|authori[sz]ation|invalid_grant|expired token|permission is missing|api_key_invalid/i;
const OVERSIZED_SIGNAL_RE = /\b413\b|payload too large|request too large|entity too large|body too large|request_too_large|context[ _-]?length|maximum context|too many tokens|exceeded the size limit/i;
const NETWORK_SIGNAL_RE = /\beconn|\benotfound|\betimedout|\beai_again|fetch failed|network|socket|timed? ?out|unreachable|disconnect|bad gateway|service unavailable|gateway timeout|connection (?:is )?(?:closed|reset|refused)/i;
const MODEL_UNAVAILABLE_RE = /model.*not found|unknown model|\bnot_found\b|model.*unavailable/i;

function numericStatus(value: unknown): number | undefined {
	if (typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 599) return value;
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (/^[1-5]\d\d$/.test(trimmed)) return Number(trimmed);
	}
	return undefined;
}

function collectEmbeddedSignals(value: unknown, signals: string[], statuses: number[], depth: number): void {
	if (depth > MAX_JSON_UNWRAP_DEPTH || value === null || value === undefined) return;
	if (typeof value === "number") {
		const status = numericStatus(value);
		if (status !== undefined) statuses.push(status);
		return;
	}
	if (typeof value === "string") {
		const trimmed = value.trim();
		if (!trimmed) return;
		const parsedStatus = numericStatus(trimmed);
		if (parsedStatus !== undefined) {
			statuses.push(parsedStatus);
			return;
		}
		if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
			try {
				collectEmbeddedSignals(JSON.parse(trimmed), signals, statuses, depth + 1);
				return;
			} catch {
				// Fall through to regex extraction below.
			}
		}
		const jsonStart = trimmed.search(/\{|\[\s*["{]/);
		if (jsonStart >= 0) {
			if (jsonStart > 0) signals.push(trimmed.slice(0, jsonStart));
			const candidate = trimmed.slice(jsonStart);
			try {
				collectEmbeddedSignals(JSON.parse(candidate), signals, statuses, depth + 1);
				return;
			} catch {
				const structured = [...candidate.matchAll(/"(?:code|type|status|reason|message)"\s*:\s*("([^"]{0,400})"|(\d{3}))/g)];
				for (const match of structured) {
					if (match[3]) {
						const codeStatus = numericStatus(match[3]);
						if (codeStatus !== undefined) statuses.push(codeStatus);
					} else if (match[2]) {
						signals.push(match[2]);
					}
				}
				return;
			}
		}
		signals.push(trimmed);
		return;
	}
	if (Array.isArray(value)) {
		for (const item of value) collectEmbeddedSignals(item, signals, statuses, depth + 1);
		return;
	}
	if (typeof value === "object") {
		const record = value as Record<string, unknown>;
		for (const key of ["status", "statusCode", "code", "type", "reason", "message", "error"]) {
			if (key in record) collectEmbeddedSignals(record[key], signals, statuses, depth + 1);
		}
	}
}

function classifyPlannerError(error: unknown, operation: "plan" | "refine"): PlannerHttpError {
	const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : "";
	const signals: string[] = [];
	const statuses: number[] = [];

	if (error && typeof error === "object") {
		const rec = error as Record<string, unknown>;
		for (const key of ["status", "statusCode", "code", "type", "reason"]) {
			const val = rec[key];
			if (typeof val === "number") {
				const s = numericStatus(val);
				if (s !== undefined) statuses.push(s);
			} else if (typeof val === "string") {
				signals.push(val);
			}
		}
		if ("cause" in rec && rec.cause !== undefined) {
			collectEmbeddedSignals(rec.cause, signals, statuses, 1);
		}
	}
	collectEmbeddedSignals(rawMessage, signals, statuses, 0);

	const statusFromHead = /^\s*(?:\w*error:?\s*)?(?:http\s*)?([1-5]\d\d)\b/i.exec(rawMessage)?.[1]
		?? /\b(?:status|code|http)\D{0,4}([1-5]\d\d)\b/i.exec(rawMessage)?.[1];
	if (statusFromHead) statuses.push(Number(statusFromHead));

	const combined = signals.join(" ");
	const hasStatus = (code: number) => statuses.includes(code);
	const upstreamStatus = statuses[0];

	if (hasStatus(413) || OVERSIZED_SIGNAL_RE.test(combined)) {
		return {
			status: 413,
			code: "payload_too_large",
			error: "The attached documents exceed the model's limit. Try fewer or smaller files.",
			upstreamStatus,
		};
	}
	if (hasStatus(429) || hasStatus(529) || QUOTA_SIGNAL_RE.test(combined) || RATE_LIMIT_SIGNAL_RE.test(combined)) {
		if (QUOTA_SIGNAL_RE.test(combined)) {
			return {
				status: 429,
				code: "quota_exceeded",
				error: "Model quota or rate limit reached. Retry later or switch to another model in Settings.",
				upstreamStatus,
			};
		}
		return {
			status: 429,
			code: "rate_limited",
			error: "Model rate limit reached. Wait a moment and retry, or switch to another model in Settings.",
			upstreamStatus,
		};
	}
	if (hasStatus(401) || hasStatus(403) || AUTH_SIGNAL_RE.test(combined)) {
		return {
			status: 502,
			code: "provider_auth",
			error: "The AI provider rejected your credentials. Check your provider settings and retry.",
			upstreamStatus,
		};
	}
	if (hasStatus(404) || MODEL_UNAVAILABLE_RE.test(combined)) {
		return {
			status: 503,
			code: "model_unavailable",
			error: "The selected model is unavailable. Switch to another model in Settings and retry.",
			upstreamStatus,
		};
	}
	if (hasStatus(502) || hasStatus(503) || hasStatus(504) || NETWORK_SIGNAL_RE.test(combined)) {
		return {
			status: 503,
			code: "provider_unreachable",
			error: "Could not reach the AI model. Check your connection and retry.",
			upstreamStatus,
		};
	}
	return {
		status: 500,
		code: operation === "plan" ? "plan_failed" : "refine_failed",
		error: operation === "plan"
			? "Could not plan topics. Please retry or switch to another model in Settings."
			: "Could not refine topics. Please retry or switch to another model in Settings.",
		upstreamStatus,
	};
}

export function formatAndLogPlannerError(
	error: unknown,
	operation: "plan" | "refine",
	meta: { provider?: string; model?: string; draftId?: string },
): Response {
	const classified = classifyPlannerError(error, operation);
	const rawMessage = error instanceof Error ? error.message : typeof error === "string" ? error : "";
	const detail = sanitizeDiagnostic(rawMessage);
	console.error(`[topic-split] ${operation} failed`, {
		draftId: meta.draftId,
		provider: meta.provider,
		model: meta.model,
		status: classified.status,
		code: classified.code,
		...(classified.upstreamStatus !== undefined ? { upstreamStatus: classified.upstreamStatus } : {}),
		...(detail !== undefined ? { detail } : {}),
	});
	return Response.json({ error: classified.error, code: classified.code }, { status: classified.status });
}

export function resolvePlannerEngine(deps?: TopicSplitRouteDeps, model?: EffectiveModelSpec): { ok: true; engine: PiEngine; maxTopics: number; provider?: string; model?: string } | { ok: false; response: Response } {
	const rawSettings = readSettingsRecord();
	const maxTopics = effectiveMaxTopics(rawSettings ?? undefined);
	const resolved = resolveSettings(rawSettings);
	const spec = model ?? resolveConversationSpec(undefined, resolved.models.strong);
	if (spec && !supportsTopicPlanner(spec.provider)) {
		return {
			ok: false,
			response: Response.json({ error: "Antigravity models are unavailable for topic planning. Choose another model and try again.", code: "model_unavailable" }, { status: 503 }),
		};
	}
	if (deps?.engine) return { ok: true, engine: deps.engine, maxTopics };
	if (!spec) {
		return { ok: false, response: Response.json(modelsNotConfigured(["strong"]), { status: 503 }) };
	}
	if (!providerKeyPresent(spec.provider)) {
		return { ok: false, response: Response.json(providerKeyMissing(spec.provider, ["strong"]), { status: 503 }) };
	}
	try {
		const engine = piEngineForSpec(spec, false, undefined, () => readSettingsRecord()?.models?.strong?.cacheRetention);
		return { ok: true, engine, maxTopics, provider: spec.provider, model: spec.id };
	} catch {
		return {
			ok: false,
			response: Response.json({ error: "The configured model is unavailable. Choose another model and try again.", code: "model_unavailable" }, { status: 503 }),
		};
	}
}

function validateTargetGroup(targetGroupId: string): { ok: true; groupId: string; existingTopicTitles: string[]; courseInstructions?: string } | { ok: false; response: Response } {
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
	return {
		ok: true,
		groupId: targetGroupId,
		existingTopicTitles: folder.course?.lessons.map((lesson) => lesson.title) ?? chats.map((chat) => chat.title),
		courseInstructions: folder.course?.instructions,
	};
}

export async function handleTopicSplitPlan(req: Request, deps?: TopicSplitRouteDeps): Promise<Response> {
	const restoring = assertNotRestoring();
	if (restoring) return restoring;
	const generation = datasetGeneration();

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
	let courseInstructions: string | undefined;
	if (targetGroupId) {
		const groupCheck = validateTargetGroup(targetGroupId);
		if (!groupCheck.ok) return groupCheck.response;
		existingTopicTitles = groupCheck.existingTopicTitles;
		courseInstructions = groupCheck.courseInstructions;
	}

	if (generation !== datasetGeneration()) return Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	const staged = await createTopicSplitDraft(files, { targetGroupId });
	if (generation !== datasetGeneration() || assertNotRestoring()) return Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	if (!staged.ok) return Response.json({ error: staged.error }, { status: 400 });

	const cancelDraft = () => {
		const release = generation === datasetGeneration() ? tryEnterAdmittedWrite() : null;
		if (!release) return;
		try { cancelTopicSplitDraft(staged.draft.draftId); } finally { release(); }
	};
	const leased = await withDraftLease(staged.draft.draftId, req.signal, async (draft, signal) => {
		try {
			const plan = await planTopics({
				engine: engineCheck.engine,
				documents: draft.documents,
				maxTopics: engineCheck.maxTopics,
				onUsage: plannerUsageRecorder(engineCheck.engine.model, "plan", generation),
				instructions: [courseInstructions, instructions].filter(Boolean).join("\n"),
				existingTopicTitles,
				abortSignal: signal,
			});
			signal.throwIfAborted();
			if (generation !== datasetGeneration()) return Response.json({ error: "Planning cancelled." }, { status: 499 });
			const responseDraft: SplitDraft = {
				draftId: draft.draftId,
				subject: plan.subject,
				topics: plan.topics,
				documents: toPublicDraftDocuments(draft.documents),
			};
			return Response.json({ draft: responseDraft });
		} catch (error) {
			const aborted = isAbortError(error, signal);
			cancelDraft();
			if (aborted) {
				return Response.json({ error: "Planning cancelled." }, { status: 499 });
			}
			return formatAndLogPlannerError(error, "plan", {
				draftId: draft.draftId,
				provider: engineCheck.provider,
				model: engineCheck.model,
			});
		}
	});

	if (!leased.ok) {
		cancelDraft();
		return Response.json({ error: "Draft is no longer available." }, { status: 409 });
	}
	return leased.value;
}

export async function handleTopicSplitRefine(req: Request, deps?: TopicSplitRouteDeps): Promise<Response> {
	const restoring = assertNotRestoring();
	if (restoring) return restoring;
	const generation = datasetGeneration();

	const parsedBody = await readBoundedTopicSplitJson(req);
	if (!parsedBody.ok) {
		return Response.json({ error: parsedBody.error }, { status: parsedBody.status });
	}
	const raw = parsedBody.value as {
		draftId?: unknown;
		subject?: unknown;
		topics?: unknown;
		instruction?: unknown;
		conversation?: unknown;
		model?: unknown;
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
	const conversation = raw.conversation;
	if (conversation !== undefined && !Value.Check(planChatContextSchema, conversation)) {
		return Response.json({ error: "Invalid plan chat context." }, { status: 400 });
	}

	const model = raw.model;
	if (model !== undefined && !Value.Check(planChatModelSchema, model)) {
		return Response.json({ error: "Invalid plan chat model." }, { status: 400 });
	}

	const engineCheck = resolvePlannerEngine(deps, model);
	if (!engineCheck.ok) return engineCheck.response;

	if (generation !== datasetGeneration()) return Response.json({ error: "Restore from sync is in progress" }, { status: 409 });
	const restored = assertNotRestoring();
	if (restored) return restored;
	const leased = await withDraftLease(raw.draftId, req.signal, async (draft, signal) => {
		const documents = await loadTopicDocuments(draft.documents);
		if (hasTopicSplitCommit(draft.draftId)) {
			return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
		}
		if (signal.aborted) return Response.json({ error: "Refinement cancelled." }, { status: 499 });
		const validated = validateDraftTopics({ subject: raw.subject, topics: raw.topics }, documents);
		if (!validated.ok) return Response.json({ error: validated.error }, { status: 400 });

		let existingTopicTitles: string[] | undefined;
		if (draft.targetGroupId) {
			const groupCheck = validateTargetGroup(draft.targetGroupId);
			if (!groupCheck.ok) return groupCheck.response;
			existingTopicTitles = groupCheck.existingTopicTitles;
		}

		try {
			const options = {
				engine: engineCheck.engine,
				documents: draft.documents,
				loadedDocuments: documents,
				maxTopics: engineCheck.maxTopics,
				onUsage: plannerUsageRecorder(engineCheck.engine.model, "refine", generation),
				existingTopicTitles,
				current: { subject: validated.subject, topics: validated.topics },
				instruction,
				abortSignal: signal,
			};
			const chatReply = conversation && await converseAboutTopicPlan({
				...options,
				conversation,
				styles: [...listEffectiveBuiltinStyles().active, ...stores.teachingStyleStore.listStyles().styles]
					.map(({ id, name, description }) => ({ id, name, description })),
			});
			const refined = chatReply ? chatReply.plan : await refineTopics(options);
			if (hasTopicSplitCommit(draft.draftId)) {
				return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
			}
			if (signal.aborted || req.signal.aborted || generation !== datasetGeneration()) {
				return Response.json({ error: "Refinement cancelled." }, { status: 499 });
			}
			const responseDraft: SplitDraft | undefined = refined && {
				draftId: draft.draftId,
				subject: refined.subject,
				topics: refined.topics,
				documents: toPublicDraftDocuments(draft.documents),
			};
			return Response.json(chatReply
				? { reply: chatReply.reply, draft: responseDraft, styleId: chatReply.styleId }
				: { draft: responseDraft });
		} catch (error) {
			if (hasTopicSplitCommit(draft.draftId)) {
				return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
			}
			if (isAbortError(error, signal) || req.signal.aborted) {
				return Response.json({ error: "Refinement cancelled." }, { status: 499 });
			}
			return formatAndLogPlannerError(error, "refine", {
				draftId: draft.draftId,
				provider: engineCheck.provider,
				model: engineCheck.model,
			});
		}
	});

	if (!leased.ok) {
		if (leased.reason === "committed") {
			return Response.json({ error: "This draft has already been committed.", code: "commit_conflict" }, { status: 409 });
		}
		return Response.json({ error: "Draft not found or expired." }, { status: 404 });
	}
	return leased.value;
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
		const parsedBody = await readBoundedTopicSplitJson(req);
		if (!parsedBody.ok) {
			return Response.json({ error: parsedBody.error, code: "invalid_request" }, { status: parsedBody.status });
		}
		const raw = parsedBody.value as {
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
		const documents = await mapInBatches(files, 2, async (file) => {
			req.signal.throwIfAborted();
			const bytes = new Uint8Array(await file.arrayBuffer());
			req.signal.throwIfAborted();
			const isPdf = PDF_MAGIC.every((byte, idx) => bytes[idx] === byte) || /\.pdf$/i.test(file.name);
			if (isPdf) {
				let opened: Awaited<ReturnType<typeof openPdfBytes>> | undefined;
				try {
					opened = await openPdfBytes(bytes, req.signal);
					const pages = opened.doc.numPages;
					return Number.isInteger(pages) && pages > 0 ? { name: file.name, pages } : { name: file.name };
				} catch (error) {
					if (isAbortError(error, req.signal)) throw error;
					return { name: file.name };
				} finally {
					await opened?.task.destroy().catch(() => {});
				}
			}
			const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
			const counts = countLines(text);
			return { name: file.name, ...counts };
		});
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
