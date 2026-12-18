import { useEffect, useRef, useState } from "react";

/** Topic/difficulty popovers plus the page-level Cmd/Ctrl+K and Escape shortcuts. */
export function useFilterMenus() {
	const searchInputRef = useRef<HTMLInputElement>(null);
	const topicMenuRef = useRef<HTMLDivElement>(null);
	const diffMenuRef = useRef<HTMLDivElement>(null);
	const [isTopicOpen, setIsTopicOpen] = useState(false);
	const [isDiffOpen, setIsDiffOpen] = useState(false);

	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
				e.preventDefault();
				e.stopPropagation();
				searchInputRef.current?.focus();
			} else if (e.key === "Escape") {
				setIsTopicOpen(false);
				setIsDiffOpen(false);
			}
		};
		const handleMouseDown = (e: MouseEvent) => {
			if (topicMenuRef.current && !topicMenuRef.current.contains(e.target as Node)) {
				setIsTopicOpen(false);
			}
			if (diffMenuRef.current && !diffMenuRef.current.contains(e.target as Node)) {
				setIsDiffOpen(false);
			}
		};
		window.addEventListener("keydown", handleKeyDown, true);
		document.addEventListener("mousedown", handleMouseDown);
		return () => {
			window.removeEventListener("keydown", handleKeyDown, true);
			document.removeEventListener("mousedown", handleMouseDown);
		};
	}, []);

	return { searchInputRef, topicMenuRef, diffMenuRef, isTopicOpen, setIsTopicOpen, isDiffOpen, setIsDiffOpen };
}
