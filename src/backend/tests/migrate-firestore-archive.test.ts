import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { UsageError } from "../scripts/lib/cli";
import {
  isPathInside,
  resolveArchivePath,
  writeArchive,
} from "../scripts/migrate-firestore/archive";
import { NOW, sourceOf } from "@test/fixtures/migrate-firestore.fixtures";

function refusal(check: () => unknown): Error {
  try {
    check();
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the path to be refused");
}

describe("migrate-firestore archive path check", () => {
  let base: string;
  beforeEach(() => {
    base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "archive-check-")));
  });
  afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(base, { recursive: true, force: true });
  });

  it.each([
    ["the repo root itself", "/repo", true],
    ["a file in the repo", "/repo/src/backend/archive.json", true],
    ["a .. that stays inside", "/repo/src/../archive.json", true],
    ["a .. that re-enters the repo", "/tmp/../repo/archive.json", true],
    ["a directory whose name starts with ..", "/repo/..archive/x.json", true],
    ["a .. that escapes the repo", "/repo/src/../../archive.json", false],
    ["a sibling sharing the repo's name as a prefix", "/repo-archive/x.json", false],
    ["the parent directory", "/", false],
  ])("posix: %s", (_label, target, inside) => {
    expect(isPathInside(target, "/repo", path.posix)).toBe(inside);
  });

  it.each([
    ["a differently cased path inside", "c:\\REPO\\archive.json", true],
    ["a .. that escapes the repo", "C:\\repo\\..\\archive.json", false],
    ["another drive", "D:\\repo\\archive.json", false],
  ])("windows: %s", (_label, target, inside) => {
    expect(isPathInside(target, "C:\\repo", path.win32)).toBe(inside);
  });

  it("resolves real paths before refusing an archive inside the root", () => {
    const root = path.join(base, "repo");
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });

    expect(() => resolveArchivePath(path.join(root, "sub", "..", "a.json"), root)).toThrow(
      /inside the repository/,
    );
    expect(resolveArchivePath(path.join(root, "..", "a.json"), root)).toBe(
      path.join(base, "a.json"),
    );
  });

  it("refuses a directory inside another git work tree", () => {
    const checkout = path.join(base, "checkout");
    fs.mkdirSync(path.join(checkout, "sub"), { recursive: true });
    execFileSync("git", ["init", "-q", checkout]);

    const error = refusal(() =>
      resolveArchivePath(path.join(checkout, "sub", "a.json"), path.join(base, "repo")),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toContain("inside a git work tree");
  });

  it("refuses a directory when git can't tell whether it is inside a work tree", () => {
    // git exits 128 here as it does for "not a git repository", so only its message tells them apart.
    const odd = path.join(base, "odd");
    fs.mkdirSync(odd);
    fs.writeFileSync(path.join(odd, ".git"), "not a gitfile");

    const error = refusal(() =>
      resolveArchivePath(path.join(odd, "a.json"), path.join(base, "repo")),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(error.message).toContain("Could not tell whether");
  });

  it.each(["\\\\localhost\\C$\\Users\\a.json", "//fileserver/share/a.json"])(
    "refuses the network path %s",
    (file) => {
      const error = refusal(() => resolveArchivePath(file, path.join(base, "repo")));
      expect(error).toBeInstanceOf(UsageError);
      expect(error.message).toContain("network path");
    },
  );

  it("refuses an existing file and leaves it unchanged", () => {
    const existing = path.join(base, "a.json");
    fs.writeFileSync(existing, "original");

    expect(refusal(() => resolveArchivePath(existing, path.join(base, "repo")))).toBeInstanceOf(
      UsageError,
    );
    expect(() => writeArchive(existing, sourceOf({}), NOW)).toThrow(
      expect.objectContaining({ code: "EEXIST" }),
    );
    expect(fs.readFileSync(existing, "utf8")).toBe("original");
  });

  it("creates the archive exclusively, readable by its owner only", () => {
    const target = path.join(base, "a.json");
    const write = jest.spyOn(fs, "writeFileSync");
    const source = sourceOf({});

    writeArchive(target, source, NOW);

    expect(write).toHaveBeenCalledWith(target, expect.any(String), { mode: 0o600, flag: "wx" });
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toStrictEqual({
      exportedAt: NOW.toISOString(),
      source: JSON.parse(JSON.stringify(source)),
    });
    // Windows has no owner-only mode bits to read back.
    if (process.platform !== "win32") expect(fs.statSync(target).mode & 0o777).toBe(0o600);
  });
});
