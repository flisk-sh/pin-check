// Everything from the checked files goes in as text; there is no innerHTML here.
const $ = (id) => document.getElementById(id);
const el = (tag, className, ...children) => {
	const node = document.createElement(tag);
	if (className) node.className = className;
	node.append(...children);
	return node;
};
const WORD = { mutable: "can move", unknown: "unknown", pinned: "pinned", local: "local" };
const bar = (width) => {
	const node = el("span", "sk");
	node.style.width = `${width}%`;
	return node;
};

/** A line of a file: its number, a sign for a removed or added line, and the text. */
const line = (kind, number, sign, ...text) => el("div", `line ${kind}`, el("span", "no", String(number ?? "")), el("span", "sign", sign), el("code", "", ...text));

/** One file as an editor shows it, with the lines to change as a diff. */
function file(name, findings) {
	const open = findings.filter((f) => f.status === "mutable" || f.status === "unknown").length;
	const box = el("div", "card file", el("div", "bar", el("h3", "", name), el("span", open ? "mutable" : "pinned", open ? `${open} to look at` : "Nothing to change")));
	const lines = el("div", "lines");
	for (const f of findings) {
		if (f.replacement) {
			lines.append(line("del", f.line, "-", `uses: ${f.uses}`), line("add", f.line, "+", `uses: ${f.replacement}`));
			lines.append(el("p", "why", f.detail));
			continue;
		}
		lines.append(line(f.status, f.line, "", f.uses ? `uses: ${f.uses} ` : "", el("span", `tag ${f.status}`, WORD[f.status])));
		if (f.fix) lines.append(el("p", "why", `${f.detail} ${f.fix}`));
	}
	box.append(lines);
	const fixes = findings.filter((f) => f.replacement);
	if (fixes.length) {
		const copy = el("button", "copy", "Copy the new lines");
		copy.type = "button";
		copy.addEventListener("click", async () => {
			await navigator.clipboard.writeText([...new Set(fixes.map((f) => `uses: ${f.replacement}`))].join("\n"));
			copy.textContent = "Copied";
		});
		box.append(el("div", "end", copy));
	}
	return box;
}

/** The same picture before a repository is there: grey lines, moving while a check runs. */
function placeholders(waiting) {
	const box = (widths) => {
		const lines = el("div", "lines");
		for (const [i, w] of widths.entries()) lines.append(line(i % 3 === 1 ? "del" : i % 3 === 2 ? "add" : "", i + 1, ["", "-", "+"][i % 3], bar(w)));
		return el("div", `card file${waiting ? " wait" : ""}`, el("div", "bar", bar(34)), lines);
	};
	const boxes = [box([38, 46, 88, 52, 40, 82]), box([30, 50, 92])];
	for (const b of boxes) b.setAttribute("aria-hidden", "true");
	$("shown").replaceChildren(...boxes);
}

function show(report) {
	const c = report.counts;
	const files = Map.groupBy(report.findings, (f) => f.file);
	const boxes = [...files].map(([name, findings]) => file(name, findings));
	// The findings come worst first, so the files do too.
	$("shown").replaceChildren(...(boxes.length ? boxes : [el("p", "card none", report.filesRead.length ? "These files use no actions." : "No workflow file was found under the names this check tries.")]));
	$("score").replaceChildren(...(report.score === null ? ["Not scored"] : [el("b", "", String(report.score)), " of 100"]));
	$("facts").textContent = `${c.mutable} can move, ${c.unknown} unknown, ${c.pinned} pinned, ${c.local} local. Checked ${report.checkedAt.slice(0, 16).replace("T", " ")} UTC.`;
	$("notes").replaceChildren(el("li", "", `Files: ${report.filesRead.join(", ") || "none"}.`), ...report.notes.map((n) => el("li", "", n)));
	$("verdict").hidden = $("about").hidden = false;
	$("score").focus({ preventScroll: true });
}

async function run(repo) {
	const buttons = document.querySelectorAll(".btn, .try button");
	for (const b of buttons) b.disabled = true;
	$("verdict").hidden = $("about").hidden = true;
	$("status").textContent = "Checking...";
	placeholders(true);
	try {
		const response = await fetch(`/api/check?repo=${encodeURIComponent(repo)}`);
		const body = await response.json();
		if (!response.ok) throw new Error(body.error);
		$("status").textContent = "";
		show(body);
	} catch (error) {
		placeholders();
		$("status").textContent = error.message || "The check failed.";
	}
	for (const b of buttons) b.disabled = false;
}

function ask(repo) {
	$("repo").value = repo;
	history.replaceState(null, "", `?repo=${encodeURIComponent(repo)}`);
	run(repo);
}
$("form").addEventListener("submit", (event) => {
	event.preventDefault();
	ask($("repo").value.trim());
});
for (const button of document.querySelectorAll("[data-try]")) button.addEventListener("click", () => ask(button.dataset.try));

const asked = new URLSearchParams(location.search).get("repo");
if (asked) ask(asked);
else placeholders();
