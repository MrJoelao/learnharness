import { findSurfaceBoundary } from "./plugin-surface-targets";
import { activeProblemOccurrenceOf } from "@/src/core";
import { visibleQueuedSteers } from "@/components/session-core";
import { pendingPluginQuestionOf, pluginQuestionCallsOf } from "@/src/core";
import { pluginQuestionOccurrenceKey } from "@/src/core";
import { usePluginShortcutPage } from "@/components/plugin-shortcuts";
import { createPluginSessionActionContext, type PluginPageActionContext, type PluginSessionViewInput } from "@/src/core";
import { pendingQuestionOf, phaseTimeline } from "@/src/core";
import type { useChatSession } from "@/components/session";
import type { useSubmissionRuntime } from "./use-chat-submissions";
import type { usePageSurfaceBoundary } from "./plugin-surfaces";

type Session = ReturnType<typeof useChatSession>;
type Runtime = ReturnType<typeof useSubmissionRuntime>;

/** What plugins see of the session: the live view input, the top-bar action context, and the page shortcut seam. */
export function usePluginSessionActions({
	chatId, kind, surfaceTarget, titleText, pendingPlugin, unreadablePlugin, pending, activeProblemOccurrence, runtime,
	nativeMessages, messages, status, reconciliation, busy, compacting, phases, contextTokens, steerQueue, textRef, panelContextReader,
}: {
	chatId: string;
	kind: "teach" | "practice";
	surfaceTarget: ReturnType<typeof usePageSurfaceBoundary>;
	titleText: string;
	pendingPlugin: ReturnType<typeof pendingPluginQuestionOf>;
	unreadablePlugin: ReturnType<typeof pluginQuestionCallsOf>[number] | undefined;
	pending: ReturnType<typeof pendingQuestionOf>;
	activeProblemOccurrence: ReturnType<typeof activeProblemOccurrenceOf>;
	runtime: Pick<Runtime, "textTarget" | "inputViewReader" | "submissionMounted" | "submissionLive">;
	nativeMessages: Session["nativeMessages"];
	messages: Session["messages"];
	status: Session["status"];
	reconciliation: Session["reconciliation"];
	busy: boolean;
	compacting: boolean;
	phases: ReturnType<typeof phaseTimeline>;
	contextTokens: Session["contextTokens"];
	steerQueue: Session["steerQueue"];
	textRef: React.RefObject<string>;
	panelContextReader: React.RefObject<(() => Extract<PluginPageActionContext, { surface: "session" }> | undefined) | undefined>;
}) {
	const { textTarget, inputViewReader, submissionMounted, submissionLive } = runtime;
	const readViewInput = (): PluginSessionViewInput => {
		const expected = pendingPlugin?.occurrence ?? unreadablePlugin?.occurrence
			?? (pending ? { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool } : undefined) ?? activeProblemOccurrence;
		if (!expected && !unreadablePlugin) return textTarget()!;
		const current = inputViewReader.current?.();
		const occurrence = current?.type === "answer" || current?.type === "plugin-question-answer" ? current.question.occurrence
			: current?.type === "thinking" || current?.type === "plugin-problem-submission" ? current.problem.occurrence : current?.type === "unavailable" ? current.occurrence : undefined;
		const sameOccurrence = expected && occurrence && pluginQuestionOccurrenceKey(expected) === pluginQuestionOccurrenceKey(occurrence);
		if (current && current.type !== "text" && sameOccurrence) return current;
		return { type: "unavailable", ...(expected ? { occurrence: expected } : {}), expanded: false, revealed: false };
	};
	const actionContext = () => surfaceTarget ? createPluginSessionActionContext({ placement: "top-bar", surface: "session", sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", surfaceTarget }, () => {
		if (!submissionMounted.current || submissionLive.current.surfaceTarget !== surfaceTarget) throw new Error("This session view is no longer active.");
		return {
			sessionId: chatId, kind: kind === "practice" ? "practice" : "teaching", title: titleText,
			messages: nativeMessages, transcript: messages, status, reconciliation, busy, compacting,
			phase: kind === "practice" ? "practice" : phases.at(-1) ?? "probe", contextTokens,
			queuedSteers: visibleQueuedSteers(steerQueue, nativeMessages), composer: { text: textRef.current },
			input: readViewInput(),
		};
	}) : undefined;
	const captureActionContext = () => {
		if (!submissionMounted.current || !surfaceTarget || !findSurfaceBoundary(surfaceTarget)) return;
		const captured = actionContext();
		if (captured) void captured.view; // Detach once at invocation, not after plugin awaits.
		return captured;
	};

	panelContextReader.current = captureActionContext;
	usePluginShortcutPage(`/chat/${encodeURIComponent(chatId)}`, captureActionContext);
	return { actionContext, captureActionContext };
}
