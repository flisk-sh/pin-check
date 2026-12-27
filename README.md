# Actions Pin Check

Are the GitHub Actions a project uses pinned to commit SHAs? One read-only tool:

- `check_actions(repo_url)` or `check_actions(files: [{name, content}])`

For every `uses:` (steps and reusable workflows) it reports pinned or mutable. For a tag or branch it gives the commit
it points to now and the line to write instead: `owner/repo@<sha> # <tag>`. A SHA that cannot be resolved is reported
as unknown, never guessed. No account, key, database, AI model or GitHub API.

What is sent, cached and logged is on the [privacy page](public/privacy.html).

Live at https://pin-check.flisk.si.

## GitHub Action

The same check on your own runner. It reads every file in `.github/workflows` and every `action.yml`, asks `git` for the commits, and reports to Code scanning.

```yaml
permissions:
  contents: read
  security-events: write
steps:
  - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
  - uses: flisk-sh/pin-check@b2c113ca24adbbc9ed8297eb03a137132739537b # main, 2026-12-08
    with:
      fail-on-findings: "false" # "true" fails the step when something is unpinned
```

Code scanning is free for public repositories; private ones need GitHub Code Security. Not made by GitHub.

## What to ask

- "Are the actions in https://github.com/owner/name pinned?"
- "Pin the actions in these workflow files." (the assistant passes `files`)

## Connect

<a href="https://mcps.flisk.si/#pin-check"><img width="380" height="200" src="https://mcps.flisk.si/card/pin-check.svg" alt="Actions Pin Check MCP server"></a>

Remote MCP server, Streamable HTTP, no authentication, at `https://pin-check.flisk.si/mcp`

- Claude Code: `claude mcp add --transport http pin-check https://pin-check.flisk.si/mcp`
- claude.ai: Settings, Connectors, Add custom connector, paste the address.

JSON API: `GET /api/check?repo=owner/name`. Pasted files are accepted by the MCP tool only.
Every call and answer: `/openapi.json` (`public/openapi.json`). Everybody together may start 5,000 new checks a day.

## What is read with repo_url

Files come from `raw.githubusercontent.com`. **Without the GitHub API a folder cannot be listed**, so only these are
tried: `action.yml`, `action.yaml`, and in `.github/workflows`: `ci.yml`, `ci.yaml`, `test.yml`, `tests.yml`,
`build.yml`, `main.yml`, `check.yml`, `lint.yml`, `release.yml`, `publish.yml`, `deploy.yml`, `docker.yml`,
`codeql.yml`, `codeql-analysis.yml`. Other workflows and actions in subfolders are not checked; pass them in `files`.

## Status and score

- Pinned: a 40-character commit SHA, or a `docker://` image with a `sha256` digest.
- Mutable: a tag, branch or anything else after `@`, or a `docker://` image without a digest (digests are not looked up).
- Local (`./`): fine, and not part of the score.
- Unknown: an expression, an inline `{ }` form, a file that could not be read, or a limit.

The score is the share of non-local references that are pinned, rounded down. It is unknown when there are none.

SHAs come from `https://github.com/{owner}/{repo}.git/info/refs?service=git-upload-pack`. For an annotated tag the
commit (`^{}`) is used. If a tag and a branch share a name but not a commit, the SHA is unknown.

## Limits

- Files: 20 per call, 50,000 characters each, 100,000 together. From a repository, 50,000 bytes per file, 5 s each.
- 3,000 lines per file, lines up to 1,000 characters, 150 `uses:` per check, 80 findings listed.
- Action repositories looked up per check: 10 with `repo_url`, 15 with `files`; 10 refs per repository. The rest are
  reported with an unknown SHA, and the report names what was skipped.
- Ref lists: 1,500,000 characters per repository, 4,000,000 per check. A longer list gives unknown, except for an
  annotated tag already found.
- Renamed repositories (redirects) and private ones give unknown.
- Per client and hour: 30 uncached repository checks, 60 file checks (ten times that for Anthropic's shared outbound
  addresses). Counted in the memory of one Worker isolate, so it slows abuse down and is not a hard quota.
- Cache: SHAs and repository reports 10 minutes each (a SHA in a report can be up to 20 minutes old). The Cache API
  keeps nothing on `workers.dev`; it needs the custom domain.
- Cloudflare free plan: 100,000 requests a day shared by the account, 10 ms CPU and 50 subrequests per request.

## What it cannot tell

- Whether the pinned code is safe, or whether a SHA already in a file belongs to the repository it names (a commit
  from a fork can be referenced that way) or exists at all.
- What an action or reusable workflow calls itself.
- Images outside `uses:`, such as `container:`, `services:` or `runs.image` in an action.
- Unusual YAML (anchors, values on the next line): the parser is line based.

## Develop

```sh
bun install
bun test
bun run typecheck
bun run dev      # http://localhost:8793 (needs Node: wrangler dev cannot forward requests under Bun)
bun run build    # wrangler deploy --dry-run
```

MIT licence.
