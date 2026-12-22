import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isPathInside, resolveArchivePath } from "../scripts/migrate-firestore/archive";
import {
  parseEasternTimestamp,
  spotifyIdFromUrl,
  transform,
} from "../scripts/migrate-firestore/transform";
import {
  gameKey,
  type DriftKind,
  type FirestoreExport,
  type FatalIssue,
  type RowIssue,
} from "../scripts/migrate-firestore/types";
import { normalizeIp } from "../scripts/migrate-firestore/validate";
import type { GameResult } from "@/types/game.types";
import {
  NOW,
  customPlaylist,
  entry,
  episodeUrl,
  game,
  mainGame,
  mainSnapshot,
  previewUrl,
  session,
  sid,
  sourceOf,
  trackUrl,
  user,
} from "@test/fixtures/migrate-firestore.fixtures";

const SESSION_A = "00000000-0000-4000-8000-00000000000a";
const SESSION_B = "00000000-0000-4000-8000-00000000000b";
const SESSION_C = "00000000-0000-4000-8000-00000000000c";
const SESSION_D = "00000000-0000-4000-8000-00000000000d";

const result = (id: number): GameResult => ({
  id,
  score: 3,
  hasStarted: true,
  hasFinished: true,
  guessList: [],
});

describe("migrate-firestore transform", () => {
  it("maps users by document ID and keeps docs without googleSub, lastLoginAt or data", () => {
    const { rows } = transform(
      sourceOf({
        users: [
          user("sub-full"),
          user("sub-legacy", { googleSub: undefined, lastLoginAt: undefined }),
          user("sub-nodata", { data: undefined }),
        ],
      }),
      NOW,
    );

    expect(rows.users).toEqual([
      {
        googleSub: "sub-full",
        email: "sub-full@example.com",
        lastLoginAt: new Date("2026-12-01T10:00:00.000Z"),
      },
      { googleSub: "sub-legacy", email: "sub-legacy@example.com", lastLoginAt: null },
      {
        googleSub: "sub-nodata",
        email: "sub-nodata@example.com",
        lastLoginAt: new Date("2026-12-01T10:00:00.000Z"),
      },
    ]);
    expect(rows.gamePlays).toEqual([]);
  });

  it("lists every result of a user dropped for a missing email as a dropped play", () => {
    const { rows, report } = transform(
      sourceOf({
        users: [
          user("sub-noemail", {
            email: undefined,
            data: { main: [result(1)], custom: { plKnown: [result(2)] } },
          }),
        ],
        gameTracks: [mainGame(game("m1", 1, "2024-03-01", { createdAt: "2024-03-01 08:00:00" }))],
        customPlaylists: [customPlaylist("plKnown", { gameTracks: [game("c2", 2, "2024-05-01")] })],
      }),
      NOW,
    );

    expect(rows.users).toEqual([]);
    expect(rows.gamePlays).toEqual([]);
    expect(report.dropped).toEqual([
      { table: "users", reason: "missing email", ref: { googleSub: "sub-noemail" } },
      {
        table: "gamePlays",
        reason: "user dropped",
        ref: { userSub: "sub-noemail", playlist: "main", gameNumber: 1, index: 0 },
      },
      {
        table: "gamePlays",
        reason: "user dropped",
        ref: { userSub: "sub-noemail", playlist: "plKnown", gameNumber: 2, index: 0 },
      },
    ]);
  });

  it("keeps only unexpired sessions of known users and reports the drops without personal data", () => {
    const { rows, report } = transform(
      sourceOf({
        users: [user("sub-a")],
        sessions: [
          session(SESSION_A),
          session(SESSION_B, { metadata: undefined }),
          session(SESSION_C, { expiresAt: NOW.toISOString() }),
          session(SESSION_D, { userId: "sub-gone" }),
        ],
      }),
      NOW,
    );

    expect(rows.sessions).toEqual([
      {
        sessionId: SESSION_A,
        userSub: "sub-a",
        email: "sub-a@example.com",
        name: "User A",
        googleRefreshToken: "encrypted-refresh-token-a",
        ipAddress: "203.0.113.7",
        createdAt: new Date("2026-12-20T08:00:00.000Z"),
        expiresAt: new Date("2026-12-27T08:00:00.000Z"),
        lastAccessed: new Date("2026-12-21T09:00:00.000Z"),
      },
      expect.objectContaining({ sessionId: SESSION_B, ipAddress: null }),
    ]);
    expect(report.dropped).toEqual([
      { table: "sessions", reason: "expired" },
      { table: "sessions", reason: "unknown user", ref: { userSub: "sub-gone" } },
    ]);
    expect(report.counts.sessions).toBe(2);

    const printed = JSON.stringify(report);
    for (const secret of [
      SESSION_A,
      SESSION_B,
      SESSION_C,
      SESSION_D,
      "@example.com",
      "encrypted-refresh",
      "203.0.113",
    ]) {
      expect(printed).not.toContain(secret);
    }
  });

  it.each([
    ["an IPv6 address with a zone ID", "fe80::1%eth0"],
    ["text that is no IP", "not-an-ip"],
  ])("stores %s as a NULL session IP and records the fallback", (_label, ipAddress) => {
    const { rows, report } = transform(
      sourceOf({
        users: [user("sub-a")],
        sessions: [session(SESSION_A, { metadata: { ipAddress } })],
      }),
      NOW,
    );

    expect(rows.sessions).toEqual([expect.objectContaining({ ipAddress: null })]);
    expect(report.fallbacks).toEqual([
      { table: "sessions", reason: "ip_address is not a valid IP; stored as NULL" },
    ]);
  });

  it.each([
    ["an IPv4 address", "203.0.113.7", "203.0.113.7"],
    ["an expanded IPv6 address", "2001:DB8:0:0::7", "[2001:db8::7]"],
    ["an IPv6 zone ID", "fe80::1%eth0", "fe80::1%eth0"],
    ["no address", null, null],
  ])("normalizes %s for comparison without throwing", (_label, ip, expected) => {
    expect(normalizeIp(ip)).toBe(expected);
  });

  it("creates the main playlist at its earliest snapshot and custom playlists at their Eastern createdAt", () => {
    const { rows } = transform(
      sourceOf({
        allTracks: [
          mainSnapshot("2025-07-01 09:30:00", []),
          mainSnapshot("2023-05-20 20:15:00", []),
        ],
        customPlaylists: [
          customPlaylist("plWithSnapshot", { createdAt: "2024-01-15 23:30:00" }),
          customPlaylist("plNoSnapshot", {
            createdAt: "2024-07-15 23:30:00",
            spotifySnapshotId: undefined,
          }),
        ],
      }),
      NOW,
    );

    expect(rows.playlists).toEqual([
      {
        key: "main",
        source: "main",
        spotifyPlaylistId: null,
        spotifySnapshotId: null,
        createdAt: new Date("2023-05-21T00:15:00.000Z"),
      },
      {
        key: "plWithSnapshot",
        source: "spotify",
        spotifyPlaylistId: "plWithSnapshot",
        spotifySnapshotId: "spotify-snapshot-plWithSnapshot",
        createdAt: new Date("2024-01-16T04:30:00.000Z"),
      },
      {
        key: "plNoSnapshot",
        source: "spotify",
        spotifyPlaylistId: "plNoSnapshot",
        spotifySnapshotId: null,
        createdAt: new Date("2024-07-16T03:30:00.000Z"),
      },
    ]);
  });

  it.each([
    ["the day before spring forward (EST)", "2024-03-09 12:00:00", "2024-03-09T17:00:00.000Z"],
    ["spring-forward day (EDT)", "2024-03-10 12:00:00", "2024-03-10T16:00:00.000Z"],
    ["the day before fall back (EDT)", "2024-11-02 23:59:59", "2024-11-03T03:59:59.000Z"],
    ["fall-back day (EST)", "2024-11-03 12:00:00", "2024-11-03T17:00:00.000Z"],
  ])("parses a main game createdAt on %s in Eastern time", (_label, createdAt, utc) => {
    const { rows } = transform(
      sourceOf({ gameTracks: [mainGame(game("a", 1, "2024-03-09", { createdAt }))] }),
      NOW,
    );

    expect(rows.games[0].createdAt.toISOString()).toBe(utc);
  });

  it.each([
    ["the latest reset on its date", "2024-06-02", "2024-06-02T04:00:05.000Z"],
    ["00:00 Eastern on a date without a reset", "2024-06-03", "2024-06-03T04:00:00.000Z"],
  ])("dates a main game without createdAt at %s", (_label, date, utc) => {
    const { rows, report } = transform(
      sourceOf({
        allTracks: [
          mainSnapshot("2024-06-02 00:00:03", [entry("a")]),
          mainSnapshot("2024-06-02 00:00:05", [entry("a")]),
          mainSnapshot("2024-06-01 23:59:59", [entry("a")]),
        ],
        gameTracks: [mainGame(game("a", 1, date))],
      }),
      NOW,
    );

    expect(rows.games[0].createdAt.toISOString()).toBe(utc);
    expect(report.fallbacks).toEqual([
      expect.objectContaining({ table: "games", ref: { playlist: "main", gameNumber: 1 } }),
    ]);
    expect(report.fatal).toEqual([]);
  });

  it("reports the main games' own fatal issues when there is no main tracklist", () => {
    const { report } = transform(
      sourceOf({
        allTracks: [],
        gameTracks: [mainGame(game("a", 1, "2024-03-01", { trackPreview: null }))],
      }),
      NOW,
    );

    expect(report.fatal).toEqual([
      { kind: "no_main_tracklist", ref: { collection: "allTracks" } },
      { kind: "missing_game_preview", ref: { playlist: "main", gameNumber: 1 } },
    ]);
  });

  it("rejects a malformed Eastern timestamp", () => {
    expect(parseEasternTimestamp("2024-03-09T12:00:00Z")).toBeNull();
  });

  it("lists the latest main snapshot and every custom position, duplicates included", () => {
    const { rows } = transform(
      sourceOf({
        allTracks: [
          mainSnapshot("2024-06-01 10:00:00", [entry("new1"), entry("new2")]),
          mainSnapshot("2024-01-01 10:00:00", [entry("old")]),
        ],
        customPlaylists: [
          customPlaylist("plDup", { tracklist: [entry("x"), entry("y"), entry("x")] }),
        ],
      }),
      NOW,
    );

    expect(rows.playlistTracks).toEqual([
      { playlistKey: "main", position: 0, spotifyId: sid("new1") },
      { playlistKey: "main", position: 1, spotifyId: sid("new2") },
      { playlistKey: "plDup", position: 0, spotifyId: sid("x") },
      { playlistKey: "plDup", position: 1, spotifyId: sid("y") },
      { playlistKey: "plDup", position: 2, spotifyId: sid("x") },
    ]);
    // Older snapshots still feed the tracks table.
    expect(rows.tracks.map((t) => t.spotifyId)).toContain(sid("old"));
  });

  it("records a main reset per snapshot, with or without resetHistory, and custom resets at 00:00 UTC", () => {
    const legacy = mainSnapshot("2023-05-20 20:15:00", []);
    delete legacy.data.resetHistory;
    const { rows, report } = transform(
      sourceOf({
        allTracks: [legacy, mainSnapshot("2024-06-01 10:00:00", [])],
        customPlaylists: [
          customPlaylist("plReset", {
            resetHistory: [
              { resetAt: "2024-05-02", spotifySnapshotId: "snap-2" },
              { resetAt: "2024-02-01" },
            ],
          }),
        ],
      }),
      NOW,
    );

    expect(rows.playlistResets).toEqual([
      {
        playlistKey: "main",
        resetAt: new Date("2023-05-21T00:15:00.000Z"),
        spotifySnapshotId: null,
      },
      {
        playlistKey: "main",
        resetAt: new Date("2024-06-01T14:00:00.000Z"),
        spotifySnapshotId: null,
      },
      {
        playlistKey: "plReset",
        resetAt: new Date("2024-05-02T00:00:00.000Z"),
        spotifySnapshotId: "snap-2",
      },
      {
        playlistKey: "plReset",
        resetAt: new Date("2024-02-01T00:00:00.000Z"),
        spotifySnapshotId: null,
      },
    ]);
    expect(report.fatal).toEqual([]);
  });

  it("maps games with gaps in numbering, string-keyed stats and UTC-midnight custom dates", () => {
    const { rows } = transform(
      sourceOf({
        gameTracks: [
          mainGame(game("m1", 1, "2024-03-01", { createdAt: "2024-03-01 00:00:05" })),
          mainGame(
            game("m4", 4, "2024-03-04", {
              createdAt: "2024-03-04 07:00:00",
              stats: { "0": 2, "3": 5, "6": 1 },
            }),
          ),
        ],
        customPlaylists: [
          customPlaylist("plGames", {
            resetHistory: [{ resetAt: "2024-05-02" }],
            gameTracks: [game("c1", 1, "2024-05-01"), game("c2", 2, "2024-05-02")],
          }),
        ],
      }),
      NOW,
    );

    const byKey = new Map(rows.games.map((g) => [gameKey(g.playlistKey, g.gameNumber), g]));
    expect([...byKey.keys()]).toEqual([
      gameKey("main", 1),
      gameKey("main", 4),
      gameKey("plGames", 1),
      gameKey("plGames", 2),
    ]);
    expect(byKey.get(gameKey("main", 4))).toEqual({
      playlistKey: "main",
      gameNumber: 4,
      gameDate: "2024-03-04",
      spotifyId: sid("m4"),
      previewUrl: previewUrl("m4-game"),
      stats: [2, 0, 0, 5, 0, 0, 1],
      createdAt: new Date("2024-03-04T12:00:00.000Z"),
    });
    expect(byKey.get(gameKey("plGames", 1))?.createdAt).toEqual(
      new Date("2024-05-01T00:00:00.000Z"),
    );

    const resetAt = rows.playlistResets.find((r) => r.playlistKey === "plGames")?.resetAt;
    expect(byKey.get(gameKey("plGames", 2))?.createdAt.getTime()).toBe(resetAt?.getTime());
  });

  it.each([
    ["a track URL", trackUrl(sid("trk")), sid("trk")],
    ["an episode URL", episodeUrl(sid("ep")), sid("ep")],
    ["a URL with a query string", `${trackUrl(sid("q"))}?si=abc`, sid("q")],
    ["a playlist URL", `https://open.spotify.com/playlist/${sid("pl")}`, null],
    ["a 21-character ID", trackUrl(sid("short").slice(0, 21)), null],
    ["a 23-character ID", `${trackUrl(sid("long"))}X`, null],
    ["a missing URL", undefined, null],
  ])("extracts the Spotify ID from %s", (_label, url, expected) => {
    expect(spotifyIdFromUrl(url)).toBe(expected);
  });

  it("creates a track row for a game whose track is in no tracklist, including episodes", () => {
    const episodeId = sid("pod");
    const { rows, report } = transform(
      sourceOf({
        customPlaylists: [
          customPlaylist("plGone", {
            tracklist: [entry("kept")],
            gameTracks: [
              game("removed", 1, "2024-05-01"),
              game("pod", 2, "2024-05-02", { externalUrl: episodeUrl(episodeId) }),
            ],
          }),
        ],
      }),
      NOW,
    );

    expect(rows.tracks).toEqual(
      expect.arrayContaining([
        {
          spotifyId: sid("removed"),
          spotifyExternalUrl: trackUrl(sid("removed")),
          song: "Song removed",
          artists: ["Artist removed"],
          albumCover: "https://i.scdn.co/image/removed",
          previewUrl: previewUrl("removed-game"),
          previewUnavailable: false,
        },
        expect.objectContaining({
          spotifyId: episodeId,
          spotifyExternalUrl: episodeUrl(episodeId),
        }),
      ]),
    );
    expect(rows.games.map((g) => g.spotifyId)).toEqual([sid("removed"), episodeId]);
    expect(report.fatal).toEqual([]);
  });

  type ReconcileCase = {
    source: Partial<FirestoreExport>;
    song: string;
    preview: string | null;
    unavailable: boolean;
    drift: DriftKind[];
  };
  const OLD = "2024-01-01 10:00:00";
  const NEW = "2024-06-01 10:00:00";
  const reconcileCases: [string, ReconcileCase][] = [
    [
      "a newer custom list beats an older main snapshot for metadata",
      {
        source: {
          allTracks: [mainSnapshot(OLD, [entry("t", { song: "Main title" })])],
          customPlaylists: [
            customPlaylist("plNew", { updatedAt: NEW, tracklist: [entry("t", { song: "New" })] }),
          ],
        },
        song: "New",
        preview: previewUrl("t"),
        unavailable: false,
        drift: ["metadata"],
      },
    ],
    [
      "a newer main snapshot beats an older custom list for metadata",
      {
        source: {
          allTracks: [mainSnapshot(NEW, [entry("t", { song: "Main title" })])],
          customPlaylists: [
            customPlaylist("plOld", { updatedAt: OLD, tracklist: [entry("t", { song: "Old" })] }),
          ],
        },
        song: "Main title",
        preview: previewUrl("t"),
        unavailable: false,
        drift: ["metadata"],
      },
    ],
    [
      "a list beats a more recent game for metadata and preview",
      {
        source: {
          customPlaylists: [
            customPlaylist("plList", { updatedAt: OLD, tracklist: [entry("t", { song: "List" })] }),
            customPlaylist("plGame", {
              gameTracks: [game("t", 1, "2025-01-01", { song: "Game" })],
            }),
          ],
        },
        song: "List",
        preview: previewUrl("t"),
        unavailable: false,
        drift: ["metadata", "preview_conflict"],
      },
    ],
    [
      "a non-null preview beats a newer null preview",
      {
        source: {
          customPlaylists: [
            customPlaylist("plOld", { updatedAt: OLD, tracklist: [entry("t")] }),
            customPlaylist("plNew", {
              updatedAt: NEW,
              tracklist: [entry("t", { trackPreview: null })],
            }),
          ],
        },
        song: "Song t",
        preview: previewUrl("t"),
        unavailable: false,
        drift: ["preview_missing"],
      },
    ],
    [
      "the newer of two different previews wins",
      {
        source: {
          customPlaylists: [
            customPlaylist("plOld", { updatedAt: OLD, tracklist: [entry("t")] }),
            customPlaylist("plNew", {
              updatedAt: NEW,
              tracklist: [entry("t", { trackPreview: previewUrl("t-new") })],
            }),
          ],
        },
        song: "Song t",
        preview: previewUrl("t-new"),
        unavailable: false,
        drift: ["preview_conflict"],
      },
    ],
    [
      "every entry flagged nullPreview with no preview marks the track unavailable",
      {
        source: {
          customPlaylists: [
            customPlaylist("plA", {
              tracklist: [entry("t", { trackPreview: null, nullPreview: true })],
            }),
            customPlaylist("plB", {
              tracklist: [entry("t", { trackPreview: null, nullPreview: true })],
            }),
          ],
        },
        song: "Song t",
        preview: null,
        unavailable: true,
        drift: [],
      },
    ],
    [
      "one unflagged entry keeps the track available with an unknown preview",
      {
        source: {
          customPlaylists: [
            customPlaylist("plA", {
              tracklist: [entry("t", { trackPreview: null, nullPreview: true })],
            }),
            customPlaylist("plB", { tracklist: [entry("t", { trackPreview: null })] }),
          ],
        },
        song: "Song t",
        preview: null,
        unavailable: false,
        drift: ["null_preview_partial", "null_preview_position_playable"],
      },
    ],
    [
      "a game's preview overrides nullPreview flags",
      {
        source: {
          customPlaylists: [
            customPlaylist("plA", {
              tracklist: [entry("t", { trackPreview: null, nullPreview: true })],
              gameTracks: [game("t", 1, "2023-01-01")],
            }),
          ],
        },
        song: "Song t",
        preview: previewUrl("t-game"),
        unavailable: false,
        drift: ["preview_missing", "null_preview_position_playable"],
      },
    ],
  ];

  it.each(reconcileCases)("reconciles tracks: %s", (_label, c) => {
    const { rows, report } = transform(sourceOf(c.source), NOW);

    expect(rows.tracks).toEqual([
      expect.objectContaining({
        spotifyId: sid("t"),
        song: c.song,
        previewUrl: c.preview,
        previewUnavailable: c.unavailable,
      }),
    ]);
    expect(report.drift.map((d) => d.kind).sort()).toEqual([...c.drift].sort());
    expect(report.fatal).toEqual([]);
  });

  it("reports each nullPreview position whose track Postgres can still pick", () => {
    const flagged = { trackPreview: null, nullPreview: true };
    const { report } = transform(
      sourceOf({
        allTracks: [mainSnapshot("2024-01-01 00:00:00", [entry("a"), entry("b", flagged)])],
        customPlaylists: [
          customPlaylist("plA", {
            tracklist: [entry("b", flagged), entry("b"), entry("c", flagged)],
          }),
        ],
      }),
      NOW,
    );

    expect(report.drift.filter((d) => d.kind === "null_preview_position_playable")).toEqual([
      { kind: "null_preview_position_playable", spotifyId: sid("b"), sources: ["main position 1"] },
      { kind: "null_preview_position_playable", spotifyId: sid("b"), sources: ["plA position 0"] },
    ]);
  });

  it("resolves user results to games by playlist and number and drops the unmatched", () => {
    const { rows, report } = transform(
      sourceOf({
        users: [
          user("sub-a", {
            data: {
              main: [result(1), result(2)],
              custom: { plKnown: [result(1)], plUnknown: [result(1)] },
            },
          }),
        ],
        gameTracks: [mainGame(game("m1", 1, "2024-03-01", { createdAt: "2024-03-01 08:00:00" }))],
        customPlaylists: [customPlaylist("plKnown", { gameTracks: [game("c1", 1, "2024-05-01")] })],
      }),
      NOW,
    );

    expect(rows.gamePlays).toEqual([
      { userSub: "sub-a", playlistKey: "main", gameNumber: 1, ...omitId(result(1)) },
      { userSub: "sub-a", playlistKey: "plKnown", gameNumber: 1, ...omitId(result(1)) },
    ]);
    expect(report.dropped).toEqual([
      {
        table: "gamePlays",
        reason: "unknown game number",
        ref: { userSub: "sub-a", playlist: "main", gameNumber: 2, index: 1 },
      },
      {
        table: "gamePlays",
        reason: "unknown playlist",
        ref: { userSub: "sub-a", playlist: "plUnknown", gameNumber: 1, index: 0 },
      },
    ]);
  });

  it.each([
    ["a finished result over an earlier unfinished one", [false, true, true], 1, [0, 2]],
    ["the first of two finished results", [true, true], 0, [1]],
    ["the first of two unfinished results", [false, false], 0, [1]],
  ])("keeps %s for one game", (_label, finished, keptIndex, droppedIndexes) => {
    const results = finished.map((hasFinished, score) => ({ ...result(1), score, hasFinished }));
    const { rows, report } = transform(
      sourceOf({
        users: [user("sub-a", { data: { main: results, custom: {} } })],
        gameTracks: [mainGame(game("m1", 1, "2024-03-01", { createdAt: "2024-03-01 08:00:00" }))],
      }),
      NOW,
    );

    expect(rows.gamePlays).toEqual([
      { userSub: "sub-a", playlistKey: "main", gameNumber: 1, ...omitId(results[keptIndex]) },
    ]);
    expect(report.dropped).toEqual(
      droppedIndexes.map((index) => ({
        table: "gamePlays",
        reason: "duplicate result",
        ref: { userSub: "sub-a", playlist: "main", gameNumber: 1, index },
      })),
    );
  });

  type IssueCase = {
    case: string;
    source: Partial<FirestoreExport>;
    fatal?: FatalIssue[];
    dropped?: RowIssue[];
    fallbacks?: RowIssue[];
  };
  const inPlaylist = (overrides: Parameters<typeof customPlaylist>[1]) => ({
    customPlaylists: [customPlaylist("plA", overrides)],
  });
  const issueCases: IssueCase[] = [
    {
      case: "an entry whose URL names another ID",
      source: inPlaylist({ tracklist: [entry("t", { externalUrl: trackUrl(sid("u")) })] }),
      fatal: [
        {
          kind: "url_id_mismatch",
          ref: { source: "custom:plA", position: 0, spotifyId: sid("t") },
        },
      ],
    },
    {
      case: "an entry with a malformed Spotify ID",
      source: inPlaylist({ tracklist: [entry("t", { spotifyUri: "short" })] }),
      fatal: [
        { kind: "invalid_spotify_id", ref: { source: "custom:plA", position: 0, value: "short" } },
      ],
    },
    {
      case: "a game URL without a Spotify ID",
      source: inPlaylist({
        gameTracks: [game("g", 1, "2024-05-01", { externalUrl: "https://example.com/g" })],
      }),
      fatal: [
        {
          kind: "unparseable_url",
          ref: { playlist: "plA", gameNumber: 1, url: "https://example.com/g" },
        },
      ],
    },
    {
      case: "a custom game without a preview",
      source: inPlaylist({ gameTracks: [game("g", 1, "2024-05-01", { trackPreview: null })] }),
      fatal: [{ kind: "missing_game_preview", ref: { playlist: "plA", gameNumber: 1 } }],
    },
    {
      case: "an unparseable custom createdAt",
      source: inPlaylist({ createdAt: "yesterday" }),
      fatal: [
        {
          kind: "invalid_timestamp",
          ref: {
            collection: "customPlaylists",
            doc: "plA",
            field: "createdAt",
            value: "yesterday",
          },
        },
      ],
    },
    {
      case: "an unparseable custom updatedAt",
      source: inPlaylist({ updatedAt: "later" }),
      fatal: [
        {
          kind: "invalid_timestamp",
          ref: { collection: "customPlaylists", doc: "plA", field: "updatedAt", value: "later" },
        },
      ],
    },
    {
      case: "two games with one number",
      source: inPlaylist({
        gameTracks: [game("a", 1, "2024-05-01"), game("b", 1, "2024-05-02")],
      }),
      fatal: [{ kind: "duplicate_game_number", ref: { playlist: "plA", gameNumber: 1 } }],
    },
    {
      case: "two games on one date",
      source: inPlaylist({
        gameTracks: [game("a", 1, "2024-05-01"), game("b", 2, "2024-05-01")],
      }),
      fatal: [
        {
          kind: "duplicate_game_date",
          ref: { playlist: "plA", gameNumber: 2, gameDate: "2024-05-01" },
        },
      ],
    },
    {
      case: "a main game whose date differs from its document ID",
      source: {
        gameTracks: [
          {
            id: "2024-03-02",
            data: game("a", 1, "2024-03-01", { createdAt: "2024-03-01 08:00:00" }),
          },
        ],
      },
      fatal: [{ kind: "game_date_mismatch", ref: { playlist: "main", gameNumber: 1 } }],
    },
    {
      case: "two resets on one date",
      source: inPlaylist({ resetHistory: [{ resetAt: "2024-05-02" }, { resetAt: "2024-05-02" }] }),
      dropped: [
        {
          table: "playlistResets",
          reason: "duplicate reset_at",
          ref: { playlist: "plA", resetAt: "2024-05-02T00:00:00.000Z" },
        },
      ],
    },
    {
      case: "a session ID that is not a UUID",
      source: { users: [user("sub-a")], sessions: [session("not-a-uuid")] },
      dropped: [
        { table: "sessions", reason: "session id is not a UUID", ref: { userSub: "sub-a" } },
      ],
    },
    {
      case: "a custom playlist without updatedAt",
      source: inPlaylist({ updatedAt: undefined }),
      fallbacks: [
        {
          table: "tracks",
          reason: "updatedAt missing; ranked the playlist by createdAt",
          ref: { playlist: "plA" },
        },
      ],
    },
  ];

  it.each(issueCases)("reports $case", ({ source, fatal = [], dropped = [], fallbacks = [] }) => {
    const { report } = transform(sourceOf(source), NOW);

    expect(report.fatal).toEqual(fatal);
    expect(report.dropped).toEqual(dropped);
    expect(report.fallbacks).toEqual(fallbacks);
  });

  it("flags one Spotify ID with two different external URLs as fatal", () => {
    const id = sid("t");
    const otherUrl = `${trackUrl(id)}?context=other`;
    const { report } = transform(
      sourceOf({
        customPlaylists: [
          customPlaylist("plA", { tracklist: [entry("t")] }),
          customPlaylist("plB", { tracklist: [entry("t", { externalUrl: otherUrl })] }),
        ],
      }),
      NOW,
    );

    expect(report.fatal).toEqual([
      {
        kind: "spotify_id_url_conflict",
        ref: { spotifyId: id, urls: `${trackUrl(id)} ${otherUrl}` },
      },
    ]);
  });
});

function omitId({ id: _id, ...rest }: GameResult) {
  return rest;
}

describe("migrate-firestore archive path check", () => {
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
    const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "archive-check-")));
    const root = path.join(base, "repo");
    fs.mkdirSync(path.join(root, "sub"), { recursive: true });
    try {
      expect(() => resolveArchivePath(path.join(root, "sub", "..", "a.json"), root)).toThrow(
        /inside the repository/,
      );
      expect(resolveArchivePath(path.join(root, "..", "a.json"), root)).toBe(
        path.join(base, "a.json"),
      );
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
