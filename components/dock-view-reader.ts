import { useLayoutEffect, useRef, useState } from "react";
import { pluginQuestionOccurrenceKey, type PluginSessionViewInput, type PluginQuestionSnapshot, type PluginSubmissionOccurrence, type pendingQuestionOf } from "@/src/core";
import type { SessionInputViewReader, SessionViewTargets, NativeQuestionViewState, ViewReaderRef } from "./session-view-readers";
import type { PluginQuestionDraft } from "./session-core";
import type { PluginProblemDockProps } from "./plugin-problem-dock";

type Pending = NonNullable<ReturnType<typeof pendingQuestionOf>>;

export interface DockViewReaders {
	native: ViewReaderRef<NativeQuestionViewState>;
	practice: ViewReaderRef<string>;
	custom: ViewReaderRef<{ available: boolean }>;
}

/** Stable reader objects with `changed` from the start (React's development
 *  renderer seals useRef objects). `changed` forwards to the latest parent reader. */
export function useDockViewReaders(viewReader: SessionInputViewReader | undefined): DockViewReaders {
	const parent = useRef(viewReader);
	parent.current = viewReader;
	const [readers] = useState((): DockViewReaders => {
		const make = <T,>(): ViewReaderRef<T> => ({ current: null, changed: () => parent.current?.changed?.() });
		return { native: make(), practice: make(), custom: make() };
	});
	return readers;
}

interface ReadContext {
	targets: SessionViewTargets;
	readers: DockViewReaders;
	expanded: boolean;
	revealed: boolean;
	readingThinking: string;
	pluginQuestion?: PluginQuestionSnapshot;
	pluginDraft?: PluginQuestionDraft;
	unreadablePlugin: boolean;
	unavailableOccurrence?: PluginSubmissionOccurrence;
	pending: ReturnType<typeof pendingQuestionOf>;
	pluginPractice?: Omit<PluginProblemDockProps, "expanded" | "onExpand">;
	practice: { toolCallId: string; input: unknown } | null;
}

type Reader = (c: ReadContext) => PluginSessionViewInput | undefined;

const customAvailable = (c: ReadContext) => c.readers.custom.current?.().available ?? false;

const readPluginQuestion: Reader = (c) => c.pluginQuestion && c.pluginDraft && c.targets.pluginQuestion
	? { ...c.targets.pluginQuestion, input: c.pluginQuestion.input, expanded: c.expanded, revealed: c.revealed, available: customAvailable(c), draft: c.pluginDraft }
	: undefined;

const readUnreadable: Reader = (c) => c.unreadablePlugin
	? { type: "unavailable", ...(c.unavailableOccurrence ? { occurrence: c.unavailableOccurrence } : {}), expanded: c.expanded, revealed: c.revealed }
	: undefined;

function readNative(c: ReadContext, pending: Pending): PluginSessionViewInput {
	const state = c.readers.native.current?.();
	const target = state && state.question.id === pending.toolCallId ? c.targets.answer(state.question) : undefined;
	if (target && state) return { ...target, expanded: c.expanded, revealed: c.revealed, available: true, draft: { ...state.draft, readingThinking: c.readingThinking } };
	const occurrence = { messageId: pending.messageId, contentIndex: pending.contentIndex, toolCallId: pending.toolCallId, toolName: pending.tool };
	return { type: "unavailable", occurrence, expanded: c.expanded, revealed: c.revealed };
}

const readPluginProblem: Reader = (c) => c.pluginPractice && c.targets.pluginProblem
	? { ...c.targets.pluginProblem, input: c.pluginPractice.snapshot.input, expanded: c.expanded, available: customAvailable(c), draft: c.pluginPractice.draft }
	: undefined;

const readPractice: Reader = (c) => c.practice && c.targets.thinking
	? { ...c.targets.thinking, expanded: c.expanded, draft: { thinking: c.readers.practice.current?.() ?? "" } }
	: undefined;

/** First matching dock variant wins; the plain composer is the fallback. */
function readDockInput(c: ReadContext): PluginSessionViewInput {
	const early = readPluginQuestion(c) ?? readUnreadable(c);
	if (early) return early;
	if (c.pending) return readNative(c, c.pending);
	return readPluginProblem(c) ?? readPractice(c) ?? c.targets.text;
}

/** Publishes the dock's current input view to the plugin surface and notifies
 *  it whenever the view's identity-relevant state changes. */
export function useDockViewPublisher({ viewReader, targets, mode, revealPending, ...context }: Omit<ReadContext, "revealed" | "targets"> & {
	viewReader?: SessionInputViewReader;
	targets?: SessionViewTargets;
	mode: string;
	revealPending: boolean;
}) {
	useLayoutEffect(() => {
		if (!viewReader || !targets) return;
		const read = () => readDockInput({ ...context, targets, revealed: !revealPending });
		viewReader.current = read;
		return () => { if (viewReader.current === read) viewReader.current = null; };
	});
	const unavailableKey = context.unavailableOccurrence ? pluginQuestionOccurrenceKey(context.unavailableOccurrence) : "";
	useLayoutEffect(() => { viewReader?.changed?.(); }, [viewReader, mode, context.expanded, revealPending, context.readingThinking, unavailableKey]);
}
