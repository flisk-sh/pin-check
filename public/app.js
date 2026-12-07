// Everything from the checked files goes in with textContent; there is no innerHTML here.
const $ = (id) => document.getElementById(id);
const el = (tag, text, className) => {
	const node = document.createElement(tag);
	if (text) node.textContent = text;
	if (className) node.className = className;
	return node;
};
const WORD = { mutable: "Mutable", unknown: "Unknown", pinned: "Pinned", local: "Local" };

function show(report) {
	const c = report.counts;
	$("score").textContent = report.score === null ? "Score: unknown" : `Score: ${report.score} / 100`;
	$("summary").textContent = `In the files read (${report.filesRead.join(", ") || "none"}): ${c.mutable} mutable, ${c.unknown} unknown, ${c.pinned} pinned, ${c.local} local.`;
	$("findings").replaceChildren(
		...report.findings.map((f) => {
			const item = el("li");
			item.append(
				el("strong", `${WORD[f.status]}: `, f.status),
				el("code", `${f.file}${f.line ? `:${f.line}` : ""} ${f.uses}`),
				el("div", f.detail),
			);
			if (f.replacement) {
				const line = el("div");
				line.append(el("code", `uses: ${f.replacement}`));
				item.append(line);
			} else if (f.fix) item.append(el("div", f.fix));
			return item;
		}),
	);
	$("notes").replaceChildren(...report.notes.map((n) => el("li", n)));
	$("data").textContent = `Checked ${report.checkedAt.slice(0, 16).replace("T", " ")} UTC. SHAs from github.com.`;
	$("result").hidden = false;
	$("score").focus();
}

async function run(repo) {
	const button = $("form").querySelector("button");
	button.disabled = true;
	$("result").hidden = true;
	$("status").textContent = "Checking...";
	try {
		const response = await fetch(`/api/check?repo=${encodeURIComponent(repo)}`);
		const body = await response.json();
		if (!response.ok) throw new Error(body.error);
		$("status").textContent = "";
		show(body);
	} catch (error) {
		$("status").textContent = error.message || "The check failed.";
	}
	button.disabled = false;
}

$("form").addEventListener("submit", (event) => {
	event.preventDefault();
	const repo = $("repo").value.trim();
	history.replaceState(null, "", `?repo=${encodeURIComponent(repo)}`);
	run(repo);
});

const asked = new URLSearchParams(location.search).get("repo");
if (asked) {
	$("repo").value = asked;
	run(asked);
}
