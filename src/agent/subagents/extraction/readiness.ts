import type { ModelRole } from "../../../../config.ts";
import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	ROLE_SLOT,
	type ModelSlotName,
} from "../../../core/settings.ts";
import type { PiEngine } from "../../models.ts";
import { ExtractionStageUnavailableError } from "./errors.ts";
import { stageEngine, type PipelineContext } from "./context.ts";

type Stage = readonly [role: ModelRole, override: PiEngine | undefined];

/** A role's configured model slot is unset: refuse before any batch runs. */
function refuseUnconfigured(missing: ReadonlySet<ModelSlotName>): void {
	if (missing.size === 0) return;
	console.info(`[extraction] refused — no model configured for: ${[...missing].join(", ")}`);
	throw new ModelsNotConfiguredError([...missing]);
}

/** A configured stage's provider key is gone (provider-key interlude,
 *  2026-09-25): the first offender surfaces (extractor before auditor);
 *  fixing that key re-gates and the next run surfaces the next, if any. */
function refuseMissingKeys(ctx: PipelineContext, providers: ReadonlyArray<readonly [ModelRole, string]>): void {
	for (const [role, provider] of providers) {
		const refusal = ctx.deps.providerKeyMissing?.(provider, ROLE_SLOT[role]);
		if (!refusal) continue;
		console.info(`[extraction] refused — ${JSON.stringify(refusal)}`);
		throw new ProviderKeyMissingError(refusal.provider, refusal.slots);
	}
}

/** Resolve a stage's engine, turning a thrown catalog failure into a
 *  sanitized ExtractionStageUnavailableError. */
function resolveEngine(ctx: PipelineContext, role: ModelRole, override: PiEngine | undefined, provider: string | undefined): PiEngine | undefined {
	try {
		return stageEngine(ctx, role, override);
	} catch (err) {
		console.error(`[extraction] stage ${role} engine unavailable:`, err);
		throw new ExtractionStageUnavailableError(role, provider, { cause: err });
	}
}

/** With a stageProvider seam: configuration and key presence are checked
 *  from provider ids BEFORE any engine/catalog resolution. */
function refuseViaProviders(ctx: PipelineContext, stages: readonly Stage[], stageProvider: (role: ModelRole) => string | undefined): void {
	const configured = stages.map(([role, override]) => ({
		role,
		override,
		provider: override ? override.model.provider : stageProvider(role),
	}));
	refuseUnconfigured(new Set(configured.filter((s) => !s.provider).map((s) => ROLE_SLOT[s.role])));
	refuseMissingKeys(ctx, configured.map((s) => [s.role, s.provider!]));
	for (const { role, override, provider } of configured) {
		if (override) continue;
		if (!resolveEngine(ctx, role, undefined, provider)) throw new ExtractionStageUnavailableError(role, provider);
	}
}

/** Without it: resolve every engine first, then check configuration and
 *  keys from the resolved engines. */
function refuseViaEngines(ctx: PipelineContext, stages: readonly Stage[]): void {
	const engines = stages.map(([role, override]) => [role, resolveEngine(ctx, role, override, undefined)] as const);
	refuseUnconfigured(new Set(engines.filter(([, engine]) => !engine).map(([role]) => ROLE_SLOT[role])));
	refuseMissingKeys(ctx, engines.map(([role, engine]) => [role, engine!.model.provider]));
}

/** The per-need refusal guard: which slot tiers the pipeline's stages
 *  found unset (test values count as configured — they ARE engines),
 *  and whether a configured stage's provider key is gone — both refuse
 *  BEFORE any batch runs. */
export function refuseIfStagesUnready(ctx: PipelineContext): void {
	const stages: readonly Stage[] = [
		["extractor", ctx.deps.extractor],
		["auditor", ctx.deps.auditor],
	];
	const { stageProvider } = ctx.deps;
	if (stageProvider) refuseViaProviders(ctx, stages, stageProvider);
	else refuseViaEngines(ctx, stages);
}
