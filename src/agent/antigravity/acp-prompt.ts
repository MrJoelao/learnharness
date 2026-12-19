import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model, Api } from "@earendil-works/pi-ai";

import { validAntigravityResume, type AntigravityResumeReference } from "../../core/antigravity-resume.ts";
import { danglingQuestionOf, type LhMessage } from "../../core/native-messages.ts";
import type { AcpFrontendOptions } from "./acp-agent.ts";
import type { AcpContentBlock } from "./acp-client.ts";
import { buildAcpPromptBlocks, finalExternalCall, fingerprintMatches, sameExternalInput, synchronizedDelta, withoutFailedAssistants, type ResumeConfig } from "./acp-resume.ts";
import { selectAcpHistoryHandoff, type AcpHistoryHandoffOptions } from "./handoff.ts";
import { hasAcpPromptContent } from "./transcript.ts";

type HistoryHandoff = AcpFrontendOptions["historyHandoff"];

interface PromptContext {
	canonical: AgentMessage[];
	chatId: string | undefined;
	handoff: HistoryHandoff;
	opts: AcpFrontendOptions;
	tools: readonly unknown[];
	externalNames: readonly string[];
}

const isCompaction = (message: AgentMessage) => message.role === "custom" && (message as LhMessage & { customType?: string }).customType === "compaction";

function prompt(input: readonly AgentMessage[], history: AcpContentBlock[], { opts, tools, chatId }: PromptContext, legacySideBefore?: string): AcpContentBlock[] {
	const cargo = buildAcpPromptBlocks(input);
	if (!opts.sidePromptContext) return [...history, ...cargo];
	const { after } = opts.sidePromptContext;
	const missingOwner = !chatId || !opts.resumeOwner || !opts.invalidateResume;
	const sideInputInvalid = tools.length || opts.pendingExternalInput || opts.beforeExternalInputMutation;
	const notSideQuestion = sideInputInvalid || input.length !== 1 || input[0]?.role !== "user" || !hasAcpPromptContent(cargo);
	if (missingOwner || notSideQuestion) throw new Error("Antigravity side context requires one new side-thread question and an exact native owner");
	return [...history, ...(legacySideBefore ? [{ type: "text" as const, text: legacySideBefore }] : []), ...cargo, ...(after ? [{ type: "text" as const, text: after }] : [])];
}

function archive(canonical: readonly AgentMessage[], handoff: HistoryHandoff, start: number) {
	return canonical.slice(start, handoff?.inputStart).filter((_message, index) => !handoff?.omitHistoryIndices?.has(start + index));
}

function handoffBlocks(handoff: HistoryHandoff, history: readonly AgentMessage[], input: readonly AgentMessage[], options: AcpHistoryHandoffOptions): AcpContentBlock[] | undefined {
	const results = input.filter(message => message.role === "toolResult");
	const pastCalls = new Set(history.flatMap(message => message.role === "assistant" ? message.content.flatMap(block => block.type === "toolCall" ? [block.id] : []) : []));
	const batch = handoff?.requiredBatch;
	const resultIds = new Set(batch?.resultMessageIds);
	const requiredResults = new Set(options.requiredResults);
	const foundResults = new Set<string>();
	if (resultIds.size) for (const message of history) {
		const id = (message as LhMessage).id;
		if (message.role !== "toolResult" || !resultIds.has(id)) continue;
		if (foundResults.has(id)) return;
		foundResults.add(id);
		requiredResults.add(message);
	}
	if (foundResults.size !== resultIds.size) return;
	return selectAcpHistoryHandoff(history, {
		...options,
		requiredResults,
		requiredToolCallIds: new Set(results.filter(message => pastCalls.has(message.toolCallId)).map(message => message.toolCallId)),
		requiredToolCallOccurrences: [...(batch?.calls ?? []), ...results.flatMap(message => {
			const occurrence = (message as LhMessage).lhQuestionOccurrence;
			return occurrence && pastCalls.has(occurrence.toolCallId) ? [occurrence] : [];
		})],
	});
}

