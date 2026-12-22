import type { GameResult } from "@/types/game.types";
import type {
  FirestoreExport,
  RawCustomPlaylist,
  RawDoc,
  RawGame,
  RawMainSnapshot,
  RawSession,
  RawTrack,
  RawUser,
} from "../../scripts/migrate-firestore/types";

export const NOW = new Date("2026-12-21T12:00:00.000Z");

/** A valid 22-character Spotify ID derived from a short readable name. */
export function sid(name: string): string {
  return name.replace(/[^A-Za-z0-9]/g, "").padEnd(22, "0");
}

export const trackUrl = (id: string) => `https://open.spotify.com/track/${id}`;
export const episodeUrl = (id: string) => `https://open.spotify.com/episode/${id}`;
export const previewUrl = (tag: string) => `https://p.scdn.co/mp3-preview/${tag}`;

export function entry(name: string, overrides: Partial<RawTrack> = {}): RawTrack {
  const id = sid(name);
  return {
    song: `Song ${name}`,
    artists: [`Artist ${name}`],
    spotifyUri: id,
    albumCover: `https://i.scdn.co/image/${name}`,
    externalUrl: trackUrl(id),
    trackPreview: previewUrl(name),
    playedBefore: false,
    ...overrides,
  };
}

export function game(
  name: string,
  id: number,
  date: string,
  overrides: Partial<RawGame> = {},
): RawGame {
  const spotifyId = sid(name);
  return {
    song: `Song ${name}`,
    artists: [`Artist ${name}`],
    albumCover: `https://i.scdn.co/image/${name}`,
    externalUrl: trackUrl(spotifyId),
    trackPreview: previewUrl(`${name}-game`),
    id,
    date,
    stats: { "0": 0, "1": 0, "2": 0, "3": 0, "4": 0, "5": 0, "6": 0 },
    totalPlays: 0,
    ...overrides,
  };
}

/** A main `allTracks` snapshot; its document ID is its Eastern `createdAt`, as the server writes it. */
export function mainSnapshot(
  createdAt: string,
  tracklist: RawTrack[],
  overrides: Partial<RawMainSnapshot> = {},
): RawDoc<RawMainSnapshot> {
  return {
    id: createdAt,
    data: { createdAt, snapshotId: "snapshot-0000", tracklist, resetHistory: [], ...overrides },
  };
}

/** A main `gameTracks` document; its ID is the game date. */
export function mainGame(game: RawGame): RawDoc<RawGame> {
  return { id: game.date, data: game };
}

export function customPlaylist(
  id: string,
  overrides: Partial<RawCustomPlaylist> = {},
): RawDoc<RawCustomPlaylist> {
  return {
    id,
    data: {
      createdAt: "2024-01-01 09:00:00",
      updatedAt: "2024-01-01 09:00:00",
      snapshotId: "snapshot-0000",
      spotifySnapshotId: `spotify-snapshot-${id}`,
      tracklist: [],
      gameTracks: [],
      resetHistory: [],
      ...overrides,
    },
  };
}

export function user(sub: string, overrides: Partial<RawUser> = {}): RawDoc<RawUser> {
  return {
    id: sub,
    data: {
      email: `${sub}@example.com`,
      googleSub: sub,
      lastLoginAt: "2026-12-01T10:00:00.000Z",
      data: { main: [], custom: {} },
      ...overrides,
    },
  };
}

export function session(
  sessionId: string,
  overrides: Partial<RawSession> = {},
): RawDoc<RawSession> {
  return {
    id: sessionId,
    data: {
      sessionId,
      userId: "sub-a",
      email: "sub-a@example.com",
      name: "User A",
      googleRefreshToken: "encrypted-refresh-token-a",
      createdAt: "2026-12-20T08:00:00.000Z",
      expiresAt: "2026-12-27T08:00:00.000Z",
      lastAccessed: "2026-12-21T09:00:00.000Z",
      metadata: { ipAddress: "203.0.113.7" },
      ...overrides,
    },
  };
}

