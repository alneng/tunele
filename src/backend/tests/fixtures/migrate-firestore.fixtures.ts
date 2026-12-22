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
