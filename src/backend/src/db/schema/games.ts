import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  date,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { playlists } from "./playlists";
import { tracks } from "./tracks";

export const games = pgTable(
  "games",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    playlistId: bigint("playlist_id", { mode: "number" })
      .notNull()
      .references(() => playlists.id, { onDelete: "cascade" }),
    gameNumber: integer("game_number").notNull(),
    // A calendar label with no zone; string mode keeps it "yyyy-MM-dd" instead of a shifted Date.
    gameDate: date("game_date", { mode: "string" }).notNull(),
    trackId: bigint("track_id", { mode: "number" })
      .notNull()
      .references(() => tracks.id),
    previewUrl: text("preview_url").notNull(),
    // Index i counts finishes with score i (0-6); Postgres arrays are 1-based in SQL.
    stats: integer("stats")
      .array()
      .notNull()
      .default(sql`'{0,0,0,0,0,0,0}'`),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("games_playlist_date").on(t.playlistId, t.gameDate),
    unique("games_playlist_number").on(t.playlistId, t.gameNumber),
    index("games_by_track").on(t.playlistId, t.trackId),
  ],
);
