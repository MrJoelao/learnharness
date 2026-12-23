import { useCallback, useEffect, useRef, useState } from "react";
import type { SourceDirectory, SourceFolder, SourceEntry } from "@/src/core";
import type { OrganizationChange } from "../source-folder-tree";
import { clearOpeningPrompt } from "../opening-prompt";

export type SourceDeletion = { sources: SourceEntry[]; folders: SourceFolder[] };

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

async function readBody(response: Response, fallback: string) {
	const body = await response.json();
	if (!response.ok) throw new Error(typeof body.error === "string" ? body.error : fallback);
	return body;
}

async function fetchDirectory(signal: AbortSignal) {
	const response = await fetch("/api/graph/sources", { cache: "no-store", signal });
	if (!response.ok) throw new Error("Could not read source organization.");
	return await response.json() as SourceDirectory;
}

async function postOrganization(action: Parameters<OrganizationChange>[0]) {
	const response = await fetch("/api/graph/sources", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(action) });
	return await readBody(response, "Could not save source organization.");
}

async function requestDelete(deletion: SourceDeletion | null, deleteSessions: boolean) {
	const response = await fetch("/api/graph/sources", { method: "DELETE", headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ sourceIds: deletion?.sources.map((s) => s.id) ?? [], folderIds: deletion?.folders.map((f) => f.id) ?? [], deleteSessions }) });
	return await readBody(response, "Could not delete sources.");
}

function announceRename(action: Parameters<OrganizationChange>[0], body: SourceDirectory) {
	if (action.action !== "rename-source") return;
	const entry = body.sources.find((s) => s.id === action.id);
	window.dispatchEvent(new CustomEvent(entry?.kind === "chat" ? "lh:chat-renamed" : "lh:source-renamed", { detail: { id: action.id, title: action.name } }));
}

/** The source directory the overlay mounts: fetched on every opening, kept
 *  fresh by server events, and edited through a serialized mutation queue
 *  (a response from an older opening never overwrites a newer one). */
export function useSourceDirectory(open: boolean) {
	const [directory, setDirectory] = useState<SourceDirectory>();
	const [directoryPending, setDirectoryPending] = useState(true);
	const [directoryFailure, setDirectoryFailure] = useState("");
	const requestVersion = useRef(0);
	const directoryOpening = useRef(0);
	const directoryRequest = useRef<AbortController | null>(null);
	const mutationTail = useRef<Promise<unknown>>(Promise.resolve());

	const readDirectory = useCallback(async () => {
		const version = ++requestVersion.current;
		directoryRequest.current?.abort();
		const request = new AbortController();
		directoryRequest.current = request;
		try {
			const body = await fetchDirectory(request.signal);
			if (!request.signal.aborted && version === requestVersion.current) { setDirectory(body); setDirectoryPending(false); setDirectoryFailure(""); }
		} catch (error) { if (!request.signal.aborted && version === requestVersion.current) setDirectoryFailure(errorMessage(error)); }
	}, []);
	useEffect(() => {
		if (open) void readDirectory();
		const versionRef = requestVersion;
		const openingRef = directoryOpening;
		return () => {
			versionRef.current++;
			openingRef.current++;
			directoryRequest.current?.abort();
			directoryRequest.current = null;
			// Keep cached organization, but require fresh source kinds on EACH opening.
			setDirectoryPending(true);
		};
	}, [open, readDirectory]);

	/** Serialize this page's edits, and invalidate older notify-then-fetch reads. */
	const enqueue = <T,>(run: (opening: number) => Promise<T>) => {
		const opening = directoryOpening.current;
		const operation = mutationTail.current.catch(() => {}).then(() => run(opening));
		mutationTail.current = operation;
		return operation;
	};
	const adopt = (opening: number, body: SourceDirectory) => {
		if (opening !== directoryOpening.current) return;
		requestVersion.current++;
		setDirectory(body); setDirectoryPending(false); setDirectoryFailure("");
	};

	const changeOrganization: OrganizationChange = (action) => enqueue(async (opening) => {
		try {
			const body = await postOrganization(action);
			adopt(opening, body as SourceDirectory);
			announceRename(action, body as SourceDirectory);
			return typeof body.createdFolderId === "string" ? body.createdFolderId : undefined;
		} catch (error) { setDirectoryFailure(errorMessage(error)); throw error; }
	});

	const deleteSources = (deletion: SourceDeletion | null, deleteSessions: boolean, onDeleted: () => void) => enqueue(async (opening) => {
		let graphRevision: number | undefined;
		try {
			const body = await requestDelete(deletion, deleteSessions);
			graphRevision = body.graphRevision;
			if (deleteSessions) for (const source of deletion?.sources ?? []) if (source.kind === "chat") clearOpeningPrompt(source.id);
			adopt(opening, body as SourceDirectory);
			onDeleted();
		} finally {
			// A failed response can still follow partial disk writes.
			// Refresh graph content as well as the directory, in both home modes.
			void readDirectory();
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { graphRevision } }));
		}
	});

	return { directory, directoryPending, directoryFailure, readDirectory, changeOrganization, deleteSources };
}
