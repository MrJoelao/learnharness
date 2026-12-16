"use client";
/** The wizard in a modal: HostDialog frame + the shell over the injected steps
 *  (default: the app's own list). */

import { XIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { WizardShell, type WizardStep } from "./wizard-shell";
import { TutorVoiceStep } from "./tutor-voice-step";

export const WIZARD_STEPS: readonly WizardStep[] = [
	{ id: "tutor-voice", title: "Tutor voice", Component: TutorVoiceStep },
];

export function WizardDialog({ open, onClose, steps = WIZARD_STEPS }: { open: boolean; onClose: () => void; steps?: readonly WizardStep[] }) {
	return (
		<HostDialog open={open} onClose={() => { onClose(); return "closed"; }} aria-label="Personalize your tutor"
			backdropProps={{ className: "fixed inset-0 z-50 flex items-center justify-center lh-scrim", "data-testid": "wizard-backdrop" }}
			frame={<div data-testid="wizard-dialog" className="settings-dialog-pop flex max-h-[85vh] supports-[height:1dvh]:max-h-[85dvh] w-[560px] max-w-[90vw] flex-col overflow-hidden rounded-md border border-border lh-surface-raised" onClick={(e) => e.stopPropagation()} />}>
			<header className="flex h-15 shrink-0 items-center gap-3 border-b border-border px-6">
				<h2 className="font-title text-2xl tracking-tight">Personalize your tutor</h2>
				<button type="button" aria-label="Close wizard" data-testid="wizard-close" onClick={onClose} className="ml-auto flex items-center justify-center rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground">
					<XIcon className="size-4" />
				</button>
			</header>
			<WizardShell steps={steps} onDone={onClose} />
		</HostDialog>
	);
}
