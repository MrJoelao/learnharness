export interface ComposerOriginRect {
	top: number;
	left: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
	radius: string;
	borderColor?: string;
	borderWidth?: string;
	boxShadow?: string;
}

export function measureComposerOrigin(element: HTMLElement | null): ComposerOriginRect | null {
	if (!element) return null;
	const rect = element.getBoundingClientRect();
	const style = getComputedStyle(element);
	return {
		top: rect.top,
		left: rect.left,
		right: rect.right,
		bottom: rect.bottom,
		width: rect.width,
		height: rect.height,
		radius: style.borderTopLeftRadius || "16px",
		borderColor: style.borderTopColor || undefined,
		borderWidth: style.borderTopWidth || undefined,
		boxShadow: style.boxShadow || "none",
	};
}
