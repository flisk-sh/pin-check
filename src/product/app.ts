// Actions Pin Check on the reusable parts: one MCP tool and one API route.
import { createChecker, type SharedCache } from "../core/checker";
import { dayRefusal } from "../core/daily";
import type { Fetcher } from "../core/fetch";
import { isAnthropicOutbound, RateLimiter, rateKey } from "../core/guard";
import { type App, json } from "../core/http";
import {
	checkFiles,
	checkRepo,
	type Deps,
	MAX_FILE_CHARS,
	MAX_FILES,
	MAX_TOTAL_CHARS,
	type Report,
	Unreadable,
} from "./check";
import { type Repo, parseRepo } from "./repo";
import { reportText } from "./report";
import { createResolver } from "./resolve";
import { SITE } from "./site";

const BAD_REPO = "Give a public GitHub repository, for example https://github.com/owner/name.";
const BAD_FILES = `files must be 1 to ${MAX_FILES} objects with string name and content, at most ${MAX_FILE_CHARS} characters each and ${MAX_TOTAL_CHARS} together.`;

const INSTRUCTIONS =
	"check_actions answers whether the GitHub Actions and reusable workflows a project uses are pinned to full commit SHAs, and gives the current SHA for each tag or branch. It takes a public GitHub repository (repo_url) or the contents of workflow and action.yml files (files). An unknown result means not confirmed.";

const TITLE = "Check GitHub Actions pins";

const CHECK_TOOL = {
	name: "check_actions",
	title: TITLE,
	description:
		"Reports whether each uses: in GitHub Actions workflows and action.yml files is pinned to a 40-character commit SHA or is a mutable tag or branch, with the current commit SHA, the replacement line and a 0-100 score. Takes exactly one of repo_url (a public GitHub repository; only a fixed list of common workflow file names is read) or files (name and content). A SHA that cannot be resolved is reported as unknown.",
	inputSchema: {
		type: "object",
		properties: {
			repo_url: { type: "string", description: "For example https://github.com/owner/name or owner/name/tree/branch" },
			files: {
				type: "array",
				maxItems: MAX_FILES,
				items: {
					type: "object",
					properties: {
						name: { type: "string", description: "File path, for example .github/workflows/ci.yml or action.yml" },
						content: { type: "string" },
					},
					required: ["name", "content"],
				},
			},
		},
	},
	annotations: { title: TITLE, readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
};

type Failure = { error: string; status: number; retryAfter?: number };

function readFiles(input: unknown): { name: string; content: string }[] | undefined {
	if (!Array.isArray(input) || !input.length || input.length > MAX_FILES) return undefined;
	let total = 0;
	for (const f of input) {
		if (typeof f?.name !== "string" || typeof f.content !== "string") return undefined;
		if (!f.name || f.name.length > 200 || f.content.length > MAX_FILE_CHARS) return undefined;
		total += f.content.length;
	}
	return total > MAX_TOTAL_CHARS ? undefined : input;
}

/** Counts uncached work per client; the checker does the same for repository checks. */
function limiter(perHour: number) {
	const own = new RateLimiter(perHour, 3600_000);
	const shared = new RateLimiter(perHour * 10, 3600_000);
	return (ip: string): Failure | undefined => {
		const wait = (isAnthropicOutbound(ip) ? shared : own).hit(rateKey(ip));
		return wait
			? { error: `Too many requests from this address. Try again in ${wait} seconds.`, status: 429, retryAfter: wait }
			: undefined;
	};
}

export function createApp(options: { fetcher: Fetcher; cache?: SharedCache; dayWait?: () => Promise<number>; now?: () => Date }): App {
	const deps: Deps = {
		fetcher: options.fetcher,
		resolve: createResolver(options.fetcher, options.cache),
		now: options.now,
	};
	const repoChecker = createChecker((key) => checkRepo(JSON.parse(key) as Repo, deps), {
		name: SITE.id,
		cache: options.cache,
		dayWait: options.dayWait,
		ttlSeconds: 600,
		perHour: 30,
		perHourShared: 300,
		keep: (r) => !(r as Report).incomplete,
	});
	const fileLimit = limiter(60);
	const repository = async (input: unknown, ip: string): Promise<Report | Failure> => {
		const repo = parseRepo(input);
		if (!repo) return { error: BAD_REPO, status: 400 };
		try {
			return await repoChecker(JSON.stringify(repo), ip);
		} catch (error) {
			if (error instanceof Unreadable) return { error: error.message, status: 502 };
			throw error;
		}
	};

	const respond = (result: object) => {
		if (!("error" in result)) return json(result);
		const { error, status, retryAfter } = result as Failure;
		return json({ error }, status, retryAfter ? { "retry-after": String(retryAfter) } : {});
	};

	return {
		mcp: (ip) => ({
			info: { name: SITE.id, title: `${SITE.name} MCP`, version: SITE.version },
			instructions: INSTRUCTIONS,
			tools: [
				{
					definition: CHECK_TOOL,
					async run(args) {
						if ((args.files === undefined) === (args.repo_url === undefined))
							return { error: "Give exactly one of repo_url or files." };
						if (args.files !== undefined) {
							const files = readFiles(args.files);
							if (!files) return { error: BAD_FILES };
							const refused = fileLimit(ip);
							if (refused) return { error: refused.error };
							const wait = (await options.dayWait?.()) ?? 0;
							return wait ? { error: dayRefusal(wait).error } : reportText(await checkFiles(files, deps));
						}
						const result = await repository(args.repo_url, ip);
						return "error" in result ? { error: result.error } : reportText(result);
					},
				},
			],
		}),
		api: {
			"/api/check": async (url, ip) => respond(await repository(url.searchParams.get("repo"), ip)),
		},
	};
}
