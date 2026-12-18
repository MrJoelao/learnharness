import { useEffect, useMemo, useState } from "react";
import { chainSourceDirectory, folderEntryCheck, toggleSourceEntries } from "@/src/core";
import type { SourceDirectory, SourceEntrySelection } from "@/src/core";

const emptySelection = (): SourceEntrySelection => ({ sources: new Set(), folders: new Set() });

/** The source/folder checks of the overlay (the delete flow's own selection),
 *  pruned whenever the directory loses an entry. */
export function useEntrySelection(directory: SourceDirectory | undefined) {
	const visibleDirectory = useMemo(() => directory && chainSourceDirectory(directory), [directory]);
	const [entrySelection, setEntrySelection] = useState<SourceEntrySelection>(emptySelection);
	useEffect(() => {
		if (!visibleDirectory) return;
		setEntrySelection((previous) => {
			const sources = new Set([...previous.sources].filter((id) => visibleDirectory.sources.some((s) => s.id === id)));
			const folders = new Set([...previous.folders].filter((id) => visibleDirectory.organization.folders.some((f) => f.id === id)));
			return sources.size === previous.sources.size && folders.size === previous.folders.size ? previous : { sources, folders };
		});
	}, [visibleDirectory]);
	const selectedSources = new Set([...entrySelection.sources].filter((id) => visibleDirectory?.sources.some((s) => s.id === id)));
	const selectedFolders = new Set([...entrySelection.folders].filter((id) => directory?.organization.folders.some((f) => f.id === id)));
	const fullySelectedFolders = new Set([...selectedFolders].filter((id) => visibleDirectory && folderEntryCheck(visibleDirectory, id, { sources: selectedSources, folders: selectedFolders }).checked));
	const toggleEntries = (kind: "source" | "folder", id: string, checked: boolean) => {
		if (visibleDirectory) setEntrySelection((previous) => toggleSourceEntries(visibleDirectory, previous, kind, id, checked));
	};
	const clearEntries = () => setEntrySelection(emptySelection());
	return { selectedSources, selectedFolders, fullySelectedFolders, toggleEntries, clearEntries };
}
