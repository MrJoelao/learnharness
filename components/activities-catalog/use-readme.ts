import { useEffect, useMemo, useRef, useState } from "react";
import type { PluginModeMetadata } from "@/src/core";
import type { PluginCardData } from "./catalog-model";

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The plugin's README from the server, or null when the request fails or the README is blank. */
async function fetchPluginReadme(pluginId: string): Promise<string | null> {
	try {
		const res = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/readme`);
		if (!res.ok) return null;
		const data = await res.json();
		return data?.readme && typeof data.readme === "string" && data.readme.trim() ? data.readme : null;
	} catch {
		return null;
	}
}

export function modeReadmeFallback(mode: PluginModeMetadata): string {
	return [
		`# ${mode.name}`,
		``,
		mode.description,
		``,
		`**Topic:** ${mode.category}  `,
		mode.difficulty ? `**Difficulty:** ${capitalize(mode.difficulty)}  ` : null,
		mode.activityType ? `**Activity:** ${capitalize(mode.activityType)}  ` : null,
		``,
		mode.capabilities && mode.capabilities.length > 0
			? `### Capabilities\n${mode.capabilities.map(c => `- ${c}`).join("\n")}\n`
			: null,
		mode.tags && mode.tags.length > 0
			? `### Topics & Tags\n${mode.tags.map(t => `\`#${t}\``).join(" ")}\n`
			: null,
	].filter(Boolean).join("\n");
}

export function pluginReadmeFallback(card: PluginCardData): string {
	return [`# ${card.pluginName}`, ``, card.description].join("\n");
}

/** README dialog state for both mode and plugin cards; only the latest request may write results. */
export function useReadme({
	pluginCards,
	wasPullingRef,
}: {
	pluginCards: readonly PluginCardData[];
	wasPullingRef: { current: boolean };
}) {
	const [selectedReadmeMode, setSelectedReadmeMode] = useState<PluginModeMetadata | null>(null);
	const [selectedPluginRef, setSelectedPluginRef] = useState<{ pluginId: string; key: string } | null>(null);
	const readmeRequestRef = useRef(0);
	const [readmeContent, setReadmeContent] = useState<string | null>(null);
	const [isLoadingReadme, setIsLoadingReadme] = useState(false);
	const [isLaunchPillVisible, setIsLaunchPillVisible] = useState(true);

	const selectedPluginCard = useMemo(
		() => selectedPluginRef ? pluginCards.find(c => c.pluginId === selectedPluginRef.pluginId && c.key === selectedPluginRef.key) ?? null : null,
		[pluginCards, selectedPluginRef],
	);
	useEffect(() => {
		if (selectedPluginRef && !selectedPluginCard) setSelectedPluginRef(null);
	}, [selectedPluginRef, selectedPluginCard]);

	const handleReadmeScroll = (e: React.UIEvent<HTMLDivElement>) => {
		const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;

		if (scrollHeight <= clientHeight + 20) {
			setIsLaunchPillVisible(true);
			return;
		}

		const isAtTop = scrollTop <= 25;
		const isAtBottom = scrollTop + clientHeight >= scrollHeight - 35;

		setIsLaunchPillVisible(isAtTop || isAtBottom);
	};

	const loadReadme = async (requestId: number, pluginId: string, fallback: string) => {
		const text = await fetchPluginReadme(pluginId);
		if (requestId !== readmeRequestRef.current) return;
		setIsLoadingReadme(false);
		setReadmeContent(text ?? fallback);
	};

	const handleOpenReadme = async (mode: PluginModeMetadata) => {
		if (wasPullingRef.current) return;
		const requestId = ++readmeRequestRef.current;
		setSelectedReadmeMode(mode);
		setIsLaunchPillVisible(true);
		if (mode.readme) {
			setIsLoadingReadme(false);
			setReadmeContent(mode.readme);
			return;
		}
		setIsLoadingReadme(true);
		setReadmeContent(null);
		await loadReadme(requestId, mode.pluginId, modeReadmeFallback(mode));
	};

	const handleOpenPluginReadme = async (card: PluginCardData) => {
		if (wasPullingRef.current) return;
		const requestId = ++readmeRequestRef.current;
		setSelectedReadmeMode(null);
		setSelectedPluginRef({ pluginId: card.pluginId, key: card.key });
		setIsLaunchPillVisible(true);
		setIsLoadingReadme(true);
		setReadmeContent(null);
		await loadReadme(requestId, card.pluginId, pluginReadmeFallback(card));
	};

	return {
		selectedReadmeMode,
		selectedPluginCard,
		readmeContent,
		isLoadingReadme,
		isLaunchPillVisible,
		closeModeReadme: () => setSelectedReadmeMode(null),
		closePluginReadme: () => setSelectedPluginRef(null),
		handleReadmeScroll,
		handleOpenReadme,
		handleOpenPluginReadme,
	};
}
