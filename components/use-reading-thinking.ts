import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useLatest } from "./use-latest";
import type { useChatSession } from "@/components/session";
import type { PluginQuestionSnapshot } from "@/src/core";

type Session = ReturnType<typeof useChatSession>;

/** The READING-THINKING channel (owner 2026-10-03): a draft field for thinking while
 *  reading the teaching prose, riding the check answer (or its dismissal) as the
 *  separate `readingThinking` field. Reset per pending question; a failed submission
 *  of THIS call restores it alongside the form's snapshot. */
export function useReadingThinking({ pendingPlugin, pendingQuestionId, questionDraft, pluginQuestionDraft }: {
	pendingPlugin: PluginQuestionSnapshot | undefined;
	pendingQuestionId: string | null;
	questionDraft: Session["questionDraft"];
	pluginQuestionDraft: Session["pluginQuestionDraft"];
}) {
	const [seed, setSeed] = useState({ questionId: null as string | null, value: "", revision: 0 });
	const ref = useRef("");
	const clear = useCallback(() => {
		ref.current = "";
		setSeed((previous) => ({ ...previous, value: "", revision: previous.revision + 1 }));
	}, []);
	// Only a NEW pending question (or draft store) reseeds the field: reading it from a ref keeps
	// the effect from clobbering what the learner is typing on unrelated re-renders.
	const pluginRef = useLatest(pendingPlugin);
	useLayoutEffect(() => {
		const plugin = pluginRef.current;
		const draft = plugin ? pluginQuestionDraft(plugin) : pendingQuestionId ? questionDraft(pendingQuestionId) : undefined;
		const value = draft?.readingThinking ?? "";
		ref.current = value;
		setSeed((previous) =>
			previous.questionId === pendingQuestionId && previous.value === value
				? previous
				: { questionId: pendingQuestionId, value, revision: previous.revision + 1 },
		);
	}, [pendingQuestionId, questionDraft, pluginQuestionDraft, pluginRef]);
	const onChange = (value: string) => {
		ref.current = value;
		if (pendingPlugin) pluginQuestionDraft(pendingPlugin).readingThinking = value;
	};
	return { readingThinkingRef: ref, readingThinkingSeed: seed, clearReadingThinking: clear, onReadingThinking: onChange };
}
