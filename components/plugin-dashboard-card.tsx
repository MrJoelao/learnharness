"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PluginDashboardCardSize } from "@/src/core";
import type { FrontendPlugin, RegisteredDashboardCard } from "@/components/plugin-manager";

export function activePluginDashboardCards(plugins: readonly FrontendPlugin[]): RegisteredDashboardCard[] {
	return plugins.flatMap((plugin) =>
		plugin.info.enabled && plugin.phase === "active" ? [...(plugin.dashboardCards ?? [])] : [],
	);
}

export function PluginDashboardCardMount({
	card,
	size,
}: {
	card: RegisteredDashboardCard;
	size: PluginDashboardCardSize;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const sizeRef = useRef<PluginDashboardCardSize>(size);
	const listenersRef = useRef(new Set<(next: PluginDashboardCardSize) => void>());
	const [error, setError] = useState<string>();

	useEffect(() => {
		sizeRef.current = size;
		for (const listener of [...listenersRef.current]) listener(size);
	}, [size]);

	useLayoutEffect(() => {
		const root = containerRef.current;
		if (!root) return;
		setError(undefined);
		const off = card.mount(
			root,
			{
				readSize: () => sizeRef.current,
				subscribeSize: (listener) => {
					listenersRef.current.add(listener);
					return () => {
						listenersRef.current.delete(listener);
					};
				},
			},
			setError,
		);
		return () => {
			off();
		};
	}, [card]);

	return (
		<div
			data-plugin-dashboard-card={card.key}
			data-card-size={size}
			className="min-w-0 flex-1"
		>
			<div ref={containerRef} className="min-w-0" />
			{error && (
				<p role="status" className="mt-2 text-xs text-destructive">
					{card.title}: {error}
				</p>
			)}
		</div>
	);
}
