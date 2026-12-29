import React from "react";
import { navigateTo } from "./navigation.tsx";

export interface LinkProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
	href: string | { pathname?: string; query?: Record<string, string> };
	replace?: boolean;
	prefetch?: boolean;
	scroll?: boolean;
}

function resolveHref(href: LinkProps["href"]): string {
	if (typeof href === "string") return href;
	const pathname = href.pathname ?? "/";
	const qs = href.query ? new URLSearchParams(href.query).toString() : "";
	return qs ? `${pathname}?${qs}` : pathname;
}

const Link = React.forwardRef<HTMLAnchorElement, LinkProps>(function Link(
	{ href, replace, prefetch: _prefetch, scroll: _scroll, onClick, target, ...rest },
	ref
) {
	const resolved = resolveHref(href);
	return (
		<a
			ref={ref}
			href={resolved}
			target={target}
			onClick={(e) => {
				onClick?.(e);
				if (
					e.defaultPrevented ||
					e.button !== 0 ||
					e.metaKey ||
					e.ctrlKey ||
					e.shiftKey ||
					e.altKey ||
					(target && target !== "_self") ||
					/^https?:\/\//i.test(resolved) ||
					resolved.startsWith("mailto:")
				) {
					return;
				}
				e.preventDefault();
				navigateTo(resolved, { replace });
			}}
			{...rest}
		/>
	);
});

export default Link;
