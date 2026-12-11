"use client";

import { usePlugins } from "@/components/plugins";
import { Button } from "@/components/ui/button";

export const PLUGIN_TRUST_WARNING = "Community plugins run unreviewed third-party code. They are not sandboxed and can read or change local files, including your chats and credentials, and make network requests.";

/** Restricted-mode state shared by the list banner and Advanced. Community plugins are only known once the first response arrives. */
export function useRestrictedMode() {
	const { manager, snapshot } = usePlugins();
	const allowed = snapshot.communityEnabled === true;
	const restricted = !snapshot.loading && !allowed;
	const busy = snapshot.loading || !!snapshot.communityChanging || (!allowed && (!!snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)));
	return { allowed, restricted, busy, setEnabled: (enabled: boolean) => void manager?.setCommunityEnabled(enabled), canAct: !!manager && !busy };
}

export function RestrictedModeTrustNotice({ className }: { className?: string }) {
	return <div className={className}>
		<p>{PLUGIN_TRUST_WARNING}</p>
		<p>Exiting restricted mode resumes any plugins you previously enabled.</p>
	</div>;
}

export function RestrictedModeRetry({ className }: { className?: string }) {
	const { manager, snapshot } = usePlugins();
	if (!snapshot.communityModeError) return null;
	return <div role="alert" className={className}>
		<p>{snapshot.communityModeError}</p>
		<Button variant="outline" size="sm" disabled={!manager || snapshot.communityChanging} onClick={() => void manager?.setCommunityEnabled(false)}>Retry saving Restricted mode</Button>
	</div>;
}
