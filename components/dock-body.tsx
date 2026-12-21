import type { ReactNode, RefObject } from "react";
import { Button } from "@/components/ui/button";
import { finishDictation } from "@/components/dictation";
import { QuestionDock } from "@/components/question-dock";
import { PracticeDock } from "@/components/practice-dock";
import { WidgetCheckDock } from "@/components/widgets/widget-check";
import type { QuestionLayout } from "@/components/question-layout";
import { PluginQuestionDockContent } from "./plugin-question-dock";
import { PluginProblemDockContent } from "./plugin-problem-dock";
import type { DockOverlayProps as Props } from "./dock-overlay-props";
import type { DockViewReaders } from "./dock-view-reader";

type PluginQuestionContentProps = Parameters<typeof PluginQuestionDockContent>[0];
type PluginProblemContentProps = Parameters<typeof PluginProblemDockContent>[0];

/** What the dock variants share beyond the overlay's own props: the fold state
 *  and its handlers, the view readers, and the plugin/native width plumbing. */
export interface DockBodyContext {
	expanded: boolean;
	revealPending: boolean;
	expandAndReveal: () => void;
	/** The practice dock's open: releases a held fold, then reveals. */
	expandPractice: () => void;
	readers: DockViewReaders;
	readingRef: RefObject<HTMLDivElement | null>;
	widthPreference: PluginQuestionContentProps["widthPreference"];
	questionRegistration: PluginQuestionContentProps["registration"];
	problemRegistration: PluginProblemContentProps["registration"];
	layoutRequest: React.ComponentProps<typeof QuestionDock>["layoutRequest"];
	onLayout: (layout: QuestionLayout | null) => void;
}

type View = (p: Props, c: DockBodyContext) => ReactNode;

const pluginQuestionView: View = (p, c) => p.pluginQuestion && p.pluginDraft ? (
	<PluginQuestionDockContent viewReader={c.readers.custom} widthPreference={c.widthPreference} registration={c.questionRegistration} snapshot={p.pluginQuestion} chatId={p.chatId} draft={p.pluginDraft} expanded={c.expanded} reveal={c.revealPending} onExpand={c.expandAndReveal} ready={p.pluginReady} available={p.pluginAvailable} reconciliation={p.reconciliation} readingRef={c.readingRef} onMicAvailable={p.onPluginMicAvailable} send={p.onPluginSend} dismiss={p.onPluginDismiss} prepareSubmission={p.onPreparePluginQuestion} />
) : null;

const unreadableView: View = (p) => p.unreadablePlugin ? (
	<div className="px-4 py-3">
		{p.reconciliation === "syncing" && <p role="status" className="text-sm text-muted-foreground">Preparing question…</p>}
		{p.reconciliation === "ready" && <><p role="status" className="text-sm text-muted-foreground">Question unavailable</p><Button type="button" variant="ghost" disabled={!p.pluginReady} onClick={() => { void finishDictation().then(p.onPluginDismiss, () => {}); }}>Dismiss question</Button></>}
	</div>
) : null;

const widgetCheckView: View = (p, c) => p.pending?.tool === "widget_check" ? (
	<WidgetCheckDock
		key={p.pending.key}
		toolCallId={p.pending.toolCallId}
		input={p.pending.input}
		expanded={c.expanded}
		onExpand={c.expandAndReveal}
		onSubmit={p.onSubmitAnswer}
		onSkip={p.onSkipQuestion}
		compactionRunning={p.compactionRunning}
	/>
) : null;

const questionView: View = (p, c) => p.pending ? (
	<QuestionDock
		viewReader={c.readers.native}
		toolName={p.pending.tool as "quiz" | "probe" | "ask_user_question" | "explain" | "recall"}
		toolCallId={p.pending.toolCallId}
		input={p.pending.input as never}
		expanded={c.expanded}
		reveal={c.revealPending}
		phase={p.phase}
		onExpand={c.expandAndReveal}
		onSubmit={p.onSubmitAnswer}
		onPrepareSubmission={p.onPrepareBuiltin}
		imageDraft={p.answerImageDraft}
		hasPendingInput={p.onBuiltinPendingInput}
		preparing={p.preparing}
		initialDraft={p.initialQuestionDraft}
		onSaveDraft={p.onSaveQuestionDraft}
		workingRef={p.workingRef}
		onEscape={p.dictationCancel}
		dictationClaim={!c.revealPending}
		compactionRunning={p.compactionRunning}
		layoutRequest={c.layoutRequest}
		onLayout={c.onLayout}
	/>
) : null;

const pluginProblemView: View = (p, c) => p.pluginPractice ? (
	<PluginProblemDockContent {...p.pluginPractice} viewReader={c.readers.custom} widthPreference={c.widthPreference} registration={c.problemRegistration} expanded={c.expanded} onExpand={c.expandPractice} />
) : null;

const practiceView: View = (p, c) => p.practice ? (
	<PracticeDock
		viewReader={c.readers.practice}
		problemCallId={p.practice.toolCallId}
		input={p.practice.input as { statement: string }}
		restoreAnswer={p.practiceWidgetAnswer}
		expanded={c.expanded}
		onExpand={c.expandPractice}
		onSubmit={p.onSubmitThinking}
		onPrepareSubmission={p.onPrepareThinking}
		hasPendingInput={p.pendingThinkingInput}
		preparing={p.preparing}
		onEscape={p.dictationCancel}
		compactionRunning={p.compactionRunning}
	/>
) : null;

/** Dock ownership, first match wins: the composer is replaced by a plugin
 *  question, an unreadable-question notice, a native question, or a practice
 *  problem; with none of them it is the chat composer. */
const VIEWS: readonly View[] = [pluginQuestionView, unreadableView, widgetCheckView, questionView, pluginProblemView, practiceView];

export function DockBody({ p, c }: { p: Props; c: DockBodyContext }) {
	for (const view of VIEWS) {
		const node = view(p, c);
		if (node) return node;
	}
	return p.composer;
}
