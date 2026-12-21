import type { AuditVerdicts, SessionFindings } from "../../../core/contracts.ts";
import { getGraph, type EmissionStats } from "../../../core/graph.ts";
import { emit } from "../../../core/events.ts";
import { settleGraphLayout } from "../../../core/layout-settle.ts";
import { isRestoreBlocked } from "../../../core/restore-gate.ts";
import { resolveSettings } from "../../../core/settings-resolution.ts";
import { prepareAuditorReview } from "../../tools/graph.ts";
import { runTopicAssign } from "../topic-assign.ts";
import { jobSignal, recordStep, setPhase, stageEngine, type JobSource, type PipelineContext } from "./context.ts";
import { callUsage } from "./usage.ts";
import { withAuditLock } from "./jobs.ts";
import { runAuditor, runNotesExtractor, runSessionExtractor, type ExtractorRun, type StepReporter } from "./stages.ts";
import { sourceDigest } from "./views.ts";

/** Which front door the extractor runs for; the chat door also carries the
 *  anchor boundary (the current batch's teacher-prose message ids). */
export type ExtractSource =
	| { door: "chat"; view: string; batchIds: ReadonlySet<string> }
	| { door: "notes"; view: string };

const DOOR_LOG = {
	chat: { who: "extractor", unit: "markdown" },
	notes: { who: "notes extractor", unit: "source" },
} as const;

const stepReporter =
	(ctx: PipelineContext, jobKey: string, stage: "extractor" | "auditor"): StepReporter =>
	(usage, model, step, finishReason, tools) => {
		recordStep(ctx, jobKey, stage, callUsage(usage), model);
		console.info(`[extraction] ${stage} step ${step}: ${finishReason}, tools: ${tools}`);
	};

/** THE DIGEST (owner, 2026-09-30 evening): the extractor continues a
 *  partly-extracted source — it sees everything this source has already
 *  yielded (propositions + chains, ids verbatim) and builds on it.
 *  Serialized batches make this read the post-merge graph of every earlier
 *  batch (cross-source runs stay parallel — the digest is source-scoped). */
export async function extract(
	ctx: PipelineContext,
	jobKey: string,
	sourceId: string,
	source: ExtractSource,
): Promise<SessionFindings> {
	const signal = jobSignal(ctx, jobKey);
	signal?.throwIfAborted(); // an abort during a sync gap ends the job here
	const graph = getGraph(ctx.deps.graphStore);
	const digest = sourceDigest(graph, sourceId);
	const prompt = digest === "" ? source.view : `${digest}\n\n${source.view}`;
	const { who, unit } = DOOR_LOG[source.door];
	console.info(
		`[extraction ${jobKey}] ${who} starting (${source.view.split("\n").length} ${unit} lines` +
			`${digest === "" ? "" : `, digest ${digest.split("\n").length} lines`})`,
	);
	const t0 = performance.now();
	const run: ExtractorRun = {
		engine: stageEngine(ctx, "extractor", ctx.deps.extractor),
		sourceId,
		prompt,
		existingIds: new Set(graph.nodes.map((n) => n.id)),
		signal,
		onStep: stepReporter(ctx, jobKey, "extractor"),
	};
	const findings =
		source.door === "chat"
			? await runSessionExtractor({ ...run, batchIds: source.batchIds })
			: await runNotesExtractor(run);
	console.info(`[extraction ${jobKey}] ${who} done in ${Math.round(performance.now() - t0)}ms`);
	return findings;
}

/** The auditor NEVER sees the source (owner 2026-09-27): findings JSON +
 *  an initial ranked candidate batch. The proposition projection omits
 *  messageId (2026-10-13): the auditor is IDENTITY-only and never sees the
 *  passages, so anchors add cognitive load, not signal. */
