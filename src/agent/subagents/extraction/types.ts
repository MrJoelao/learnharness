import type { ModelRole } from "../../../../config.ts";
import type { ModelSlotName, ProviderKeyMissing } from "../../../core/settings.ts";
import type { PiEngine } from "../../models.ts";
import type { EmissionStats, GraphDeps } from "../../../core/graph.ts";
import type { ChatOrganizationStore, SettingsStore, SourceOrganizationStore } from "../../../core/ports.ts";

export interface ExtractionModels {
	/** Test seam: a scripted engine per stage — checked FIRST, ahead of the
	 *  engineFor chain (production wires no direct values). */
	extractor?: PiEngine;
	auditor?: PiEngine;
	/** Settings-resolved engine per role — the same slot treatment the
	 *  job runner got, read FRESH per stage call (a settings PUT between
	 *  stages lands). BYOK (owner, 2026-09-22): the chain (role override →
	 *  slot → NOTHING) may end EMPTY → undefined; the front doors refuse
	 *  with ModelsNotConfiguredError before any stage runs. */
	engineFor?: (role: ModelRole) => PiEngine | undefined;
	/** Key-presence gate (provider-key interlude, 2026-09-25): given a
	 *  stage engine's provider + the role's slot tier, the injected check
	 *  returns the refusal envelope when the provider's key is missing
	 *  (null = run). Same injection discipline as the job runner's seam
	 *  (the agent layer may not read the key store); absent in tests that
	 *  inject engines directly (test engines never owe a key). A keyless
	 *  stage refuses with ProviderKeyMissingError BEFORE any batch runs. */
	providerKeyMissing?: (provider: string, tier: ModelSlotName) => ProviderKeyMissing | null;
}

export interface ExtractionPipelineDeps extends GraphDeps, ExtractionModels {
	/** The chunk budget — the transcript-token share of the extractor's
	 *  context; batches fill to it (the trigger fires on the same number,
	 *  read fresh per turn by the composition root). OPTIONAL with the
	 *  factory default (4096) so test fixtures stay minimal; the server
	 *  callers wire the live effective settings (extraction-UX redesign,
	 *  2026-09-24). */
	getChunkTokens?: () => number;
	chatOrganizationStore?: ChatOrganizationStore;
	sourceOrganizationStore?: SourceOrganizationStore;
	settingsStore?: SettingsStore;
	/** Configured provider id for a role (read without triggering catalog/engine
	 *  resolution) so readiness checks validate configuration and provider keys
	 *  BEFORE attempting engine construction. */
	stageProvider?: (role: ModelRole) => string | undefined;
	/** Optional async preflight hook (e.g., refreshing subscription model
	 *  catalogs) run before readiness validation. */
	prepareStages?: () => Promise<void> | undefined;
}

export type StartChatExtractionResult =
	| { status: "started"; done: Promise<EmissionStats> }
	| { status: "already_running" }
	| { status: "nothing_uncovered" }
	| { status: "cancelled" }
	| { status: "not_found" };

export interface NotesImportInput {
	/** The source's file path — its identity (deterministic src id) AND its
	 *  provenance label in the detail card. */
	filePath: string;
	/** The file's raw content, VERBATIM — any format. */
	text: string;
}

export interface ExtractionPipeline {
	/** Prepare, validate readiness, and register ONE chat extraction run
	 *  before handing off batch execution asynchronously. */
	startExtraction(chatId: string): Promise<StartChatExtractionResult>;
	/** Extract + audit + merge ONE chat. Single-flight per chat; resolves to
	 *  the merger's append stats (or throws — no checkpoint on failure). */
	runExtraction(chatId: string): Promise<EmissionStats>;
	/** The format-agnostic front door (2026-09-13): run the same pipeline
	 *  over ONE raw notes file. The source id is deterministic per file
	 *  path, so re-importing the same file re-runs extraction against the
	 *  same source identity (mappings dedupe by it). onAdmitted runs
	 *  synchronously under source exclusion, after readiness checks and
	 *  before source metadata or inference, for caller-owned placement. */
	importNotes(input: NotesImportInput, onAdmitted?: () => void): Promise<EmissionStats>;
}
