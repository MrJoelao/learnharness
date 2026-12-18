import type { CommunityFeed } from "../../../core/community-catalog.ts";
import type { createCommunityUpdateStore } from "../../community-plugin-updates.ts";
import type { PluginHostContext } from "../context.ts";
import type { State } from "../state.ts";
import type { Package } from "../types.ts";

/** An applied catalog update keeps this device's approval of the build it replaced. */
export type ApprovalCarry = { id: string; from: string; to: string };

export interface UpdateHost {
	stateFile: string;
	coreIds: ReadonlySet<string>;
	get(id: string): Package;
	enqueue<T>(fn: () => Promise<T>): Promise<T>;
	change(): void;
	background(task: Promise<void>): void;
	initializeInternal(): Promise<void>;
	resumeCommunity(state: State, only?: ReadonlyMap<string, string>): Promise<void>;
	carryApprovals(carries: readonly ApprovalCarry[]): Promise<void>;
}

export interface UpdateClock {
	now(): number;
	schedule(run: () => void, delay: number): () => void;
}

export type BootCatalog = { feed?: CommunityFeed };

/** Everything the update operations share: the host context, the host callbacks and the in-memory update state. */
export interface UpdateEnv extends UpdateHost {
	ctx: PluginHostContext;
	updates: ReturnType<typeof createCommunityUpdateStore>;
	bootUpdateHolds: Set<string>;
	updatesInFlight: Map<string, AbortSignal>;
	updateFailures: Map<string, string>;
	waitingUpdates: Map<string, { identity: string; reason: string }>;
	automaticEpochs: Map<string, AbortController>;
	automaticDownloads: Map<string, AbortSignal>;
	failedReceiptWrites: Set<string>;
	clock: UpdateClock;
	automatic: { next: number; running: boolean };
}
