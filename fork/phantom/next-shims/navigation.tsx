import { useCallback, useEffect, useMemo, useState } from "react";

const NAV_EVENT = "phantom:navigate";
const REFRESH_EVENT = "phantom:refresh";

function emitNavigate() {
	window.dispatchEvent(new Event(NAV_EVENT));
}

function emitRefresh() {
	window.dispatchEvent(new Event(REFRESH_EVENT));
}

export function navigateTo(href: string, options?: { replace?: boolean }) {
	const url = new URL(href, window.location.origin);
	const next = `${url.pathname}${url.search}${url.hash}`;
	const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
	if (next !== current) {
		if (options?.replace) {
			window.history.replaceState(null, "", next);
		} else {
			window.history.pushState(null, "", next);
		}
		emitNavigate();
	}
}

export function useLocationSnapshot() {
	const [loc, setLoc] = useState(() => ({
		pathname: window.location.pathname,
		search: window.location.search,
	}));

	useEffect(() => {
		const sync = () => {
			setLoc((prev) =>
				prev.pathname === window.location.pathname && prev.search === window.location.search
					? prev
					: { pathname: window.location.pathname, search: window.location.search }
			);
		};
		window.addEventListener("popstate", sync);
		window.addEventListener(NAV_EVENT, sync);
		return () => {
			window.removeEventListener("popstate", sync);
			window.removeEventListener(NAV_EVENT, sync);
		};
	}, []);

	return loc;
}

export function useRefreshToken(): number {
	const [token, setToken] = useState(0);
	useEffect(() => {
		const onRefresh = () => setToken((n) => n + 1);
		window.addEventListener(REFRESH_EVENT, onRefresh);
		return () => window.removeEventListener(REFRESH_EVENT, onRefresh);
	}, []);
	return token;
}

export function usePathname(): string {
	return useLocationSnapshot().pathname;
}

export function useSearchParams(): URLSearchParams {
	const { search } = useLocationSnapshot();
	return useMemo(() => new URLSearchParams(search), [search]);
}

export function useRouter() {
	const push = useCallback((href: string) => navigateTo(href, { replace: false }), []);
	const replace = useCallback((href: string) => navigateTo(href, { replace: true }), []);
	const back = useCallback(() => window.history.back(), []);
	const forward = useCallback(() => window.history.forward(), []);
	const refresh = useCallback(() => emitRefresh(), []);
	const prefetch = useCallback((_href: string) => {}, []);
	return useMemo(
		() => ({ push, replace, back, forward, refresh, prefetch }),
		[push, replace, back, forward, refresh, prefetch]
	);
}

export function useParams(): Record<string, string> {
	const pathname = usePathname();
	return useMemo((): Record<string, string> => {
		const chatMatch = /^\/chat\/([^/]+)$/.exec(pathname);
		if (chatMatch && chatMatch[1] !== "new") return { id: decodeURIComponent(chatMatch[1]!) };
		const wsMatch = /^\/workspaces\/([^/]+)$/.exec(pathname);
		if (wsMatch) return { id: decodeURIComponent(wsMatch[1]!) };
		const pluginMatch = /^\/plugins\/([^/]+)\/([^/]+)$/.exec(pathname);
		if (pluginMatch) {
			return {
				pluginId: decodeURIComponent(pluginMatch[1]!),
				viewId: decodeURIComponent(pluginMatch[2]!),
			};
		}
		return {};
	}, [pathname]);
}

export function redirect(url: string): never {
	navigateTo(url, { replace: true });
	throw new Error(`NEXT_REDIRECT:${url}`);
}

export function notFound(): never {
	throw new Error("NEXT_NOT_FOUND");
}
