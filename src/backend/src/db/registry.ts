import type { NodePgQueryResultHKT } from "drizzle-orm/node-postgres";
import type { PgDatabase } from "drizzle-orm/pg-core";
import type * as schema from "@/db/schema";
import { GamePlaysRepo } from "@/db/repos/gamePlays.repo";
import { GamesRepo } from "@/db/repos/games.repo";
import { PlaylistsRepo } from "@/db/repos/playlists.repo";
import { SessionsRepo } from "@/db/repos/sessions.repo";
import { TracksRepo } from "@/db/repos/tracks.repo";
import { UsersRepo } from "@/db/repos/users.repo";

// Kept free of app config so scripts can bind repos to their own (direct-URL) connection.

/** The root database or an open transaction; every repo runs against either. */
export type DbExecutor = PgDatabase<NodePgQueryResultHKT, typeof schema>;

export function buildRepos(exec: DbExecutor) {
  return {
    users: new UsersRepo(exec),
    sessions: new SessionsRepo(exec),
    tracks: new TracksRepo(exec),
    playlists: new PlaylistsRepo(exec),
    games: new GamesRepo(exec),
    gamePlays: new GamePlaysRepo(exec),
  };
}

export type Repos = ReturnType<typeof buildRepos>;
