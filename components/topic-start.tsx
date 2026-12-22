"use client";

import { FileTextIcon, PlayIcon } from "lucide-react";
import { ProbeDoneCard } from "@/components/artifacts/probe-done-card";
import { sourceLabel } from "@/components/topic-cards";
import { CHAT_TITLE_ID } from "@/components/chat-heading";
import { Button } from "@/components/ui/button";
import type { PendingStart, SourceDocumentRef } from "@/src/core";

/** The dormant topic chat: nothing runs until the learner presses the button. */
export function TopicStart({ pendingStart, sourceDocuments = [], starting, disabled, onStart }: {
	pendingStart: PendingStart;
	sourceDocuments?: readonly SourceDocumentRef[];
	starting: boolean;
	disabled: boolean;
	onStart: () => void;
}) {
	return (
		<section data-testid="topic-start" aria-labelledby={CHAT_TITLE_ID} className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-4 py-6">
			{sourceDocuments.length > 0 && (
				<ul className="flex flex-wrap justify-center gap-2">
					{sourceDocuments.map((doc) => {
						const { name, detail } = sourceLabel(doc);
						return (
							<li key={doc.sourceId} data-icon="start" className="lh-pill flex max-w-full items-center gap-1.5 border text-xs text-muted-foreground">
								<FileTextIcon aria-hidden="true" />
								<span className="truncate">{name}</span>
								{detail && <span className="min-w-[8ch] shrink-[99] truncate tabular-nums">{detail}</span>}
							</li>
						);
					})}
				</ul>
			)}
			<ProbeDoneCard part={{ input: { assessment: pendingStart.assessment }, output: { ok: true }, state: "output-available" }} />
			<Button type="button" data-testid="start-lesson" className="self-center" disabled={disabled} aria-busy={starting} onClick={onStart}>
				<PlayIcon aria-hidden="true" />
				Prepare lesson
			</Button>
		</section>
	);
}
