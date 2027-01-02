"use client";

import { useEffect, useRef } from "react";
import type { Dictation } from "@/components/dictation";
import { cn } from "@/lib/utils";

const SHELLDESK_METER_CELLS = Array.from({ length: 40 }, (_, index) => index);

export function ShellDeskDictationMeter({
	dictation,
	className,
	testId,
}: {
	dictation: Dictation;
	className?: string;
	testId?: string;
}) {
	const meterRef = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const meter = meterRef.current;
		if (!meter) return;
		const bars = Array.from(meter.querySelectorAll("span"));
		const levels = new Uint8Array(bars.length).fill(2);
		const id = window.setInterval(() => {
			if (document.visibilityState !== "visible") return;
			const normalized = Math.min(1, Math.max(0, dictation.levelRef.current * 3.5));
			const next = 2 + Math.round(normalized * 14);
			bars.forEach((bar, index) => {
				const height = levels[index + 1] ?? next;
				if (levels[index] !== height) bar.style.scale = `1 ${height / 16}`;
				levels[index] = height;
			});
		}, 60);
		return () => window.clearInterval(id);
	}, [dictation.levelRef]);

	return (
		<div
			role="status"
			aria-label="Recording voice input"
			data-testid={testId}
			className={cn("lh-shelldesk-dictation-bar flex min-w-0 flex-1 items-center gap-2", className)}
		>
			<span aria-hidden="true" className="lh-shelldesk-dictation-dot size-1.5 shrink-0 rounded-full bg-destructive" />
			<div ref={meterRef} aria-hidden="true" className="lh-shelldesk-dictation-meter flex h-4 min-w-0 flex-1 items-center gap-[2px]">
				{SHELLDESK_METER_CELLS.map((index) => (
					<span
						key={index}
						className="h-full min-w-0 flex-1 rounded-full bg-destructive/70"
						style={{ scale: "1 0.125", ["--i" as string]: index }}
					/>
				))}
			</div>
		</div>
	);
}
