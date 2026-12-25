import type { AgentEvent, AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import type { PiEngine, ThinkingLevel } from "../models.ts";
import { runSubagent, type SubagentRunResult } from "./pi-run.ts";

/** The widget builder's requests to its model: one, or several racing to
 *  start writing. */

/** Requests racing to start writing, and the wait before another one joins. */
export const MAX_RACERS = 2;
export const RACE_STEP_MS = 7_000;

export interface RequestOptions {
	/** Test seam: scripted engine; production uses the widgetBuilder role. */
	engine?: PiEngine;
	/** Optional per-call thinking level override (clamped to the model). */
	thinkingLevel?: ThinkingLevel;
	/** Kills the run mid-model-call (2026-09 real-kill abort semantics). */
	abortSignal?: AbortSignal;
	/** Money channel: one call per agent step. */
	onUsage?: (usage: Usage) => void;
	/** Debug: raw provider-event recording key (LH_PROVIDER_EVENTS=1). */
	chatId?: string;
}

export interface Asked {
	messages: AgentMessage[];
	prompt: string;
}

export function ask(asked: Asked, systemPrompt: string, opts: RequestOptions, signal: AbortSignal | undefined, onText?: (text: string) => void): Promise<SubagentRunResult> {
	let text = "";
	return runSubagent([], {
		role: "widgetBuilder",
		engine: opts.engine,
		thinkingLevel: opts.thinkingLevel,
		systemPrompt,
		messages: asked.messages,
		prompt: asked.prompt,
		maxTurns: 1,
		abortSignal: signal,
		onUsage: opts.onUsage,
		onEvent: (event: AgentEvent) => {
			if (event.type !== "message_update" || event.assistantMessageEvent.type !== "text_delta") return;
			text += event.assistantMessageEvent.delta;
			onText?.(text);
		},
		chatId: opts.chatId,
	});
}

/** One answer from several identical requests: the first that starts writing
 *  is kept, the rest are cancelled. */
export async function race(asked: Asked, systemPrompt: string, opts: RequestOptions, onText: (text: string) => void): Promise<SubagentRunResult> {
	const racers: AbortController[] = [];
	let winner: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const abortAll = () => racers.forEach((racer) => racer.abort());
	opts.abortSignal?.addEventListener("abort", abortAll, { once: true });
	try {
		return await new Promise<SubagentRunResult>((resolve, reject) => {
			let alive = 0;
			/** The first racer to write takes the race. Whether this one has it. */
			const leads = (racer: AbortController) => {
				if (!winner) {
					winner = racer;
					clearTimeout(timer);
					racers.forEach((other) => { if (other !== racer) other.abort(); });
				}
				return winner === racer;
			};
			const join = () => {
				const racer = new AbortController();
				racers.push(racer);
				alive++;
				if (racers.length < MAX_RACERS) timer = setTimeout(join, RACE_STEP_MS);
				ask(asked, systemPrompt, opts, racer.signal, (text) => { if (leads(racer)) onText(text); }).then(
					(result) => { if (leads(racer)) resolve(result); },
					(error: unknown) => {
						alive--;
						// A racer that fails before writing leaves the field to the others.
						if (winner === racer || (!winner && alive === 0)) reject(error);
					},
				);
			};
			join();
		});
	} finally {
		clearTimeout(timer);
		opts.abortSignal?.removeEventListener("abort", abortAll);
	}
}
