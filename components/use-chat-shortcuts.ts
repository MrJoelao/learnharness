import { useEffect, type RefObject } from "react";
import { DISCLOSURE_KINDS, DISCLOSURES, kbdEventForAction } from "@/src/core";
import { toggleAllDisclosures } from "@/components/disclosure-store";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import type { useOptionalInteractionLayers } from "./interaction-layers";
import type { useAppearance } from "@/components/settings/appearance";

/** The session's disclosure keyboard shortcuts: each kind's toggle-all event, honored only
 *  inside this session's interaction scope. */
export function useDisclosureShortcuts({ controller, scopeRef, expandByDefault }: {
	controller: ReturnType<typeof useOptionalInteractionLayers>;
	scopeRef: RefObject<HTMLElement | null>;
	expandByDefault: ReturnType<typeof useAppearance>["appearance"]["expandByDefault"];
}) {
	useEffect(() => {
		const unsubscribes = DISCLOSURE_KINDS.map((kind) => {
			const event = kbdEventForAction(DISCLOSURES[kind].action);
			const onToggle = (request: Event) => {
				if (!isInteractionScopeEligible(scopeRef.current, controller)) return;
				request.preventDefault();
				toggleAllDisclosures(kind, expandByDefault[kind]);
			};
			window.addEventListener(event, onToggle);
			return () => window.removeEventListener(event, onToggle);
		});
		return () => {
			for (const unsubscribe of unsubscribes) unsubscribe();
		};
	}, [controller, scopeRef, expandByDefault]);
}