export function buildResumePrompt(
	context: PromptContext,
	resumeRef: AntigravityResumeReference | undefined,
	resumeOwner: string | undefined,
	config: ResumeConfig,
	provider: Model<Api>["provider"],
): AcpContentBlock[] | undefined {
	const { canonical, handoff, opts, externalNames } = context;
	let resumeBlocks: AcpContentBlock[] | undefined;
	if (resumeOwner && validAntigravityResume(resumeRef, canonical.length) && (!handoff || handoff.inputStart >= resumeRef.messageCount)) {
		const prefix = canonical.slice(0, resumeRef.messageCount);
		if (fingerprintMatches(resumeOwner, resumeRef, config, prefix)) {
			const delta = canonical.slice(prefix.length);
			const pending = danglingQuestionOf(withoutFailedAssistants(prefix) as LhMessage[]) ?? undefined;
			const intervening = handoff ? withoutFailedAssistants(canonical.slice(prefix.length, handoff.inputStart)) : [];
			if (!intervening.length) {
				const pure = synchronizedDelta(prefix, delta, pending, externalNames, opts.pendingExternalInput);
				if (pure) {
					if (!handoff && opts.sidePromptContext?.before) throw new Error("Antigravity side context requires one new side-thread question and an exact native owner");
					resumeBlocks = prompt(pure, [], context);
				}
			} else if (handoff && !opts.pendingExternalInput && !delta.some(isCompaction)) {
				const currentInput = withoutFailedAssistants(canonical.slice(handoff.inputStart));
				const firstReply = intervening.findIndex(message => message.role === "assistant");
				// Validate any result the restored native session is waiting
				// for, then keep it even if the oldest other-provider turns
				// are dropped. No unsynchronized native reply may bridge.
				const foreignReply = (message: Extract<AgentMessage, { role: "assistant" }>) => {
					if (!opts.sidePromptContext || !("sideModel" in message) || typeof message.sideModel !== "string") return message.provider !== provider;
					return !message.sideModel.startsWith(`${provider}:`);
				};
				const boundary = firstReply < 0 ? intervening : intervening.slice(0, firstReply);
				if (intervening.every(message => message.role !== "assistant" || foreignReply(message))
					&& !currentInput.some(message => message.role === "assistant")
					&& synchronizedDelta(prefix, boundary, pending, externalNames)) {
					const requiredResults = new Set(boundary.filter(message => message.role === "toolResult"));
					const history = handoffBlocks(handoff, archive(canonical, handoff, prefix.length), currentInput, { applyCompaction: false, requiredResults });
					if (history) resumeBlocks = prompt(currentInput, history, context);
				}
			}
		}
	}
	return resumeBlocks;
}

export function buildFreshPrompt(context: PromptContext): AcpContentBlock[] {
	const { canonical, handoff, opts, externalNames } = context;
	if (!handoff) {
		if (opts.pendingExternalInput) throw new Error("Antigravity cannot answer an external input without a synchronized native session");
		if (canonical.some(message => message.role === "assistant" || message.role === "toolResult" || isCompaction(message))) throw new Error("Antigravity cannot continue this history without a synchronized native session");
		return prompt(canonical, [], context, opts.sidePromptContext?.before);
	}
	const history = archive(canonical, handoff, 0);
	const currentTail = canonical.slice(handoff.inputStart);
	const currentInput = withoutFailedAssistants(currentTail).filter(message => !isCompaction(message));
	if (currentInput.some(message => message.role === "assistant")) throw new Error("Antigravity could not separate the current input from its conversation history");
	let preparedInput: AcpHistoryHandoffOptions["preparedInput"];
	if (opts.pendingExternalInput) {
		const answer = currentInput[0];
		const owner = withoutFailedAssistants(history).at(-1);
		const preparedExternalInput = opts.preparedExternalInput;
		const ownerStale = owner?.role !== "assistant" || preparedExternalInput === undefined || !opts.beforeExternalInputMutation || !sameExternalInput(finalExternalCall(history, externalNames), opts.pendingExternalInput);
		if (ownerStale || currentInput.length !== 1 || answer?.role !== "toolResult" || !sameExternalInput(answer, opts.pendingExternalInput) || answer.isError || !answer.content.some(block => block.type === "image" ? block.data.length > 0 : block.type === "text" && block.text.trim().length > 0)) throw new Error("Antigravity external input authority is no longer current");
		const contentIndex = owner.content.findIndex(block => block.type === "toolCall" && block.id === answer.toolCallId && block.name === answer.toolName);
		preparedInput = { message: owner, contentIndex, arguments: preparedExternalInput };
	}
	const cargo = handoffBlocks(handoff, history, currentInput, { compactionTail: currentTail, lessonContext: opts.sidePromptContext?.before, ...opts.sidePromptContext?.freshLesson?.(), preparedInput });
	if (!cargo) throw new Error("The required Antigravity handoff context does not fit or its pending input is no longer available");
	return prompt(currentInput, cargo, context);
}
