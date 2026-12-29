import type { AgentBuildOptions, TeachingAgent } from "../agent/teacher-agent.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { createJobRunner } from "../agent/subagents/runner.ts";
import { runWidgetBuilder } from "../agent/subagents/widget-builder.ts";
import { getHeadless } from "../agent/subagents/headless.ts";
import { createWidgetService, type WidgetService } from "./widgets.ts";
import { createExtractionPipeline } from "../agent/subagents/extraction.ts";
import type { ModelRole } from "../../config.ts";
import { tryEnterAdmittedWrite } from "../core/restore-gate.ts";
import { deliverJobResult, setJobRespawn, setTurnRunner } from "./jobs.ts";
import { setFileAccessPolicy } from "../agent/tools/file-access.ts";
import { fileAccessPolicy } from "./file-access.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { reconcileMemoryForGraph } from "./memory.ts";
import { searchProvider } from "./search.ts";
import { providerKeyPresent } from "./keys.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { providerKeyMissing as providerKeyMissingEnvelope, ROLE_SLOT } from "../core/settings.ts";
import { sideChats, type SideChatService } from "./side-chat.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { ChatInputError, parseChatInput, type TurnInput } from "../core/input-events.ts";
import { retentionForSlot } from "./chat-handler/context.ts";
import { runChatTurn } from "./chat-handler/turn.ts";

export { systemPromptFor } from "./chat-handler/context.ts";

/**
 * One chat turn over the server-owned native record. Framework-free (plain
 * Request/Response) so tests can drive it directly with a scripted faux
 * engine — the Next route handler in app/api/chat is a one-line wrapper.
 *
 * THE INPUT-EVENTS CONTRACT (Wave B, owner ruling 2026-09-26): POST /api/chat
 * carries {chatId, input} — one explicit event (text / answer / verdict /
 * continue), never a client transcript. The server owns the record; this
 * module is the TURN COMPOSITION ROOT: it turns the event into native
 * record appends (core/input-events.ts), builds the agent from the record
 * (the record IS the agent state — state.messages = record.messages,
 * continue()), and runs the turn as a background object (pi/ui-stream.ts).
 * Wake-pipeline steers ride the same composition (TurnInput's steer kind).
 *
 * THE SAME COMPOSITION serves both entry points: client requests and the
 * wake pipeline's server-side steers (src/server/jobs.ts) — one code path
 * for write-ahead persistence, turn liveness, and the turn services.
 */

const jobRunner = createJobRunner({
	chatStore: stores.chatStore,
	jobStore: stores.jobStore,
	deliver: deliverJobResult,
	// BYOK (owner, 2026-09-22): job engines resolve the chain — role
	// override → slot → NOTHING — read FRESH per job (a settings PUT
	// between dispatch and spawn lands); an empty chain flows through as
	// undefined and the runner refuses the spawn honestly.
	engineFor: (role) =>
		resolveEngine(role),
	prepareEngine: (role) => resolveStageProvider(role) === ANTIGRAVITY_PROVIDER
		? refreshConnectionCatalog(ANTIGRAVITY_PROVIDER) : undefined,
	// Key-presence gate (provider-key interlude, 2026-09-25): the runner
	// reads the resolved engine's provider and asks THIS check (the agent
	// layer may not read the key store); a missing key refuses the spawn
	// with the 503-envelope family instead of dying mid-run.
	providerKeyMissing: (provider, tier) =>
		providerKeyPresent(provider) ? null : providerKeyMissingEnvelope(provider, [tier]),
	// Search port wave (2026-09-20): the researcher's web_search runs on the
	// injected port — resolved FRESH per job (key rotations land immediately).
	// null = honestly unavailable; the dispatch-level drop (below) uses the
	// same signal so keyless servers never see the research tool at all.
	searchProvider,
});
/** The app's ONE extraction pipeline instance — both front doors share it:
 *  quiz-triggered session runs (turn-service) and notes imports
 *  (/api/graph/import) hit the same single-flight registry. */
export const extraction = createExtractionPipeline({
	...stores,
	onMerged: () => {
		try { reconcileMemoryForGraph(); } catch (err) { console.error("[memory] reconcile failed:", err); }
	},
	getChunkTokens: () => effectiveSettings().graph.extractionChunkTokens,
	stageProvider: (role) => resolveStageProvider(role),
	prepareStages: () => {
		const providers = [resolveStageProvider("extractor"), resolveStageProvider("auditor")];
		// Do not contact a catalog when one stage has no configured model.
		if (providers.some((provider) => !provider)) return undefined;
		const chatGPT = providers.includes("chatgpt");
		const native = providers.find((provider) => provider !== "chatgpt" && isSubscriptionProvider(provider));
		const antigravity = providers.includes(ANTIGRAVITY_PROVIDER);
		if (!chatGPT && !native && !antigravity) return undefined;
		// Native subscription IDs share one snapshot transport. Refresh only
		// the selected transports; AGY has its own on-demand local discovery.
		return Promise.all([
			...(chatGPT ? [refreshConnectionCatalog("chatgpt")] : []),
			...(native ? [refreshConnectionCatalog(native)] : []),
			...(antigravity ? [refreshConnectionCatalog(ANTIGRAVITY_PROVIDER)] : []),
		]).then(() => undefined);
	},
	// BYOK (owner, 2026-09-22): the extraction stages resolve the chain —
	// role override → slot → NOTHING — read FRESH per stage call; an empty
	// chain flows through as undefined and the pipeline refuses the run
	// with the typed ModelsNotConfiguredError. Direct test values still win.
	engineFor: (role) =>
		resolveEngine(role),
	// Key-presence gate (provider-key interlude, 2026-09-25): same check
	// the job runner gets — a stage engine whose provider key is gone
	// refuses BEFORE any batch runs (the typed throw), never mid-run.
	providerKeyMissing: (provider, tier) =>
		providerKeyPresent(provider) ? null : providerKeyMissingEnvelope(provider, [tier]),
});


