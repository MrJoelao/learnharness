"use client";

import type { ReactNode } from "react";

export function PluginSettingsAction({ label, hint, children }: { label: ReactNode; hint: string; children: ReactNode }) {
	return <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
		<div className="min-w-0 font-prose">
			<div className="text-base font-semibold">{label}</div>
			<p className="text-sm text-muted-foreground">{hint}</p>
		</div>
		{children}
	</div>;
}
