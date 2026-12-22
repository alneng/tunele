import type { IssueRef, TransformReport } from "./types";
import { CHECKS, type ValidationResult } from "./validate";

const DRIFT_SAMPLE = 10;

function formatRef(ref: IssueRef | undefined): string {
  if (!ref) return "";
  return Object.entries(ref)
    .map(([key, value]) => `${key}=${value}`)
    .join(" ");
}

function countBy<T>(items: T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const k = key(item);
    groups.set(k, [...(groups.get(k) ?? []), item]);
  }
  return groups;
}

/** Renders the report for a terminal. Refs hold IDs only, never emails, tokens or addresses. */
export function formatReport(report: TransformReport, verbose: boolean): string {
  const lines: string[] = [];
  const section = (title: string, count?: number) =>
    lines.push("", count === undefined ? title : `${title} (${count})`);

  section("Source documents");
  for (const [name, count] of Object.entries(report.sourceCounts))
    lines.push(`  ${name}: ${count}`);

  section("Rows");
  for (const [table, count] of Object.entries(report.counts)) lines.push(`  ${table}: ${count}`);

  const issueGroups = (
    title: string,
    items: { table: string; reason: string; ref?: IssueRef }[],
  ) => {
    section(title, items.length);
    for (const [label, group] of countBy(items, (i) => `${i.table}: ${i.reason}`)) {
      lines.push(`  ${label}: ${group.length}`);
      for (const item of group) if (item.ref) lines.push(`    ${formatRef(item.ref)}`);
    }
  };
  issueGroups("Dropped rows", report.dropped);
  issueGroups("Fallbacks", report.fallbacks);

  section("Drift", report.drift.length);
  for (const [kind, cases] of countBy(report.drift, (d) => d.kind)) {
    lines.push(`  ${kind}: ${cases.length}`);
    const shown = verbose ? cases : cases.slice(0, DRIFT_SAMPLE);
    for (const d of shown) lines.push(`    ${d.spotifyId} in ${d.sources.join(", ")}`);
    if (shown.length < cases.length) {
      lines.push(`    ... ${cases.length - shown.length} more (use --verbose)`);
    }
  }

  section("Fatal integrity issues", report.fatal.length);
  for (const issue of report.fatal) lines.push(`  ${issue.kind}: ${formatRef(issue.ref)}`);

  return lines.join("\n").trimStart();
}

/** Names failing rows by natural key and differing fields by name; never prints values. */
export function formatValidation(result: ValidationResult): string {
  const lines: string[] = [];
  for (const check of CHECKS) {
    const failures = result.failures.filter((f) => f.check === check);
    lines.push(`  ${check}: ${failures.length === 0 ? "ok" : `${failures.length} failed`}`);
    for (const f of failures) {
      const where = [f.table, formatRef(f.ref)].filter(Boolean).join(" ");
      const fields = f.fields ? ` (${f.fields.join(", ")})` : "";
      lines.push(`    ${where}: ${f.problem}${fields}`);
    }
  }
  if (result.allowedExceptions.length > 0) {
    lines.push(`  Allowed eligibility exceptions (${result.allowedExceptions.length})`);
    for (const e of result.allowedExceptions) lines.push(`    ${formatRef(e)}`);
  }
  if (result.playableDespiteNullPreview.length > 0) {
    lines.push(
      `  Playable despite a Firestore nullPreview flag (${result.playableDespiteNullPreview.length})`,
    );
    for (const e of result.playableDespiteNullPreview) lines.push(`    ${formatRef(e)}`);
  }
  return [`Validation: ${result.ok ? "passed" : "FAILED"}`, ...lines].join("\n");
}
