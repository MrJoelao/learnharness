import type { DemoResult, LhViewMessage, SubagentArtifactData, SubagentResultMeta } from "@/src/core";

/** A figure or demo opened in the right panel. Keyed by the creating tool
 *  call, which outlives the steer message that delivers the artifact. */
export interface ArtifactRef {
	toolCallId: string;
	kind: "visual" | "demo";
	title: string;
}

export type ArtifactView =
	/** The tool call exists but its result has not been delivered yet. */
	| { status: "loading" }
	/** Neither the call nor its result is in the conversation (rewound). */
	| { status: "stale" }
	| { status: "ready"; messageId: string; kind: "visual" | "demo"; output: unknown; inverted: boolean };

const steerData = (message: LhViewMessage) =>
	message.parts.find((part) => part.type === "data-subagent-artifact")?.data as SubagentArtifactData | undefined;

const steerToolCallId = (message: LhViewMessage) =>
	(message.metadata as { subagentResult?: SubagentResultMeta } | undefined)?.subagentResult?.toolCallId;

export function resolveArtifact(messages: readonly LhViewMessage[], ref: ArtifactRef): ArtifactView {
	for (const message of messages) {
		const data = steerData(message);
		if (data && data.kind === ref.kind && steerToolCallId(message) === ref.toolCallId) {
			return { status: "ready", messageId: message.id, kind: ref.kind, output: data.result, inverted: data.ui?.inverted ?? false };
		}
	}
	const called = messages.some((message) => message.parts.some((part) => (part as { toolCallId?: string }).toolCallId === ref.toolCallId));
	return { status: called ? "loading" : "stale" };
}

/** The title shown on the panel tab. */
export function artifactTitle(kind: ArtifactRef["kind"], output: unknown): string {
	return kind === "demo" ? (output as DemoResult | undefined)?.title || "Interactive demo" : "Figure";
}

export const ARTIFACT_MESSAGE_ATTR = "data-artifact-message";
export const ARTIFACT_HIGHLIGHT_ATTR = "data-artifact-highlight";
const HIGHLIGHT_MS = 1600;

/** Scroll the transcript to a delivered artifact and flash it. Returns false
 *  when the message is not in the DOM. */
export function revealArtifactMessage(root: ParentNode, messageId: string): boolean {
	const target = Array.from(root.querySelectorAll<HTMLElement>(`[${ARTIFACT_MESSAGE_ATTR}]`))
		.find((element) => element.getAttribute(ARTIFACT_MESSAGE_ATTR) === messageId);
	if (!target) return false;
	target.scrollIntoView?.({ block: "center", behavior: "smooth" });
	target.setAttribute(ARTIFACT_HIGHLIGHT_ATTR, "");
	setTimeout(() => target.removeAttribute(ARTIFACT_HIGHLIGHT_ATTR), HIGHLIGHT_MS);
	return true;
}
