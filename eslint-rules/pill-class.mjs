import { classContextVisitor, splitClasses, splitVariant, targetsOtherElement } from "./class-strings.mjs";

/**
 * lh/pill-class — docs/pill-buttons.md.
 *
 * A class list that makes its own element fully rounded (`rounded-full`,
 * `rounded-[9999px]`) and gives it horizontal padding (`px-*`, `pl-*`,
 * `pr-*`, `ps-*`, `pe-*`, except `-0`) is a text pill with hand-picked
 * padding: it must use `.lh-pill` instead.
 *
 * Out of scope, per the doc: icon circles, dots, spinners, sliders and
 * toggles. They carry no horizontal padding, or they are sized as a square
 * (`size-*`, `aspect-square`), so they never match.
 *
 * A class list that already uses `lh-pill` must not add `h-*`, `px-*`,
 * `py-*` or `rounded-*` (the doc's Usage section).
 *
 * Variants that style another element (`*:`, `[&>span]:`,
 * `[&::-webkit-slider-thumb]:`) are ignored; `hover:`, `sm:` and the like
 * style the element itself and count.
 */

const FULLY_ROUNDED = /^rounded-(full|\[(9{3,}|\d{4,})px\])$/;
const HORIZONTAL_PADDING = /^(px|pl|pr|ps|pe)-(?!0$)/;
const SQUARE = /^(size-|aspect-square$)/;
const FORBIDDEN_WITH_PILL = /^(h|px|py|rounded)-|^rounded$/;

function selfUtilities(pieces) {
	const utilities = [];
	for (const piece of pieces) {
		for (const token of splitClasses(piece.value)) {
			const { variants, utility } = splitVariant(token);
			if (!targetsOtherElement(variants)) utilities.push(utility);
		}
	}
	return utilities;
}

/** @type {import("eslint").Rule.RuleModule} */
export default {
	meta: {
		type: "problem",
		docs: {
			description: "Fully rounded elements that hold text use the .lh-pill class (docs/pill-buttons.md).",
		},
		schema: [],
		messages: {
			useLhPill:
				"Fully rounded element with hand-picked horizontal padding ({{padding}}): use the `lh-pill` class instead of `rounded-full` + padding. See docs/pill-buttons.md.",
			pillOverride:
				"`lh-pill` sets height, padding and radius itself: remove `{{utility}}` (set the height with `[--pill:…]`). See docs/pill-buttons.md.",
		},
	},
	create(context) {
		return classContextVisitor((node, pieces) => {
			const utilities = selfUtilities(pieces);
			if (utilities.includes("lh-pill")) {
				const override = utilities.find((u) => FORBIDDEN_WITH_PILL.test(u));
				if (override) context.report({ node, messageId: "pillOverride", data: { utility: override } });
				return;
			}
			if (!utilities.some((u) => FULLY_ROUNDED.test(u))) return;
			if (utilities.some((u) => SQUARE.test(u))) return;
			const padding = utilities.find((u) => HORIZONTAL_PADDING.test(u));
			if (padding) context.report({ node, messageId: "useLhPill", data: { padding } });
		});
	},
};
