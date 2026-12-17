// agent-browser init script (ab.sh): the Next dev indicator sits over the bottom-left
// sidebar (Archive, Settings), so clicks there land on it and snapshots list it.
// Only the indicator is hidden; the error overlay in the same shadow root stays visible.
new MutationObserver((_, observer) => {
	const root = document.querySelector("nextjs-portal")?.shadowRoot;
	if (!root) return;
	const style = document.createElement("style");
	style.textContent = "#devtools-indicator { display: none !important; }";
	root.append(style);
	observer.disconnect();
}).observe(document, { childList: true, subtree: true });
