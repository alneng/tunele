import {
  bigint,
  bigserial,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  unique,
} from "drizzle-orm/pg-core";
import type { TrackGuess } from "@/types/game.types";
import { games } from "./games";
import { users } from "./users";

export const gamePlays = pgTable(
  "game_plays",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userSub: text("user_sub")
      .notNull()
      .references(() => users.googleSub, { onDelete: "cascade" }),
    gameId: bigint("game_id", { mode: "number" })
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    hasStarted: boolean("has_started").notNull(),
    hasFinished: boolean("has_finished").notNull(),
    guessList: jsonb("guess_list").$type<TrackGuess[]>().notNull(),
  },
  // Leading with user_sub lets this constraint's index also serve per-user listing.
  (t) => [unique("game_plays_user_game").on(t.userSub, t.gameId)],
);
