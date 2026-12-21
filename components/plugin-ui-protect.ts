type PathPart = string | number | { key: string };

interface ProtectOptions<Props> {
	current(): Props;
	aborted(): boolean;
	contentRecords: readonly string[];
	admitChange?(props: Props, value: unknown): boolean;
}

function hasKey(item: unknown, key: string) {
	return item !== null && typeof item === "object" && "key" in item && item.key === key;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function step(node: unknown, part: PathPart): unknown {
	if (typeof part === "object") return Array.isArray(node) ? node.find((item: unknown) => hasKey(item, part.key)) : undefined;
	const indexable = node !== null && (typeof node === "object" || typeof node === "function");
	return indexable ? (node as Record<string | number, unknown>)[part] : undefined;
}

// Rendered rows/menu items retain their identity across synchronous reorders.
// A removed item's old control must never invoke its successor.
function identityOf(child: unknown, index: number): PathPart {
	return child !== null && typeof child === "object" && "key" in child && typeof child.key === "string" ? { key: child.key } : index;
}

function guard<Props>({ current, aborted, admitChange }: ProtectOptions<Props>, path: PathPart[]) {
	return (...args: unknown[]) => {
		if (aborted()) return;
		const rejected = path.length === 1 && path[0] === "onChange" && admitChange && !admitChange(current(), args[0]);
		if (rejected) return;
		const callback = path.reduce(step, current() as unknown);
		return typeof callback === "function" ? callback(...args) : undefined;
	};
}

function protectValue<Props>(options: ProtectOptions<Props>, value: unknown, path: PathPart[]): unknown {
	if (typeof value === "function" && String(path.at(-1)).startsWith("on")) return guard(options, path);
	if (Array.isArray(value)) return value.map((child: unknown, index) => protectValue(options, child, [...path, identityOf(child, index)]));
	if (!isPlainRecord(value)) return value;
	// Content dictionaries have arbitrary author-defined keys. An "on..." cell is a mount function, not an event callback.
	return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, options.contentRecords.includes(key) ? child : protectValue(options, child, [...path, key])]));
}

/** Wraps every `on*` callback so it resolves the latest controlled props at call time,
 * even when update() happens inside an async callback before React's next render. */
export function createProtector<Props>(options: ProtectOptions<Props>) {
	return (value: unknown) => protectValue(options, value, []);
}
