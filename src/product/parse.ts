// Every `uses:` of a workflow or action file. Line based, not a YAML parser: block scalars (such as `run: |`) are
// skipped, and a form it cannot read is reported as unknown rather than ignored.
import { isName, isRef, OWNER } from "./repo";

export const MAX_LINES = 3000;
export const MAX_LINE_CHARS = 1000;

export type Uses = { file: string; line?: number; value: string } & (
	| { kind: "local" }
	| { kind: "docker"; pinned: boolean }
	| { kind: "action"; owner: string; repo: string; path: string; ref: string; pinned: boolean }
	| { kind: "unknown"; why: string }
	/** Part of the input was not read. */
	| { kind: "limit"; why: string }
);

/** The line without its YAML comment. One pass: a regex like /\s#.*$/ is quadratic on hostile lines. */
function uncomment(line: string): string {
	let quote = "";
	/** The last character that was not a space; a quote opens a string only at the start of a value. */
	let last = "";
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quote) {
			if (c === "\\" && quote === '"') i++;
			else if (c === quote) quote = "";
		} else if (c === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) return line.slice(0, i).trimEnd();
		else if ((c === '"' || c === "'") && (last === "" || ":-[{,?".includes(last))) quote = c;
		if (c !== " " && c !== "\t") last = c;
	}
	return line.trimEnd();
}

const unquote = (text: string): string =>
	(text[0] === '"' || text[0] === "'") && text.length > 1 && text.endsWith(text[0]) ? text.slice(1, -1) : text;

export function classify(file: string, line: number, value: string): Uses {
	const base = { file, line, value };
	const unknown = (why: string): Uses => ({ ...base, kind: "unknown", why });
	// "$/" is the same repository at the running commit; GitHub allows no "@ref" on it.
	if (value.startsWith("./") || value.startsWith("../") || (value.startsWith("$/") && !value.includes("@")))
		return { ...base, kind: "local" };
	if (value.startsWith("docker://")) return { ...base, kind: "docker", pinned: /@sha256:[0-9a-f]{64}$/.test(value) };
	if (value.includes("${{")) return unknown("the value is built by an expression");
	const at = value.indexOf("@");
	if (at < 0) return unknown("no @ref after the action name");
	const [owner, repo, ...rest] = value.slice(0, at).split("/");
	const ref = value.slice(at + 1);
	if (!OWNER.test(owner) || !repo || !isName(repo) || !rest.every(isName) || !isRef(ref))
		return unknown("not a valid owner/repo@ref");
	const path = rest.length ? `/${rest.join("/")}` : "";
	return { ...base, kind: "action", owner, repo, path, ref, pinned: /^[0-9a-fA-F]{40}$/.test(ref) };
}

export function parseFile(file: string, content: string): Uses[] {
	const out: Uses[] = [];
	const lines = content.split("\n", MAX_LINES + 1);
	if (lines.length > MAX_LINES)
		out.push({ file, value: "", kind: "limit", why: `only the first ${MAX_LINES} lines were read` });
	/** The column of the key that opened a block scalar; deeper lines are its text. */
	let block = -1;
	for (let i = 0; i < Math.min(lines.length, MAX_LINES); i++) {
		const line = lines[i].replace(/\r$/, "");
		const indent = line.search(/\S/);
		if (indent < 0) continue;
		if (block >= 0) {
			if (indent > block) continue;
			block = -1;
		}
		if (line[indent] === "#") continue;
		if (line.length > MAX_LINE_CHARS) {
			out.push({ file, line: i + 1, value: "", kind: "limit", why: `a line over ${MAX_LINE_CHARS} characters was not read` });
			continue;
		}
		const code = uncomment(line);
		const column = /^[\s-]*/.exec(line)![0].length;
		// [\s\S], not a dot: a dot stops at U+2028, and the failed match would backtrack over every space.
		const found = /^(["']?)uses\1\s*:(?:\s+([\s\S]*))?$/.exec(code.slice(column));
		const opensBlock = /:\s+[|>][+\-\d]*$/.test(code) || /^\s*-\s+[|>][+\-\d]*$/.test(code);
		if (opensBlock) block = column;
		if (found) {
			const value = unquote((found[2] ?? "").trim());
			if (!value || opensBlock || /^[*&{[]/.test(value))
				out.push({ file, line: i + 1, value, kind: "unknown", why: "the value is not written on the same line" });
			else out.push(classify(file, i + 1, value));
		} else if (/[{,]\s*["']?uses["']?\s*:/.test(code))
			out.push({ file, line: i + 1, value: "", kind: "unknown", why: "uses inside an inline { } map is not read" });
	}
	return out;
}
