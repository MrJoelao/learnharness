"use client";

import { CheckIcon, CopyIcon, TriangleAlertIcon } from "lucide-react";
import { useCopyFeedback } from "@/components/artifacts/copy";

/** Icon button that copies `text`, with an aria-live outcome announcement. */
export function CopyButton({ text, label, testId }: { text: string; label: string; testId: string }) {
	const { status, copy } = useCopyFeedback(text);
	const Icon = status === "copied" ? CheckIcon : status === "failed" ? TriangleAlertIcon : CopyIcon;
	return (
		<>
			<button
				type="button"
				aria-label={label}
				title={label}
				onClick={() => void copy()}
				data-testid={testId}
				className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
			>
				<Icon className="size-3.5" />
			</button>
			<span role="status" aria-live="polite" className="sr-only" data-testid={`${testId}-status`}>
				{status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : ""}
			</span>
		</>
	);
}
