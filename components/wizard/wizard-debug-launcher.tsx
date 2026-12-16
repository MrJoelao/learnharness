"use client";
/** Debug entry (`/?wizard=1`): mounts the wizard open on a main page. */

import { useState } from "react";
import { WizardDialog } from "./wizard-dialog";

export function WizardDebugLauncher({ initialOpen }: { initialOpen: boolean }) {
	const [open, setOpen] = useState(initialOpen);
	return <WizardDialog open={open} onClose={() => setOpen(false)} />;
}
