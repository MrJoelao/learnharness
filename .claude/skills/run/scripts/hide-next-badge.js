// agent-browser init script (ab.sh): the Next dev badge sits over the bottom-left
// sidebar (Archive, Settings), so clicks there land on it and snapshots list it.
document.addEventListener("DOMContentLoaded", () => {
	const style = document.createElement("style");
	style.textContent = "nextjs-portal { display: none !important; }";
	document.head.append(style);
});
