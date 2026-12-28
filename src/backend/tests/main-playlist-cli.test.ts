import fs from "node:fs";
import path from "node:path";
import { runLoad, runReset } from "../scripts/main-playlist/cli";
import { failedSessionsInsert, QUERY_ERROR_SECRETS } from "@test/fixtures/query-error.fixtures";

const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));

const HOST = "ep-test-123.us-east-2.aws.neon.tech";
const URL_WITH_SECRET = `postgresql://app:s3cret-pass@${HOST}/neondb`;
const PLAYLIST_ID = "37i9dQZF1DXcBWIGoYBM5M";

describe("main playlist CLI", () => {
  const original = process.env.DATABASE_DIRECT_URL;
  let errors: jest.SpyInstance;
  let logs: jest.SpyInstance;

  beforeEach(() => {
    process.env.DATABASE_DIRECT_URL = URL_WITH_SECRET;
    errors = jest.spyOn(console, "error").mockImplementation(() => {});
    logs = jest.spyOn(console, "log").mockImplementation(() => {});
  });

  afterEach(() => {
    if (original === undefined) delete process.env.DATABASE_DIRECT_URL;
    else process.env.DATABASE_DIRECT_URL = original;
    jest.restoreAllMocks();
  });

  it.each([
    { case: "load with no playlist ID", command: "load", argv: ["--confirm", HOST] },
    { case: "load with a short ID", command: "load", argv: ["37i9dQZF1", "--confirm", HOST] },
    {
      case: "load with a URL instead of an ID",
      command: "load",
      argv: [`https://open.spotify.com/playlist/${PLAYLIST_ID}`, "--confirm", HOST],
    },
    {
      case: "load with two IDs",
      command: "load",
      argv: [PLAYLIST_ID, PLAYLIST_ID, "--confirm", HOST],
    },
    { case: "load without --confirm", command: "load", argv: [PLAYLIST_ID] },
    {
      case: "load confirming another host",
      command: "load",
      argv: [PLAYLIST_ID, "--confirm", "ep-prod-999.us-east-2.aws.neon.tech"],
    },
    {
      case: "load with an unknown option",
      command: "load",
      argv: [PLAYLIST_ID, "--confirm", HOST, "--force"],
    },
    { case: "reset without --confirm", command: "reset", argv: [] },
    { case: "reset with a positional", command: "reset", argv: [PLAYLIST_ID, "--confirm", HOST] },
    {
      case: "load with DATABASE_DIRECT_URL unset",
      command: "load",
      argv: [PLAYLIST_ID, "--confirm", HOST],
      unsetUrl: true,
    },
    {
      case: "reset with DATABASE_DIRECT_URL unset",
      command: "reset",
      argv: ["--confirm", HOST],
      unsetUrl: true,
    },
  ])("exits 2 for $case without touching Spotify or the database", async (c) => {
    const { command, argv } = c;
    if (c.unsetUrl) delete process.env.DATABASE_DIRECT_URL;
    const fetchPlaylist = jest.fn();

    const code = command === "load" ? await runLoad(argv, fetchPlaylist) : await runReset(argv);

    expect(code).toBe(2);
    expect(fetchPlaylist).not.toHaveBeenCalled();
    expect(logs).not.toHaveBeenCalled();
    const printed = errors.mock.calls.flat().join("\n");
    expect(printed).toContain(`Usage: DATABASE_DIRECT_URL=<url> yarn main-playlist:${command} `);
    expect(packageJson.scripts[`main-playlist:${command}`]).toContain(
      `scripts/main-playlist/${command}.ts`,
    );
    expect(printed).not.toContain("s3cret-pass");
  });

  it("prints a failed query's code but none of its SQL, parameters or pg message", async () => {
    const fetchPlaylist = jest.fn().mockRejectedValue(failedSessionsInsert());

    expect(await runLoad([PLAYLIST_ID, "--confirm", HOST], fetchPlaylist)).toBe(1);

    const printed = errors.mock.calls.flat().join("\n");
    expect(printed).toContain("code 23505");
    for (const secret of QUERY_ERROR_SECRETS) expect(printed).not.toContain(secret);
  });

  it("prints the Spotify client's own message when the playlist can't be fetched", async () => {
    const notFound = Object.assign(new Error("Failed to use playlist: Playlist not found"), {
      status: 404,
    });
    const fetchPlaylist = jest.fn().mockRejectedValue(notFound);

    expect(await runLoad([PLAYLIST_ID, "--confirm", HOST], fetchPlaylist)).toBe(1);

    expect(errors.mock.calls.flat().join("\n")).toContain(
      "Fetching the playlist failed (404); nothing was written: Failed to use playlist: Playlist not found",
    );
  });
});
