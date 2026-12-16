import { useCallback, useEffect, useRef, useState } from "react";

export type CopyOutcome = "copied" | "failed";

/** Write text to the clipboard; never throws. A missing clipboard API or a
 *  rejected write (permission, insecure context) reads as "failed". */
export async function copyText(text: string, clipboard: Pick<Clipboard, "writeText"> | undefined = globalThis.navigator?.clipboard): Promise<CopyOutcome> {
	if (!clipboard) return "failed";
	try {
		await clipboard.writeText(text);
		return "copied";
	} catch {
		return "failed";
	}
}

const FEEDBACK_MS = 2000;

/** Copy with transient feedback: `status` is idle until a copy settles, then
 *  holds its outcome for a moment. */
export function useCopyFeedback(text: string) {
	const [status, setStatus] = useState<CopyOutcome | "idle">("idle");
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => clearTimeout(timer.current), []);
	const copy = useCallback(async () => {
		clearTimeout(timer.current);
		setStatus(await copyText(text));
		timer.current = setTimeout(() => setStatus("idle"), FEEDBACK_MS);
	}, [text]);
	return { status, copy };
}
