import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, JsonValue, Usage } from "@earendil-works/pi-ai";
import type { AcpPendingExternalInput, RunAcpBinary } from "../antigravity/acp-agent.ts";
import type { AntigravityResumeReference, StoredPluginAgentRecord } from "../../core/antigravity-resume.ts";
import type { PluginAgentRecordStore } from "../../core/ports.ts";
import type { PluginAgentDefinition, PluginAgentSnapshot, PluginCallPurpose, PluginModelSpec } from "../../core/plugin-agents.ts";
import type { PiEngine } from "../models.ts";
import { isRestoreSwapping } from "../../core/restore-gate.ts";

export interface PluginAgentServiceDeps {
	store: PluginAgentRecordStore;
	/** Host-only offline transport fixture. */
	runAcp?: RunAcpBinary;
	engineFor(model: PluginModelSpec, purpose: PluginCallPurpose): Promise<PiEngine> | PiEngine;
	onUsage?: (model: PluginModelSpec, usage: Usage) => void;
	signal?: AbortSignal;
	onChange?: () => void;
}

export interface StagedNativeAnswer {
	proof: AcpPendingExternalInput;
	preparedInput: JsonValue;
	messages: AgentMessage[];
	accept: (reference: AntigravityResumeReference | undefined) => void;
	reject: (error: unknown) => void;
	committed: boolean;
}
export interface Run {
	controller: AbortController;
	native: boolean;
	agent?: Agent;
	cancelled: boolean;
	staged?: StagedNativeAnswer;
}
export interface Session {
	record: StoredPluginAgentRecord;
	listeners: Set<(snapshot: PluginAgentSnapshot) => void>;
	run?: Run;
	partial?: AssistantMessage;
	timer?: ReturnType<typeof setTimeout>;
	poisoned?: Error;
	notifyQueued?: boolean;
}

/** Mutable service state shared by every part, so none works from a stale copy. */
export interface ServiceState {
	readonly deps: PluginAgentServiceDeps;
	readonly definitions: Map<string, PluginAgentDefinition>;
	readonly sessions: Map<string, Session>;
	disposed: boolean;
}

export const clone = <T>(value: T): T => structuredClone(value);
export const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
export function identifier(id: string, label: string): void {
	if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw new Error(`Invalid ${label}`);
}
export function callIdentifier(id: string): void {
	if (typeof id !== "string" || !id.length || id.length > 512 || /[\x00-\x1f]/.test(id)) throw new Error("Invalid tool call id");
}
export function assertNotRestoring(): void {
	if (isRestoreSwapping()) throw new Error("Restore swap in progress");
}
