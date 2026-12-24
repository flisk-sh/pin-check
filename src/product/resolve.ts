// Tag and branch names to commit SHAs, from the list git itself reads (info/refs), without the GitHub API. The list can
// hold thousands of refs, so it is searched piece by piece for the wanted names only, never split or kept.
// A SHA comes only from that list; anything else is "unknown".
import type { SharedCache } from "../core/checker";
import type { Fetcher } from "../core/fetch";
import { TtlCache } from "../core/guard";

export const MAX_REF_BYTES = 1_500_000;
/** For all the lists of one check together, to stay near the free plan's 10 ms of CPU. */
export const MAX_TOTAL_REF_BYTES = 4_000_000;
export const CACHE_SECONDS = 600;
/** Longer than a wanted line: 4 + 40 + 1 + "refs/heads/" + a 200 character name. */
const OVERLAP = 300;

export type Resolution = { sha: string; type: "tag" | "branch" } | { why: string };
export interface Resolved {
	refs: Record<string, Resolution>;
	/**
	 * What may be cached: "all" of it; only the "report" built on it (the list was cut by this check's shared budget,
	 * so another check may read more); or "nothing" (a failure that can pass).
	 */
	keep: "all" | "report" | "nothing";
}

export function scanner(wanted: string[]) {
	// One pass for all the names: a search per name reads the whole list up to 30 times.
	const names = wanted.map((ref) => ref.replace(/[.+*?^${}()|[\]\\]/g, "\\$&")).join("|");
	const lines = new RegExp(` (refs/(?:heads|tags)/(?:${names})(?:\\^\\{\\})?)\n`, "g");
	const found = new Map<string, string>();
	let carry = "";
	return {
		push(text: string) {
			const buffer = carry + text;
			lines.lastIndex = 0;
			for (let hit = lines.exec(buffer); hit; hit = lines.exec(buffer)) {
				if (hit.index < 40 || found.has(hit[1])) continue;
				const sha = buffer.slice(hit.index - 40, hit.index);
				if (/^[0-9a-f]{40}$/.test(sha)) found.set(hit[1], sha);
			}
			carry = buffer.slice(-OVERLAP);
		},
		result(complete: boolean): Record<string, Resolution> {
			return Object.fromEntries(
				wanted.map((ref): [string, Resolution] => {
					const branch = found.get(`refs/heads/${ref}`);
					// An annotated tag has its own object; the ^{} line names the commit.
					const peeled = found.get(`refs/tags/${ref}^{}`);
					const tag = peeled ?? found.get(`refs/tags/${ref}`);
					// Branches come first in the list and tags last: a cut list cannot rule out a tag, or a peeled line.
					if (!complete && !peeled) return [ref, { why: "the repository's ref list is too long to read in full" }];
					if (tag && branch && tag !== branch)
						return [ref, { why: "both a tag and a branch have this name, at different commits" }];
					if (tag) return [ref, { sha: tag, type: "tag" }];
					if (branch) return [ref, { sha: branch, type: "branch" }];
					return [ref, { why: "no tag or branch of this name" }];
				}),
			);
		},
	};
}

export function createResolver(fetcher: Fetcher, cache?: SharedCache) {
	const memory = new TtlCache<Resolved>(CACHE_SECONDS * 1000, 200);

	/** `budget` is shared by the lists of one check. */
	return async function resolve(
		owner: string,
		repo: string,
		wanted: string[],
		budget: { left: number },
	): Promise<Resolved> {
		const refs = [...wanted].sort((a, b) => (String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
		const key = `${owner}/${repo}`.toLowerCase() + ` ${refs.join(" ")}`;
		const near = memory.get(key);
		if (near) return near;
		const request = new Request(`https://cache.invalid/refs2?key=${encodeURIComponent(key)}`);
		const hit = await cache?.match(request).catch(() => undefined);
		if (hit) return (await hit.json()) as Resolved;

		const scan = scanner(refs);
		let read = 0;
		let outOfBudget = false;
		const answer = await fetcher(`https://github.com/${owner}/${repo}.git/info/refs?service=git-upload-pack`, {
			maxBytes: MAX_REF_BYTES,
			onText: (text) => {
				read += text.length;
				budget.left -= text.length;
				scan.push(text);
				if (read > MAX_REF_BYTES) return false;
				outOfBudget = budget.left <= 0;
				return !outOfBudget;
			},
		});
		const none = (why: string, keep: Resolved["keep"]): Resolved => ({
			refs: Object.fromEntries(refs.map((ref) => [ref, { why }])),
			keep,
		});
		let out: Resolved;
		if (answer.status === 200) {
			// A list over its own limit is cut the same way every time, so that answer is kept too.
			out = { refs: scan.result(!answer.error), keep: answer.error && outOfBudget ? "report" : "all" };
		} else if ([401, 403, 404].includes(answer.status))
			out = none("GitHub shows no public repository by this name (private, missing or refused)", answer.status === 403 ? "nothing" : "all");
		else if (answer.status >= 300 && answer.status < 400)
			out = none("the repository was renamed or moved; redirects are not followed", "all");
		else out = none("GitHub did not answer", "nothing");

		if (out.keep === "all") {
			memory.set(key, out);
			await cache
				?.put(
					request,
					new Response(JSON.stringify(out), {
						headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_SECONDS}` },
					}),
				)
				.catch(() => {});
		}
		return out;
	};
}
