import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { UsageError } from "../lib/cli";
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

// Matches \\host\share and //host/share, including admin shares such as \\localhost\C$.
const UNC_PATH = /^[\\/]{2}/;

const PERSONAL_DATA = "it holds personal data and encrypted tokens";

function isInsideGitWorkTree(dir: string): boolean {
  try {
    // Exit 0 also covers a .git directory, which is no better a place for the archive.
    execFileSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], {
      stdio: ["ignore", "ignore", "pipe"],
      encoding: "utf8",
    });
    return true;
  } catch (error) {
    // git exits 128 for "not a git repository" and for other fatal errors alike, such as a work
    // tree owned by another account; only the first means the directory is outside one.
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    if (stderr.includes("not a git repository")) return false;
    throw new UsageError(
      `Could not tell whether ${dir} is inside a git work tree; choose another directory for the archive`,
    );
  }
}

function realParent(absolute: string): string {
  try {
    return fs.realpathSync.native(path.dirname(absolute));
  } catch {
    throw new UsageError(`The archive's directory does not exist: ${path.dirname(absolute)}`);
  }
}

/**
 * Returns the real archive path, or throws a UsageError when it is a network path, already
 * exists, or lies inside this repository or any other git work tree.
 */
export function resolveArchivePath(file: string, repoRoot: string): string {
  const absolute = path.resolve(file);
  // Checked before touching the file system, which would reach out to the network.
  if (UNC_PATH.test(file) || UNC_PATH.test(absolute)) {
    throw new UsageError("Refusing a network path for the archive. Choose a local file.");
  }
  // lstat, so a dangling symlink counts as existing too.
  if (fs.lstatSync(absolute, { throwIfNoEntry: false })) {
    throw new UsageError(`Refusing to replace ${absolute}. Choose a new file name.`);
  }
  // Symlinks in the parent are resolved, so a link pointing into a checkout cannot slip past.
  const parent = realParent(absolute);
  const target = path.join(parent, path.basename(absolute));
  if (UNC_PATH.test(parent)) {
    throw new UsageError("Refusing a network path for the archive. Choose a local file.");
  }
  if (isPathInside(target, repoRoot)) {
    throw new UsageError(
      `Refusing to write the archive inside the repository (${repoRoot}): ${PERSONAL_DATA}. Choose a path outside it.`,
    );
  }
  if (isInsideGitWorkTree(parent)) {
    throw new UsageError(
      `Refusing to write the archive inside a git work tree (${parent}): ${PERSONAL_DATA}. Choose a path outside any checkout.`,
    );
  }
  return target;
}

export function writeArchive(target: string, source: FirestoreExport, exportedAt: Date): void {
  // wx (O_EXCL) refuses an existing file or any symlink, even one created after the path check.
  fs.writeFileSync(target, JSON.stringify({ exportedAt: exportedAt.toISOString(), source }), {
    mode: 0o600,
    flag: "wx",
  });
}