export function sourceOf(collections: Partial<FirestoreExport>): FirestoreExport {
  return {
    users: [],
    sessions: [],
    gameTracks: [],
    allTracks: [mainSnapshot("2024-01-01 00:00:00", [])],
    customPlaylists: [],
    ...collections,
  };
}

export function gameResult(id: number, overrides: Partial<GameResult> = {}): GameResult {
  return {
    id,
    score: 2,
    hasStarted: true,
    hasFinished: true,
    guessList: [
      {
        answer: {
          song: "Wrong Song",
          artists: ["Someone"],
          formattedString: "Wrong Song - Someone",
        },
        isCorrect: false,
        isSkipped: false,
        isArtist: true,
      },
      {
        answer: { song: "", artists: [], formattedString: "" },
        isCorrect: false,
        isSkipped: true,
        isArtist: false,
      },
    ],
    ...overrides,
  };
}

export const LIVE_SESSION = "00000000-0000-4000-8000-0000000000a1";
export const LIVE_SESSION_V6 = "00000000-0000-4000-8000-0000000000a2";
export const EXPIRED_SESSION = "00000000-0000-4000-8000-0000000000b1";

/**
 * A small export shaped like production: two main snapshots, custom playlists with resets and a
 * repeated track, games before and after resets, an episode game, and users with main, custom,
 * duplicate (the finished one first, then second) and unmatched results. Tracks played since the
 * latest reset are marked playedBefore.
 */
export function backfillSource(): FirestoreExport {
  return sourceOf({
    allTracks: [
      mainSnapshot("2024-06-01 10:00:00", [
        entry("m1"),
        entry("m2", { playedBefore: true }),
        entry("m3"),
        entry("np", { trackPreview: null, nullPreview: true }),
      ]),
      mainSnapshot("2024-01-01 00:00:00", [entry("old1"), entry("m1")], {
        resetHistory: [{ resetAt: "2024-01-01" }],
      }),
    ],
    gameTracks: [
      mainGame(game("m1", 1, "2024-03-01", { createdAt: "2024-03-01 00:00:05" })),
      mainGame(game("m2", 2, "2024-06-02", { createdAt: "2024-06-02 00:00:03" })),
      mainGame(
        game("ep", 3, "2024-06-03", {
          createdAt: "2024-06-03 00:00:04",
          externalUrl: episodeUrl(sid("ep")),
          stats: { "1": 4, "6": 2 },
        }),
      ),
    ],
    customPlaylists: [
      customPlaylist("plGames", {
        updatedAt: "2024-05-02 08:00:00",
        tracklist: [entry("c1"), entry("c2", { playedBefore: true }), entry("c3")],
        resetHistory: [
          { resetAt: "2024-05-02", spotifySnapshotId: "snap-2" },
          { resetAt: "2024-02-01" },
        ],
        gameTracks: [game("c1", 1, "2024-05-01"), game("c2", 2, "2024-05-02")],
      }),
      customPlaylist("plDup", {
        spotifySnapshotId: undefined,
        tracklist: [entry("x", { playedBefore: true }), entry("y"), entry("x")],
        gameTracks: [game("x", 1, "2024-07-01")],
      }),
    ],
    users: [
      user("sub-a", {
        data: {
          main: [gameResult(2), gameResult(1), gameResult(1, { score: 6, hasFinished: false })],
          custom: {
            plGames: [
              gameResult(2, { score: 6, hasFinished: false }),
              gameResult(2, { score: 0 }),
              gameResult(1),
            ],
            plDup: [],
          },
        },
      }),
      user("sub-b", {
        data: { main: [gameResult(99)], custom: { plGone: [gameResult(1)] } },
      }),
      user("sub-c", { data: undefined, lastLoginAt: undefined }),
    ],
    sessions: [
      session(LIVE_SESSION),
      session(LIVE_SESSION_V6, { metadata: { ipAddress: "2001:DB8:0:0::7" } }),
      session(EXPIRED_SESSION, {
        userId: "sub-b",
        email: "sub-b@example.com",
        googleRefreshToken: "encrypted-refresh-token-b",
        expiresAt: "2026-12-01T00:00:00.000Z",
      }),
    ],
  });
}
