import { ZeroKeysPill } from "@/components/setup-cta";

/** The persistent model-setup call to action riding the composer: the zero-keys pill, or "Set up your models". */
export function SetupCta({ zeroKeys, configured, onOpen }: { zeroKeys: boolean; configured: boolean; onOpen: () => void }) {
	return (
		zeroKeys ? (
			<ZeroKeysPill onOpen={onOpen} />
		) : (
			!configured && (
				<div className="pointer-events-auto mb-2 flex justify-center">
					<button
						type="button"
						data-testid="setup-cta"
						onClick={onOpen}
						data-glass="control" className="rounded-sm border border-border bg-card px-3 py-1.5 font-ui text-xs text-foreground transition-colors hover:border-muted-foreground/50 hover:bg-accent cursor-pointer"
					>
						Set up your models
					</button>
				</div>
			)
		)
	);
}
