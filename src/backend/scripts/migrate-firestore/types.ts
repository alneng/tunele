import type {
  gamePlays,
  games,
  playlistResets,
  playlists,
  playlistTracks,
  sessions,
  tracks,
  users,
} from "@/db/schema";
import type {
  FirebaseGameTrack,
  FirebaseMainPlaylist,
  FirebaseTrack,
  FirebaseUser,
  PlaylistResetStatus,
} from "@/types/firebase.types";
import type { FirestoreSessionData } from "@/types/session.types";

export type RawDoc<T> = { id: string; data: T };

// Firestore omits absent fields, and documents written by older code lack several of them.
export type RawUser = Partial<FirebaseUser>;
export type RawSession = FirestoreSessionData;
export type RawTrack = FirebaseTrack;
// Firestore returns map keys as strings, so stats arrive as { "0": n, ... }.
export type RawGame = Omit<FirebaseGameTrack, "stats"> & { stats?: Record<string, number> };
export type RawMainSnapshot = Omit<FirebaseMainPlaylist, "resetHistory"> & {
  resetHistory?: PlaylistResetStatus[];
};
export type RawCustomPlaylist = Omit<RawMainSnapshot, "createdAt"> & {
  createdAt?: string;
  updatedAt?: string;
  gameTracks?: RawGame[];
  spotifySnapshotId?: string;
};

export const COLLECTIONS = [
  "users",
  "sessions",
  "gameTracks",
  "allTracks",
  "customPlaylists",
] as const;
export type CollectionName = (typeof COLLECTIONS)[number];

export type FirestoreExport = {
  users: RawDoc<RawUser>[];
  sessions: RawDoc<RawSession>[];
  gameTracks: RawDoc<RawGame>[];
  allTracks: RawDoc<RawMainSnapshot>[];
  customPlaylists: RawDoc<RawCustomPlaylist>[];
};

export const MAIN_PLAYLIST_KEY = "main";
/** `"main"` or a Spotify playlist ID. */
export type PlaylistKey = string;

export function gameKey(playlistKey: PlaylistKey, gameNumber: number): string {
  return `${playlistKey}#${gameNumber}`;
}

type Insert<T extends { $inferInsert: unknown }> = Required<T["$inferInsert"]>;

export type UserRow = Insert<typeof users>;
export type SessionRow = Insert<typeof sessions>;
export type TrackRow = Omit<Insert<typeof tracks>, "id">;
type PlaylistRow = Omit<Insert<typeof playlists>, "id"> & { key: PlaylistKey };
export type PlaylistTrackRow = Omit<Insert<typeof playlistTracks>, "playlistId" | "trackId"> & {
  playlistKey: PlaylistKey;
  spotifyId: string;
};
export type PlaylistResetRow = Omit<Insert<typeof playlistResets>, "id" | "playlistId"> & {
  playlistKey: PlaylistKey;
};
export type GameRow = Omit<Insert<typeof games>, "id" | "playlistId" | "trackId"> & {
  playlistKey: PlaylistKey;
  spotifyId: string;
};
export type GamePlayRow = Omit<Insert<typeof gamePlays>, "id" | "gameId"> & {
  playlistKey: PlaylistKey;
  gameNumber: number;
};

export type RowSets = {
  users: UserRow[];
  sessions: SessionRow[];
  tracks: TrackRow[];
  playlists: PlaylistRow[];
  playlistTracks: PlaylistTrackRow[];
  playlistResets: PlaylistResetRow[];
  games: GameRow[];
  gamePlays: GamePlayRow[];
};
export type TableName = keyof RowSets;

export type IssueRef = Record<string, string | number>;

/** A row dropped, or kept with a substitute value because its source field was unusable. */
export type RowIssue = { table: TableName; reason: string; ref?: IssueRef };

export type DriftKind =
  | "metadata"
  | "preview_missing"
  | "preview_conflict"
  | "null_preview_partial"
  | "null_preview_position_playable";
export type DriftCase = { kind: DriftKind; spotifyId: string; sources: string[] };

type FatalKind =
  | "spotify_id_url_conflict"
  | "url_id_mismatch"
  | "invalid_spotify_id"
  | "unparseable_url"
  | "missing_game_preview"
  | "invalid_timestamp"
  | "duplicate_game_number"
  | "duplicate_game_date"
  | "game_date_mismatch"
  | "no_main_tracklist";
export type FatalIssue = { kind: FatalKind; ref: IssueRef };

export type TransformReport = {
  sourceCounts: Record<CollectionName, number>;
  counts: Record<TableName, number>;
  dropped: RowIssue[];
  fallbacks: RowIssue[];
  drift: DriftCase[];
  /** Any entry here stops the run before it loads: the source cannot be mapped faithfully. */
  fatal: FatalIssue[];
};

export type TransformResult = { rows: RowSets; report: TransformReport };
