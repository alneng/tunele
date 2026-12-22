import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { FirestoreExport } from "./types";

/**
 * True when `target` is `root` or anything below it. Both paths must already be real paths;
 * the path module is a parameter so POSIX and Windows rules can be tested on either platform.
 */
export function isPathInside(target: string, root: string, p: path.PlatformPath = path): boolean {
  const relative = p.relative(p.resolve(root), p.resolve(target));
  if (relative === "") return true;
  if (p.isAbsolute(relative)) return false;
  return relative !== ".." && !relative.startsWith(`..${p.sep}`);
}

export function findRepoRoot(): string {
  const toplevel = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  return fs.realpathSync.native(toplevel);
}

// Resolves symlinks in the parent too, so a link pointing into the repo cannot slip past the check.
function realTarget(file: string): string {
  const absolute = path.resolve(file);
  if (fs.existsSync(absolute)) return fs.realpathSync.native(absolute);
  return path.join(fs.realpathSync.native(path.dirname(absolute)), path.basename(absolute));
}

/** Returns the real archive path, or throws when it lies inside the repository. */
export function resolveArchivePath(file: string, repoRoot: string): string {
  const target = realTarget(file);
  if (isPathInside(target, repoRoot)) {
    throw new Error(
      `Refusing to write the archive inside the repository (${repoRoot}): it holds personal data and encrypted tokens. Choose a path outside it.`,
    );
  }
  return target;
}

export function writeArchive(target: string, source: FirestoreExport, exportedAt: Date): void {
  // writeFileSync applies `mode` only when it creates the file, so tighten an existing one first.
  if (fs.existsSync(target)) fs.chmodSync(target, 0o600);
  fs.writeFileSync(target, JSON.stringify({ exportedAt: exportedAt.toISOString(), source }), {
    mode: 0o600,
  });
}
