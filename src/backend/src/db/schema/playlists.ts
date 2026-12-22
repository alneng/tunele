import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { tracks } from "./tracks";

export const playlistSource = pgEnum("playlist_source", ["main", "spotify"]);

export const playlists = pgTable(
  "playlists",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    source: playlistSource("source").notNull(),
    spotifyPlaylistId: text("spotify_playlist_id").unique(),
    spotifySnapshotId: text("spotify_snapshot_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      "playlists_source_check",
      sql`(${t.source} = 'main' AND ${t.spotifyPlaylistId} IS NULL) OR (${t.source} = 'spotify' AND ${t.spotifyPlaylistId} IS NOT NULL)`,
    ),
    uniqueIndex("playlists_one_main")
      .on(t.source)
      .where(sql`${t.source} = 'main'`),
  ],
);

// Keyed by position because a Spotify playlist can list the same track more than once.
export const playlistTracks = pgTable(
  "playlist_tracks",
  {
    playlistId: bigint("playlist_id", { mode: "number" })
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
    trackId: bigint("track_id", { mode: "number" })
      .notNull()
      .references(() => tracks.id),
  },
  (t) => [
    primaryKey({ columns: [t.playlistId, t.position] }),
    index("playlist_tracks_by_track").on(t.playlistId, t.trackId),
  ],
);

export const playlistResets = pgTable(
  "playlist_resets",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    playlistId: bigint("playlist_id", { mode: "number" })
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
    spotifySnapshotId: text("spotify_snapshot_id"),
  },
  (t) => [unique("playlist_resets_uniq").on(t.playlistId, t.resetAt)],
);