function auditPrompt(findings: SessionFindings, initialCandidates: object): string {
	const propositions = findings.propositions.map((p) => ({
		id: p.id,
		name: p.name,
		statement: p.statement,
		aliases: p.aliases,
	}));
	return (
		`Review these proposed findings against the supplied existing records. matches points from finding ids to candidateIds; candidates contains those records:\n\n` +
		`${JSON.stringify({ propositions, ...initialCandidates }, null, 2)}`
	);
}

async function audit(ctx: PipelineContext, jobKey: string, sourceId: string, findings: SessionFindings): Promise<AuditVerdicts> {
	const { chatStore, graphStore } = ctx.deps;
	const signal = jobSignal(ctx, jobKey);
	signal?.throwIfAborted(); // an abort during the extract→audit gap ends here
	const graph = getGraph(graphStore);
	console.info(
		`[extraction ${jobKey}] auditor starting (${findings.propositions.length} propositions, ` +
			`${graph.nodes.length} graph nodes)`,
	);
	const t0 = performance.now();
	const review = prepareAuditorReview({ chatStore, graphStore }, findings.propositions);
	const auditResult = await runAuditor({
		engine: stageEngine(ctx, "auditor", ctx.deps.auditor),
		sourceId,
		prompt: auditPrompt(findings, review.initialCandidates),
		signal,
		onStep: stepReporter(ctx, jobKey, "auditor"),
		tools: review.tools,
	});
	console.info(
		`[extraction ${jobKey}] audit: ${findings.propositions.length} propositions through, ` +
			`${auditResult.links.length} linked to existing nodes`,
	);
	console.info(`[extraction ${jobKey}] auditor done in ${Math.round(performance.now() - t0)}ms`);
	return auditResult;
}

/** Audit through merge is one process-wide critical section. `merge` runs
 *  after the audit with its verdicts (and may refuse by throwing); the
 *  layout ledger evolves with each merge — the next snapshot fetch
 *  reflects every finished job. */
export function auditAndMerge(
	ctx: PipelineContext,
	jobKey: string,
	src: JobSource,
	findings: SessionFindings,
	merge: (auditResult: AuditVerdicts) => EmissionStats,
): Promise<EmissionStats> {
	return withAuditLock(ctx, jobKey, src, async () => {
		setPhase(ctx, jobKey, "auditing", src);
		const auditResult = await audit(ctx, jobKey, src.id, findings);
		setPhase(ctx, jobKey, "merging", src);
		const merged = merge(auditResult);
		settleGraphLayout(ctx.deps.graphStore);
		console.info(`[extraction ${jobKey}] merged: ${merged.nodes} nodes, ${merged.chains ?? 0} chains`);
		return merged;
	});
}

/** Background topic-assign pass after a merge; `label` only tags the logs. */
export function startTopicAssign(ctx: PipelineContext, label: string): void {
	const { deps } = ctx;
	const topicStore = deps.topicOrganizationStore;
	if (!topicStore) return;
	const engine = stageEngine(ctx, "extractor", deps.extractor);
	if (!engine) return;
	const prevRunAt = topicStore.read().lastAutoRunAt;
	const topicSettings = deps.settingsStore
		? resolveSettings(deps.settingsStore.readSettings()).graph.topics
		: undefined;
	void runTopicAssign(deps.graphStore.readNodes(), {
		topicStore,
		engine,
		chatStore: deps.chatStore,
		chatOrganizationStore: deps.chatOrganizationStore,
		sourceOrganizationStore: deps.sourceOrganizationStore,
		graphStore: deps.graphStore,
		topicSettings,
		mode: "delta",
	})
		.then((count) => {
			if (isRestoreBlocked()) return;
			if (count !== null && topicStore.read().lastAutoRunAt !== prevRunAt) {
				settleGraphLayout(deps.graphStore, { topicStore, resetAnchors: false });
				emit("topics-changed", {});
				emit("sources-changed", {});
			}
		})
		.catch((err) => console.error(`[extraction ${label}] topic-assign background pass failed:`, err));
}
