"use client";

import { openModelPicker } from "@/components/setup-cta";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { Button } from "@/components/ui/button";
import { classifyTurnError, type TurnErrorAction, type TurnErrorInput } from "@/src/core";

const ACTION_LABEL: Record<TurnErrorAction, string> = {
	retry: "Retry",
	openProviders: "Open Providers",
	switchModel: "Switch model",
};

/** A failed turn: plain cause, the recovery actions, and the sanitized diagnostics collapsed. */
export function TurnErrorNotice({ onRetry, ...input }: TurnErrorInput & { onRetry: () => void }) {
	const { open: openSettings } = useSettingsDialog();
	const view = classifyTurnError(input);
	const run: Record<TurnErrorAction, () => void> = {
		retry: onRetry,
		openProviders: () => openSettings("keys"),
		switchModel: openModelPicker,
	};
	return (
		<div role="alert" data-testid="turn-error" data-error-kind={view.kind} className="flex flex-col gap-2 rounded-lg border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
			<div className="flex items-center justify-between gap-3">
				<span>{view.message}</span>
				<span className="flex shrink-0 gap-2">
					{view.actions.map((action) => (
						<Button key={action} variant="outline" size="xs" data-testid={action === "retry" ? "retry-failed-turn" : `turn-error-${action}`} onClick={run[action]}>
							{ACTION_LABEL[action]}
						</Button>
					))}
				</span>
			</div>
			{view.details.length > 0 && (
				<details data-testid="turn-error-details" className="text-xs text-muted-foreground">
					<summary className="cursor-pointer select-none">Details</summary>
					<dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
						{view.details.map(({ label, value }) => (
							<div key={label} className="contents">
								<dt>{label}</dt>
								<dd className="break-words">{value}</dd>
							</div>
						))}
					</dl>
				</details>
			)}
		</div>
	);
}
