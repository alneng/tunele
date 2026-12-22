import { sql } from "drizzle-orm";
import { bigserial, boolean, check, pgTable, text } from "drizzle-orm/pg-core";

export const tracks = pgTable(
  "tracks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    spotifyId: text("spotify_id").notNull().unique(),
    spotifyExternalUrl: text("spotify_external_url").notNull(),
    song: text("song").notNull(),
    artists: text("artists").array().notNull(),
    albumCover: text("album_cover").notNull(),
    previewUrl: text("preview_url"),
    previewUnavailable: boolean("preview_unavailable").notNull().default(false),
  },
  (t) => [
    check("tracks_preview_check", sql`${t.previewUnavailable} = false OR ${t.previewUrl} IS NULL`),
  ],
);
