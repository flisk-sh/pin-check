// A public GitHub repository's workflow files from raw.githubusercontent.com. There is no directory listing without
// the GitHub API, so a fixed set of paths is tried; the report says so.
import type { Fetcher } from "../core/fetch";

export const WORKFLOWS = [
	"ci.yml",
	"ci.yaml",
	"test.yml",
	"tests.yml",
	"build.yml",
	"main.yml",
	"check.yml",
	"lint.yml",
	"release.yml",
	"publish.yml",
	"deploy.yml",
	"docker.yml",
	"codeql.yml",
	"codeql-analysis.yml",
];
export const PATHS = ["action.yml", "action.yaml", ...WORKFLOWS.map((w) => `.github/workflows/${w}`)];

export interface Repo {
	owner: string;
	name: string;
	ref: string;
}

export const OWNER = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
export const isName = (name: string) => /^[\w.-]{1,100}$/.test(name) && !/^\.+$/.test(name);

/** A branch or tag name that is safe to put in an address and to search for. */
export const isRef = (ref: string) =>
	/^[\w.+/-]{1,200}$/.test(ref) &&
	!ref.includes("..") &&
	ref.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));

/** `https://github.com/owner/name`, `owner/name`, with an optional `/tree/<ref>`; undefined for anything else. */
export function parseRepo(input: unknown): Repo | undefined {
	if (typeof input !== "string" || input.length > 300) return undefined;
	const found = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/)?([^/]+)\/([^/]+?)(?:\.git)?(?:\/tree\/(.+?))?\/?$/.exec(
		input.trim(),
	);
	if (!found) return undefined;
	const [, owner, name, ref = "HEAD"] = found;
	if (!OWNER.test(owner) || !isName(name) || !isRef(ref)) return undefined;
	return { owner, name, ref };
}

export interface RepoFiles {
	files: { name: string; content: string }[];
	/** Paths that may exist but could not be read. */
	failed: { name: string; why: string }[];
}

export async function readRepo({ owner, name, ref }: Repo, fetcher: Fetcher): Promise<RepoFiles> {
	const base = `https://raw.githubusercontent.com/${owner}/${name}/${ref}/`;
	const out: RepoFiles = { files: [], failed: [] };
	const answers: Awaited<ReturnType<Fetcher>>[] = [];
	// Six at a time, the number of connections a Worker may hold open.
	for (let i = 0; i < PATHS.length; i += 6)
		answers.push(
			...(await Promise.all(PATHS.slice(i, i + 6).map((p) => fetcher(base + p, { maxBytes: 50_000 })))),
		);
	answers.forEach((answer, i) => {
		const path = PATHS[i];
		if (answer.error) out.failed.push({ name: path, why: answer.error });
		else if (answer.status === 200) out.files.push({ name: path, content: answer.body });
		else if (answer.status !== 404) out.failed.push({ name: path, why: `HTTP ${answer.status}` });
	});
	return out;
}
