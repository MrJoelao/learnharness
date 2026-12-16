"use client";

import { createContext, useContext, useState, type ReactNode } from "react";

const AnnounceContext = createContext<(message: string) => void>(() => {});

/** The one persistent polite live region for tool-step transitions. Cards remount
 * when they settle, so a region inside a card is not reliably announced. */
export function ToolAnnouncerProvider({ children }: { children: ReactNode }) {
	const [message, setMessage] = useState("");
	return (
		<AnnounceContext.Provider value={setMessage}>
			{children}
			<div role="status" aria-live="polite" data-testid="tool-announcer" className="sr-only">{message}</div>
		</AnnounceContext.Provider>
	);
}

export const useAnnounceTool = () => useContext(AnnounceContext);
