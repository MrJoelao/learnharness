import { useCallback, useEffect, useMemo, useState } from "react";

const NAV_EVENT = "phantom:navigate";

function emitNavigate() {
	window.dispatchEvent(new Event(NAV_EVENT));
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
	const refresh = useCallback(() => emitNavigate(), []);
	const prefetch = useCallback((_href: string) => {}, []);
	return useMemo(
		() => ({ push, replace, back, forward, refresh, prefetch }),
		[push, replace, back, forward, refresh, prefetch]
	);
}

export function useParams(): Record<string, string> {
	return {};
}

export function redirect(url: string): never {
	navigateTo(url, { replace: true });
	throw new Error(`NEXT_REDIRECT:${url}`);
}

export function notFound(): never {
	throw new Error("NEXT_NOT_FOUND");
}
