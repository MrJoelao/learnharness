import { clearOpeningPrompt, OPENING_PROMPT_FAILURE, stashOpeningPrompt } from "./opening-prompt";
import { ClipboardImageDraft } from "./clipboard-images";

interface SessionCreation {
	title: string;
	kind?: "practice";
	folderId?: string;
	styleId?: string;
	graphContext?: {
		propositions: readonly {
			id: string;
			name: string;
			statement: string;
			retestKind?: "hypercorrection";
		}[];
	};
}

/** Per source-composer instance. Retain a successful creation if storage
 * fails, so an unchanged retry does not create another empty session.
 * Changed text/context/settings is a different start, not a stale title.
 */
export class SessionStarter {
	private created?: { identity: string; id: string };

	async start(body: SessionCreation, fetchLike: typeof fetch, settingsIdentity?: string, images: readonly File[] = [], signal?: AbortSignal, documents: readonly File[] = []): Promise<string> {
		signal?.throwIfAborted();
		const identity = JSON.stringify([body, settingsIdentity, documents.map((file) => [file.name, file.size, file.lastModified])]);
		if (this.created?.identity !== identity) {
			if (this.created) clearOpeningPrompt(this.created.id);
			this.created = undefined;
			const form = documents.length ? new FormData() : null;
			if (form) {
				form.set("request", JSON.stringify(body));
				for (const file of documents) form.append("files", file, file.name);
			}
			const res = await fetchLike("/api/chats", {
				method: "POST",
				...(form ? {} : { headers: { "Content-Type": "application/json" } }),
				body: form ?? JSON.stringify(body),
				signal,
			});
			if (!res.ok) throw new Error(OPENING_PROMPT_FAILURE);
			const result = await res.json() as { id?: unknown };
			// The server may finish creation after the caller has left. It no
			// longer owns a handoff, even if the late response was successful.
			signal?.throwIfAborted();
			if (typeof result.id !== "string" || !/^[A-Za-z0-9_-]+$/.test(result.id)) throw new Error(OPENING_PROMPT_FAILURE);
			this.created = { identity, id: result.id };
		}
		// The source keeps its own draft on creation/storage failure. The
		// destination owns this opening snapshot across the client navigation.
		const imageDraft = images.length ? new ClipboardImageDraft() : undefined;
		imageDraft?.add(images);
		if (!stashOpeningPrompt(this.created.id, body.title, false, imageDraft)) throw new Error(OPENING_PROMPT_FAILURE);
		return `/chat/${this.created.id}`;
	}
}
