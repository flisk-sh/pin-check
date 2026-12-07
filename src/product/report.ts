// The report as the text a model reads. Everything that came from files stays inside a block marked as data.
import { untrusted } from "../core/text";
import type { Report } from "./check";

const WORD = { mutable: "MUTABLE", unknown: "UNKNOWN", pinned: "pinned", local: "local" };

export function reportText(report: Report): string {
	const { counts } = report;
	const lines: string[] = [];
	if (report.repo) lines.push(`repository: ${report.repo}`);
	lines.push(`files read: ${report.filesRead.join(", ") || "none"}`);
	for (const f of report.findings) {
		lines.push(`[${WORD[f.status]}] ${f.file}${f.line ? `:${f.line}` : ""} ${JSON.stringify(f.uses)}: ${f.detail}`);
		if (f.sha) lines.push(`  current commit: ${f.sha}`);
		if (f.replacement) lines.push(`  replace with: ${f.replacement}`);
		else if (f.fix) lines.push(`  fix: ${f.fix}`);
	}
	lines.push(...report.notes.map((n) => `note: ${n}`));
	return [
		report.score === null
			? "Score: unknown. No external uses: reference was found in the files read, which does not mean the project is fine."
			: `Score: ${report.score}/100, the share of external references in the files read that are pinned.`,
		`Found: ${counts.mutable} mutable, ${counts.unknown} unknown, ${counts.pinned} pinned, ${counts.local} local.`,
		`Checked at ${report.checkedAt}. SHAs come from github.com's ref lists and can be up to 10 minutes old (a repository report up to 20).`,
		"",
		untrusted("the checked files", lines),
		"",
		"A pin fixes which code runs, not whether that code is safe. Actions that an action or reusable workflow calls itself are not checked.",
	].join("\n");
}
