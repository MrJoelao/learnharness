import type { ImageContent } from "@earendil-works/pi-ai";
import type { LhViewPart } from "@/src/core";

export function imagesOfParts(parts: readonly LhViewPart[]): ImageContent[] {
	return parts.filter((part) => part.type === "image").map((part) => ({ type: "image", data: part.data as string, mimeType: part.mimeType as string }));
}

/** The learner message a transcript ends on with no reply after it: what a fork
 * opens on, carrying its images so a resend keeps them. */
export function trailingLearnerMessage(messages: readonly { id: string; role: string; parts: readonly LhViewPart[] }[]): { id: string; text: string; images: ImageContent[] } | null {
	const last = messages.at(-1);
	if (last?.role !== "user") return null;
	return { id: last.id, text: last.parts.filter((p) => p.type === "text").map((p) => p.text).join("\n"), images: imagesOfParts(last.parts) };
}
