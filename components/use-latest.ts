import { useRef } from "react";

/** A ref that always holds this render's value (read from effects and listeners that must not re-subscribe). */
export function useLatest<T>(value: T): { readonly current: T } {
	const ref = useRef(value);
	ref.current = value;
	return ref;
}
