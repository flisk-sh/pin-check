// Files to a report: every `uses:` as pinned or mutable, the commit behind each tag or branch, a 0-100 score and a fix.
import type { Fetcher } from "../core/fetch";
import { clean } from "../core/text";
import { parseFile, type Uses } from "./parse";
import { PATHS, type Repo, readRepo } from "./repo";
import { type createResolver, MAX_TOTAL_REF_BYTES, type Resolved } from "./resolve";

export const MAX_FILES = 20;
export const MAX_FILE_CHARS = 50_000;
export const MAX_TOTAL_CHARS = 100_000;
export const MAX_USES = 150;
export const MAX_FINDINGS = 80;
export const MAX_REFS_PER_REPO = 10;
// A free Worker request has 50 subrequests, and each action repository can cost three (cache read, list, cache write).
/** With repo_url, the file paths and the report cache use 18 of them. */
export const MAX_REPOS_REMOTE = 10;
export const MAX_REPOS_PASTED = 15;

export type Status = "mutable" | "unknown" | "pinned" | "local";
const ORDER: Record<Status, number> = { mutable: 0, unknown: 1, pinned: 2, local: 3 };

export interface Finding {
	file: string;
	line?: number;
	uses: string;
	status: Status;
	/** For a mutable action ref: the commit it points to now, or "unknown". */
	sha?: string;
	/** For a mutable action ref with a known commit: what to write after `uses:`. */
	replacement?: string;
	detail: string;
	fix?: string;
}

export interface Report {
	repo?: string;
	/** The share of non-local references that are pinned, rounded down; null when there are none. */
	score: number | null;
	counts: Record<Status, number>;
	findings: Finding[];
	filesRead: string[];
	notes: string[];
	checkedAt: string;
	/** True when a download failed, so the report is not kept. */
	incomplete: boolean;
}

export interface Deps {
	fetcher: Fetcher;
	resolve: ReturnType<typeof createResolver>;
	now?: () => Date;
}

type Action = Extract<Uses, { kind: "action" }>;
const repoKey = (u: Action) => `${u.owner}/${u.repo}`.toLowerCase();

function judge(u: Uses, resolved: Map<string, Resolved>, maxRepos: number): Finding {
	const base = { file: u.file, line: u.line, uses: clean(u.value, 300) };
	const where = `${u.file}${u.line ? ` line ${u.line}` : ""}`;
	if (u.kind === "limit")
		return { ...base, status: "unknown", detail: `Not checked: ${u.why}.`, fix: "Pass the rest in a smaller file." };
	if (u.kind === "unknown")
		return { ...base, status: "unknown", detail: `Unknown: ${u.why}.`, fix: `Check ${where} by hand.` };
	if (u.kind === "local") return { ...base, status: "local", detail: "Local to the repository." };
	if (u.kind === "docker")
		return u.pinned
			? { ...base, status: "pinned", detail: "Docker image pinned by digest." }
			: {
					...base,
					status: "mutable",
					detail: "Docker image without a digest; its tag can be moved. Digests are not looked up.",
					fix: `In ${where}, add the image's digest (@sha256:...) after confirming it with the registry.`,
				};
	if (u.pinned)
		return { ...base, status: "pinned", detail: "Full 40-character commit SHA. The commit itself was not verified." };
	const refs = resolved.get(repoKey(u))?.refs;
	// hasOwn: a ref that was not looked up may be called "constructor".
	const answer = refs && Object.hasOwn(refs, u.ref) ? refs[u.ref] : undefined;
	if (!answer || "why" in answer) {
		const why = answer?.why ?? `skipped: more than ${maxRepos} action repositories, or ${MAX_REFS_PER_REPO} refs of one, in one check`;
		return {
			...base,
			status: "mutable",
			sha: "unknown",
			detail: `Not a commit SHA. Current commit unknown: ${why}.`,
			fix: `Look up the commit of ${u.ref} in ${u.owner}/${u.repo} and use it in ${where}.`,
		};
	}
	const replacement = `${u.owner}/${u.repo}${u.path}@${answer.sha} # ${u.ref}`;
	return {
		...base,
		status: "mutable",
		sha: answer.sha,
		replacement,
		detail:
			answer.type === "tag"
				? `Tag ${u.ref} can be moved.`
				: `Branch ${u.ref} moves with every push; the SHA is its newest commit now.`,
		fix: `In ${where}, write: uses: ${replacement}`,
	};
}

