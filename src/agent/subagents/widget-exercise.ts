/**
 * What the host does to a finished widget before trusting it, as an expression
 * run in the page: move every control to its ends, press every button, drag
 * what can be dragged. Handlers that throw are reported by the page itself and
 * a drawing that came out as NaN is thrown here; both fail the widget.
 *
 * Its value is the list of defects that do not: text nobody can read, text on
 * top of other text or cut off, a control that does nothing or breaks.
 * They are measured, not judged, so each threshold is set where a person would
 * not argue: a false alarm costs a needless model call and may spoil a good
 * widget.
 */
export const EXERCISE = String.raw`(async () => {
	const found = new Map();
	const report = (key, text) => { if (!found.has(key)) found.set(key, text); };
	const rest = (ms = 40) => new Promise(resolve => setTimeout(resolve, ms));
	const frame = () => new Promise(resolve => queueMicrotask(() => typeof requestAnimationFrame === "function" ? requestAnimationFrame(resolve) : setTimeout(resolve, 0)));
	const fire = input => { for (const type of ["input", "change"]) input.dispatchEvent(new Event(type, { bubbles: true })); };
	const still = document.head.appendChild(document.createElement("style"));
	still.textContent = "*{transition:none!important}";

	const faults = where => {
		for (const element of document.querySelectorAll("svg *")) for (const { name, value } of element.attributes)
			if (/\b(NaN|undefined|Infinity)\b/.test(value) && !name.startsWith("data-")) throw new Error(where + ": <" + element.localName + "> has " + name + "=\"" + value.slice(0, 80) + "\"");
	};

	const pen = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
	const colors = new Map();
	const rgba = color => {
		if (!colors.has(color)) {
			pen.clearRect(0, 0, 1, 1); pen.fillStyle = "#0000"; pen.fillStyle = color; pen.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
			colors.set(color, [r, g, b, a / 255]);
		}
		return colors.get(color);
	};
	const over = (top, under, alpha) => under.map((channel, i) => top[i] * alpha + channel * (1 - alpha));
	const luminance = color => color.map(c => (c /= 255) <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
	const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
	const opacity = element => { let all = 1; for (let at = element; at && at !== document.body; at = at.parentElement) all *= Number(getComputedStyle(at).opacity); return all; };
	const quote = text => "\"" + text.trim().slice(0, 40) + "\"";

	const look = where => {
		const page = rgba(getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() || "#16161a").slice(0, 3);
		const width = document.documentElement.clientWidth;
		for (const svg of document.querySelectorAll("svg")) {
			if (svg.parentElement.closest("svg") || !svg.getClientRects().length) continue;
			const marks = [...svg.querySelectorAll("path,rect,circle,ellipse,polygon,text")].filter(mark => !mark.closest("defs,clipPath,mask,marker,pattern,symbol")).map(element => {
				const style = getComputedStyle(element), seen = style.display === "none" || style.visibility !== "visible" ? 0 : opacity(element);
				return { element, seen, box: element.getBoundingClientRect(), fill: style.fill.startsWith("url") ? null : rgba(style.fill), alpha: seen * Number(style.fillOpacity) };
			}).filter(mark => mark.seen > .05);
			const texts = marks.map((mark, order) => ({ ...mark, order })).filter(mark => mark.element.localName === "text" && mark.element.textContent.trim() && mark.box.width);
			for (const text of texts) {
				const label = text.element.textContent;
				const x = text.box.x + text.box.width / 2, y = text.box.y + text.box.height / 2;
				let behind = page, known = true, cover = 1;
				marks.forEach((mark, order) => {
					const { element } = mark;
					if (element.localName === "text" || x < mark.box.left || x > mark.box.right || y < mark.box.top || y > mark.box.bottom) return;
					const inside = at => element.isPointInFill(new DOMPoint(at, y).matrixTransform(element.getScreenCTM().inverse()));
					if (!inside(x)) return;
					if (!mark.fill) { if (order < text.order) known = false; return; }
					const alpha = mark.fill[3] * mark.alpha;
					if (order < text.order) { behind = over(mark.fill, behind, alpha); if (alpha > .95) known = true; }
					else if (inside(text.box.left + 1) && inside(text.box.right - 1)) cover *= 1 - alpha;
				});
				if (cover < .15) report("covered " + label, where + ": the text " + quote(label) + " is hidden behind a shape drawn over it");
				else if (known && text.fill && text.alpha > .3) {
					const ratio = contrast(over(text.fill, behind, text.fill[3] * text.alpha), behind);
					if (ratio < 1.6) report("contrast " + label, where + ": the text " + quote(label) + " is nearly invisible, its colour is almost the one behind it");
				}
				const lost = Math.max(0, -text.box.left) + Math.max(0, text.box.right - width);
				if (lost > text.box.width * .25 && lost > 6) report("outside " + label, where + ": the text " + quote(label) + " is cut off at the edge of the widget");
			}
			texts.forEach((a, i) => texts.slice(i + 1).forEach(b => {
				if (Math.min(a.seen, b.seen) < .3) return;
				const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left), h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
				if (w < 4 || h < 4 || w * h < .35 * Math.min(a.box.width * a.box.height, b.box.width * b.box.height)) return;
				const [p, q] = [a.element.textContent, b.element.textContent];
				if (p === q) return;
				report("overlap " + [p, q].sort(), where + ": the texts " + quote(p) + " and " + quote(q) + " are drawn on top of each other");
			}));
		}
	};
	const settle = () => { document.documentElement.classList.remove("live"); if (typeof set === "function") set(); };
	const inspect = where => { faults(where); try { look(where); } catch { /* a check that fails says nothing about the widget */ } };
	const picture = () => [...document.body.children].filter(child => child.localName !== "script").map(child => child.outerHTML).join("") + [...document.querySelectorAll("input,select")].map(input => input.value + input.checked) + [...document.querySelectorAll("canvas")].map(canvas => canvas.toDataURL());

	await frame();
	inspect("at load");

	const grips = [...document.querySelectorAll("svg *")].filter(element => getComputedStyle(element).cursor === "grab" && !(element.parentElement && getComputedStyle(element.parentElement).cursor === "grab"));
	if (typeof S === "object" && typeof set === "function") {
		const saved = { ...S };
		let error = "";
		const catchError = event => { error = event.message; event.preventDefault(); };
		addEventListener("error", catchError);
		for (const grip of grips.slice(0, 4)) {
			if (!grip.isConnected) continue;
			const name = grip._key ?? grip.getAttribute("class") ?? grip.localName;
			const before = picture();
			let moved = false;
			error = "";
			for (const [dx, dy] of [[30, 0], [0, 30], [-30, 0], [0, -30]]) {
				const box = grip.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2;
				const send = (type, target, clientX, clientY) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, button: 0, buttons: 1, clientX, clientY }));
				send("pointerdown", grip, x, y); send("pointermove", document.body, x + dx / 2, y + dy / 2); send("pointermove", document.body, x + dx, y + dy);
				await frame();
				moved ||= picture() !== before;
				send("pointerup", document.body, x + dx, y + dy);
				if (error || moved) break;
			}
			if (error) report("drag " + name, "dragging \"" + name + "\" fails: " + error);
			else if (!moved) report("drag " + name, "dragging \"" + name + "\" changes nothing, though its cursor says it can be dragged");
			Object.assign(S, saved); set(); await frame();
		}
		removeEventListener("error", catchError);
	}

	for (const input of [...document.querySelectorAll("input[type=range]")].slice(0, 8)) {
		const before = input.value, name = input.name || input.id || "slider";
		const drawn = [];
		for (const end of ["min", "max"]) {
			input.value = input[end]; fire(input); settle(); await frame(); inspect("with " + name + " at " + end);
			drawn.push([...document.querySelectorAll("svg")].map(svg => svg.innerHTML).join("") + (document.querySelector("#kit-values")?.innerHTML ?? "") + [...document.querySelectorAll("canvas")].map(canvas => canvas.toDataURL()));
		}
		if (drawn[0] === drawn[1]) report("dead " + name, "the slider \"" + name + "\" changes nothing in the drawing");
		input.value = before; fire(input);
	}
	for (const button of [...document.querySelectorAll("button")].slice(0, 10)) { if (!button.disabled) button.click(); await frame(); inspect("after " + (button.name || button.textContent)); }
	const next = () => document.querySelector("nav[data-steps] [name=next]:not(:disabled)");
	for (let i = 0; i < 12 && next(); i++) { next().click(); await frame(); inspect("in step " + (document.querySelector("nav[data-steps] .mono")?.textContent ?? i)); }
	await rest(250);
	return [...found.values()];
})()`;
