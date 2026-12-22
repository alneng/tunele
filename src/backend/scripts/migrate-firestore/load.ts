import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { chunks } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import * as schema from "@/db/schema";
import {
  gamePlays,
  games,
  playlistResets,
  playlists,
  playlistTracks,
  sessions,
  tracks,
  users,
} from "@/db/schema";
import { MAIN_PLAYLIST_KEY, type PlaylistKey, type RowSets, type TableName } from "./types";

export type LoadSummary = Record<TableName, number>;

const APP_TABLES = (Object.values(schema) as unknown[]).filter((value): value is PgTable =>
  is(value, PgTable),
);

export function gameKey(playlistKey: PlaylistKey, gameNumber: number): string {
  return `${playlistKey}#${gameNumber}`;
}

function resolve<K, V>(ids: Map<K, V>, key: K, what: string): V {
  const id = ids.get(key);
  if (id === undefined) throw new Error(`Unresolved ${what}: ${String(key)}`);
  return id;
}

async function insertAll<T>(rows: T[], insert: (chunk: T[]) => Promise<unknown[]>) {
  let inserted = 0;
  for (const [, chunk] of chunks(rows)) inserted += (await insert(chunk)).length;
  return inserted;
}

/**
 * Replaces every app table's contents with `rows`. Run it inside a transaction: it truncates first,
 * and throws on any reference it cannot resolve, so only the caller's rollback keeps the previous
 * contents.
 */
export async function load(db: DbExecutor, rows: RowSets): Promise<LoadSummary> {
  const tables = sql.join(
    APP_TABLES.map((table) => sql.identifier(getTableName(table))),
    sql`, `,
  );
  await db.execute(sql`TRUNCATE ${tables} RESTART IDENTITY CASCADE`);

  const userSubs = new Set(rows.users.map((u) => u.googleSub));
  const knownUser = (sub: string) => {
    if (!userSubs.has(sub)) throw new Error(`Unresolved user: ${sub}`);
    return sub;
  };

  const usersInserted = await insertAll(rows.users, (chunk) =>
    db
      .insert(users)
      .values(
        chunk.map((u) => ({ googleSub: u.googleSub, email: u.email, lastLoginAt: u.lastLoginAt })),
      )
      .returning({ googleSub: users.googleSub }),
  );

  const sessionsInserted = await insertAll(rows.sessions, (chunk) =>
    db
      .insert(sessions)
      .values(
        chunk.map((s) => ({
          sessionId: s.sessionId,
          userSub: knownUser(s.userSub),
          email: s.email,
          name: s.name,
          googleRefreshToken: s.googleRefreshToken,
          ipAddress: s.ipAddress,
          createdAt: s.createdAt,
          expiresAt: s.expiresAt,
          lastAccessed: s.lastAccessed,
        })),
      )
      .returning({ sessionId: sessions.sessionId }),
  );

  const trackIds = new Map<string, number>();
  const tracksInserted = await insertAll(rows.tracks, async (chunk) => {
    const returned = await db
      .insert(tracks)
      .values(
        chunk.map((t) => ({
          spotifyId: t.spotifyId,
          spotifyExternalUrl: t.spotifyExternalUrl,
          song: t.song,
          artists: t.artists,
          albumCover: t.albumCover,
          previewUrl: t.previewUrl,
          previewUnavailable: t.previewUnavailable,
        })),
      )
      .returning({ id: tracks.id, spotifyId: tracks.spotifyId });
    for (const t of returned) trackIds.set(t.spotifyId, t.id);
    return returned;
  });

  const playlistIds = new Map<PlaylistKey, number>();
  const playlistKeys = new Map<number, PlaylistKey>();
  const playlistsInserted = await insertAll(rows.playlists, async (chunk) => {
    const returned = await db
      .insert(playlists)
      .values(
        chunk.map((p) => ({
          source: p.source,
          spotifyPlaylistId: p.spotifyPlaylistId,
          spotifySnapshotId: p.spotifySnapshotId,
          createdAt: p.createdAt,
        })),
      )
      .returning({ id: playlists.id, spotifyPlaylistId: playlists.spotifyPlaylistId });
    for (const p of returned) {
      const key = p.spotifyPlaylistId ?? MAIN_PLAYLIST_KEY;
      playlistIds.set(key, p.id);
      playlistKeys.set(p.id, key);
    }
    return returned;
  });

  const playlistTracksInserted = await insertAll(rows.playlistTracks, (chunk) =>
    db
      .insert(playlistTracks)
      .values(
        chunk.map((pt) => ({
          playlistId: resolve(playlistIds, pt.playlistKey, "playlist"),
          position: pt.position,
          trackId: resolve(trackIds, pt.spotifyId, "track"),
        })),
      )
      .returning({ position: playlistTracks.position }),
  );

  const playlistResetsInserted = await insertAll(rows.playlistResets, (chunk) =>
    db
      .insert(playlistResets)
      .values(
        chunk.map((r) => ({
          playlistId: resolve(playlistIds, r.playlistKey, "playlist"),
          resetAt: r.resetAt,
          spotifySnapshotId: r.spotifySnapshotId,
        })),
      )
      .returning({ id: playlistResets.id }),
  );

  const gameIds = new Map<string, number>();
  const gamesInserted = await insertAll(rows.games, async (chunk) => {
    const returned = await db
      .insert(games)
      .values(
        chunk.map((g) => ({
          playlistId: resolve(playlistIds, g.playlistKey, "playlist"),
          gameNumber: g.gameNumber,
          gameDate: g.gameDate,
          trackId: resolve(trackIds, g.spotifyId, "track"),
          previewUrl: g.previewUrl,
          stats: g.stats,
          createdAt: g.createdAt,
        })),
      )
      .returning({ id: games.id, playlistId: games.playlistId, gameNumber: games.gameNumber });
    for (const g of returned) {
      gameIds.set(gameKey(resolve(playlistKeys, g.playlistId, "playlist ID"), g.gameNumber), g.id);
    }
    return returned;
  });

  const gamePlaysInserted = await insertAll(rows.gamePlays, (chunk) =>
    db
      .insert(gamePlays)
      .values(
        chunk.map((p) => ({
          userSub: knownUser(p.userSub),
          gameId: resolve(gameIds, gameKey(p.playlistKey, p.gameNumber), "game"),
          score: p.score,
          hasStarted: p.hasStarted,
          hasFinished: p.hasFinished,
          guessList: p.guessList,
        })),
      )
      .returning({ id: gamePlays.id }),
  );

  return {
    users: usersInserted,
    sessions: sessionsInserted,
    tracks: tracksInserted,
    playlists: playlistsInserted,
    playlistTracks: playlistTracksInserted,
    playlistResets: playlistResetsInserted,
    games: gamesInserted,
    gamePlays: gamePlaysInserted,
  };
}