// Wake-pipeline wiring (contracts.ts "THE ASYNC PROTOCOL" §4): the pipeline
// delivers its steers through THIS composition root (one event: the steer
// marker, appended natively under the turn claim), and crash recovery
// re-spawns orphaned sub-agent loops through THIS runner.
setTurnRunner(async (chatId, input) => {
	const res = await handleChatInput(chatId, input);
	// Drive the stream to completion server-side — nobody else will read it,
	// and onFinish (persist, extraction, endTurn) only runs when it drains.
	await res.arrayBuffer().catch(() => undefined);
	return res.status;
});
/** The settings-resolved engine for one role — BYOK (owner, 2026-09-22):
 *  the chain (role override → slot → NOTHING) may end empty, and undefined
 *  flows through to the per-need refusal gates (runner/extraction), read
 *  FRESH so a settings PUT between dispatch and spawn lands. */
function resolveStageProvider(role: ModelRole): string | undefined {
	return resolveRoleSpec(role, stores.settingsStore.readSettings())?.provider;
}

function resolveEngine(role: ModelRole): PiEngine | undefined {
	const spec = resolveRoleSpec(role, stores.settingsStore.readSettings());
	return spec ? piEngineForSpec(spec, true, undefined, retentionForSlot(ROLE_SLOT[role])) : undefined;
}

/** The inline-widget builder service — a globalThis singleton so every
 *  route entry shares its in-flight builds (turn-liveness precedent). */
export const widgets: WidgetService = ((globalThis as typeof globalThis & { __lhWidgets?: WidgetService }).__lhWidgets ??= createWidgetService({
	chatStore: stores.chatStore,
	warmUp: () => getHeadless().warmUp?.(),
	build: async (chatId, input, abortSignal, onPreview) => {
		const engine = resolveEngine("widgetBuilder");
		if (!engine) return { ok: false, error: "No model is configured for the widget builder (Settings → Models)." };
		if (!providerKeyPresent(engine.model.provider)) return { ok: false, error: `The ${engine.model.provider} API key for the widget builder is missing.` };
		return runWidgetBuilder(input, { engine, chatId, abortSignal, onPreview });
	},
}));

setJobRespawn((jobId) => void jobRunner.runJob(jobId));
// The learner-filesystem policy (file-access wave): every tool registry is
// built in this composition root, so the seam is installed here — the
// tools read it fresh per call (allowed folders + the app's private paths).
setFileAccessPolicy(fileAccessPolicy);

/** The route-facing entry: parse {chatId, input} and run one turn. */
export async function handleChatRequest(
	req: Request,
	buildAgent?: (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent,
	sideContext: Pick<SideChatService, "snapshot"> = sideChats,
): Promise<Response> {
	let body: { chatId?: unknown; input?: unknown } | null;
	try {
		body = await req.json();
	} catch {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	if (body === null) return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	const chatId = typeof body.chatId === "string" ? body.chatId : "";
	if (!chatId) return Response.json({ error: "Unknown chat" }, { status: 404 });
	let input: TurnInput;
	try {
		input = parseChatInput(body.input);
	} catch (err) {
		if (err instanceof ChatInputError) {
			return Response.json({ error: err.message }, { status: 400 });
		}
		throw err;
	}
	return handleChatInput(chatId, input, buildAgent, sideContext);
}

/**
 * The turn composition: one input event → native record appends → one
 * agent turn as a background object. Also the wake pipeline's entry
 * (TurnInput's steer kind appends the marker under the same claim).
 */
export function handleChatInput(
	chatId: string,
	input: TurnInput,
	buildAgent?: (opts: AgentBuildOptions & { teaching: boolean }) => TeachingAgent,
	sideContext: Pick<SideChatService, "snapshot"> = sideChats,
): Promise<Response> {
	const releaseWrite = tryEnterAdmittedWrite();
	if (!releaseWrite) {
		return Promise.resolve(Response.json({ error: "Restore in progress" }, { status: 409 }));
	}
	// runChatTurn releases the write admission in the continuation that
	// decides the response (no wrapper await delays it).
	return runChatTurn({ chatId, input, buildAgent, sideContext, deps: { jobRunner, widgets, extraction } }, releaseWrite);
}
