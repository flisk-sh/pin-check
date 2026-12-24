// The GitHub Action: every `uses:` in this checkout to SARIF. It reuses the Worker's parser and ref reader, but runs
// on the caller's runner, so it reads every workflow file and asks git itself for the commits.
import { appendFileSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseFile, type Uses } from "../src/product/parse";
import { type Resolution, scanner } from "../src/product/resolve";

type Action = Extract<Uses, { kind: "action" }>;
/** `git ls-remote` output for a repository, or undefined when it cannot be read. */
export type ListRefs = (owner: string, repo: string) => string | undefined;

const PATTERNS = [".github/workflows/*.{yml,yaml}", "**/action.{yml,yaml}"];

export function findFiles(root: string): string[] {
	const found = new Set<string>();
	for (const pattern of PATTERNS)
		for (const path of new Bun.Glob(pattern).scanSync({ cwd: root, dot: true }))
			if (!/(^|\/)(node_modules|\.git)\//.test(path) && statSync(join(root, path)).size <= 1_000_000) found.add(path);
	return [...found].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
}

export const gitRefs: ListRefs = (owner, repo) => {
	const run = Bun.spawnSync(["git", "ls-remote", "--heads", "--tags", `https://github.com/${owner}/${repo}`], {
		// A private repository must fail, not wait for a password.
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
		timeout: 30_000,
	});
	return run.success ? run.stdout.toString() : undefined;
};

function resolveAll(uses: Action[], list: ListRefs): Map<Action, Resolution> {
	const repos = new Map<string, Action[]>();
	for (const u of uses) {
		const key = `${u.owner}/${u.repo}`.toLowerCase();
		repos.set(key, [...(repos.get(key) ?? []), u]);
	}
	const out = new Map<Action, Resolution>();
	for (const group of repos.values()) {
		const text = list(group[0].owner, group[0].repo);
		const scan = scanner([...new Set(group.map((u) => u.ref))]);
		scan.push(`${(text ?? "").replaceAll("\t", " ")}\n`);
		const refs = scan.result(true);
		for (const u of group) out.set(u, text === undefined ? { why: "the repository could not be read" } : refs[u.ref]);
	}
	return out;
}

const RULES = [
	{ id: "unpinned-action", level: "warning", text: "Action or reusable workflow referenced by a tag or branch" },
	{ id: "unpinned-image", level: "warning", text: "Docker image without a digest" },
	{ id: "unread-uses", level: "note", text: "A uses: value that could not be checked" },
];

export function scan(root: string, list: ListRefs = gitRefs) {
	const files = findFiles(root);
	const uses = files.flatMap((file) => parseFile(file, readFileSync(join(root, file), "utf8")));
	const mutable = uses.filter((u): u is Action => u.kind === "action" && !u.pinned);
	const resolved = resolveAll(mutable, list);
	const results = uses.flatMap((u) => {
		let rule: string;
		let message: string;
		if (u.kind === "action" && !u.pinned) {
			const answer = resolved.get(u)!;
			rule = "unpinned-action";
			message =
				"sha" in answer
					? `${u.value} can move. Write: uses: ${u.owner}/${u.repo}${u.path}@${answer.sha} # ${u.ref}`
					: `${u.value} is not pinned to a commit SHA. Current commit unknown: ${answer.why}.`;
		} else if (u.kind === "docker" && !u.pinned) {
			rule = "unpinned-image";
			message = `${u.value} has no @sha256: digest, so its tag can move.`;
		} else if (u.kind === "unknown" || u.kind === "limit") {
			rule = "unread-uses";
			message = `Not checked: ${u.why}.`;
		} else return [];
		return [
			{
				ruleId: rule,
				level: RULES.find((r) => r.id === rule)!.level,
				message: { text: message },
				locations: [
					{ physicalLocation: { artifactLocation: { uri: encodeURI(u.file) }, region: { startLine: u.line ?? 1 } } },
				],
			},
		];
	});
	const sarif = {
		$schema: "https://json.schemastore.org/sarif-2.1.0.json",
		version: "2.1.0",
		runs: [
			{
				tool: {
					driver: {
						name: "Pin Check",
						informationUri: "https://github.com/flisk-sh/pin-check",
						rules: RULES.map((r) => ({ id: r.id, shortDescription: { text: r.text } })),
					},
				},
				results,
			},
		],
	};
	return { files, sarif, unpinned: results.filter((r) => r.level === "warning") };
}

if (import.meta.main) {
	const root = process.env.PIN_CHECK_ROOT ?? process.cwd();
	const { files, sarif, unpinned } = scan(root);
	writeFileSync(join(root, "pin-check.sarif"), JSON.stringify(sarif, null, 2));
	// JSON.stringify keeps a line break in a file's text from starting a workflow command.
	for (const r of sarif.runs[0].results)
		console.log(JSON.stringify(`${r.locations[0].physicalLocation.artifactLocation.uri}:${r.locations[0].physicalLocation.region.startLine} ${r.message.text}`));
	const summary = `Pin Check read ${files.length} files: ${unpinned.length} unpinned, ${sarif.runs[0].results.length - unpinned.length} not checked.`;
	console.log(summary);
	if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
	if (process.env.FAIL_ON_FINDINGS === "true" && unpinned.length) process.exit(1);
}