export async function checkFiles(
	files: { name: string; content: string }[],
	deps: Deps,
	extra: { repo?: string; failed?: { name: string; why: string }[] } = {},
): Promise<Report> {
	const maxRepos = extra.repo ? MAX_REPOS_REMOTE : MAX_REPOS_PASTED;
	const uses: Uses[] = [];
	const filesRead: string[] = [];
	const notes: string[] = [];
	let chars = 0;
	for (const file of files) {
		const name = clean(file.name, 100);
		chars += file.content.length;
		// Pasted files are refused above this size; files from a repository can add up to more.
		if (chars > MAX_TOTAL_CHARS) {
			uses.push({ file: name, value: "", kind: "limit", why: `the files add up to more than ${MAX_TOTAL_CHARS} characters` });
			continue;
		}
		filesRead.push(name);
		const found = parseFile(name, file.content);
		if (!found.length) notes.push(`No uses: found in ${name}.`);
		for (const u of found) uses.push(u);
	}
	// Limit entries go first, so the cap below never drops them.
	uses.sort((a, b) => Number(b.kind === "limit") - Number(a.kind === "limit"));
	if (uses.length > MAX_USES) {
		const total = uses.length;
		uses.length = MAX_USES;
		uses.unshift({ file: "(all files)", value: "", kind: "limit", why: `only ${MAX_USES} of ${total} uses: lines were checked` });
	}
	for (const u of uses) if (u.kind === "limit") notes.unshift(`Limit hit in ${u.file}: ${u.why}.`);

	const wanted = new Map<string, { owner: string; repo: string; refs: Set<string> }>();
	for (const u of uses) {
		if (u.kind !== "action" || u.pinned) continue;
		const entry = wanted.get(repoKey(u)) ?? { owner: u.owner, repo: u.repo, refs: new Set<string>() };
		if (entry.refs.size < MAX_REFS_PER_REPO) entry.refs.add(u.ref);
		wanted.set(repoKey(u), entry);
	}
	const all = [...wanted];
	const skipped = all.slice(maxRepos).map(([key]) => key);
	if (skipped.length)
		notes.unshift(
			`Only ${maxRepos} action repositories are looked up per check. Skipped ${skipped.length}: ${skipped.slice(0, 20).join(", ")}${skipped.length > 20 ? ", ..." : ""}.`,
		);
	const budget = { left: MAX_TOTAL_REF_BYTES };
	const resolved = new Map<string, Resolved>();
	// Six at a time, the number of connections a Worker may hold open.
	for (let i = 0; i < Math.min(all.length, maxRepos); i += 6)
		await Promise.all(
			all.slice(i, Math.min(i + 6, maxRepos)).map(async ([key, w]) => {
				resolved.set(key, await deps.resolve(w.owner, w.repo, [...w.refs], budget));
			}),
		);

	const findings = uses.map((u) => judge(u, resolved, maxRepos));
	for (const f of extra.failed ?? [])
		findings.push({
			file: f.name,
			uses: "",
			status: "unknown",
			detail: `Unknown: the file could not be read (${f.why}).`,
			fix: "Run the check again, or pass the file's content in files.",
		});
	findings.sort((a, b) => ORDER[a.status] - ORDER[b.status]);
	const counts: Record<Status, number> = { mutable: 0, unknown: 0, pinned: 0, local: 0 };
	for (const f of findings) counts[f.status]++;
	const scored = counts.mutable + counts.unknown + counts.pinned;
	if (findings.length > MAX_FINDINGS)
		notes.push(`Only ${MAX_FINDINGS} of ${findings.length} findings are listed, mutable first; counts and score cover all.`);
	return {
		repo: extra.repo,
		score: scored ? Math.floor((counts.pinned * 100) / scored) : null,
		counts,
		findings: findings.slice(0, MAX_FINDINGS),
		filesRead,
		notes: notes.slice(0, 30),
		checkedAt: (deps.now?.() ?? new Date()).toISOString(),
		incomplete: Boolean(extra.failed?.length) || [...resolved.values()].some((r) => r.keep === "nothing"),
	};
}

export const PATHS_NOTE = `Without the GitHub API a folder cannot be listed. Only these paths were tried: ${PATHS.join(", ")}. Workflows under other names and actions in subfolders were NOT checked; pass them in files.`;

export async function checkRepo(repo: Repo, deps: Deps): Promise<Report> {
	const { files, failed } = await readRepo(repo, deps.fetcher);
	if (!files.length && failed.length === PATHS.length)
		throw new Unreadable("GitHub's file host did not answer. Nothing is known about this repository; try again later.");
	const label = `${repo.owner}/${repo.name}${repo.ref === "HEAD" ? "" : ` at ${repo.ref}`}`;
	const report = await checkFiles(files, deps, { repo: label, failed });
	if (!files.length)
		report.notes.unshift(
			"None of the paths tried could be read. The repository may be private, misspelled or missing that branch, or uses other file names. Nothing is known about it.",
		);
	report.notes.unshift(PATHS_NOTE);
	return report;
}

export class Unreadable extends Error {}
