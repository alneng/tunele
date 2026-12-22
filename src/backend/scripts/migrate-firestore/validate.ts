import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { count, eq, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import { buildRepos, type DbExecutor } from "@/db/registry";
import { eligiblePositionsQuery } from "@/db/repos/playlists.repo";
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
import { savedGameDataTransformer } from "@/transformers/user-data.transformers";
import type { GameResult, SavedGameData } from "@/types/game.types";
import { parseEasternTimestamp, spotifyIdFromUrl } from "./transform";
import {
  MAIN_PLAYLIST_KEY,
  type DroppedRow,
  type FirestoreExport,
  type IssueRef,
  type PlaylistKey,
  type RawTrack,
  type RawUser,
  type TableName,
  type TransformResult,
} from "./types";

export type CheckName = "rowCounts" | "content" | "userApi" | "eligibility" | "games";

export const CHECKS: CheckName[] = ["rowCounts", "content", "userApi", "eligibility", "games"];

/** One mismatch. `ref` holds natural keys only; `fields` names what differs, never the values. */
export type ValidationFailure = {
  check: CheckName;
  table?: TableName;
  ref: IssueRef;
  problem: string;
  fields?: string[];
};

/**
 * A position Firestore offers but Postgres does not, because Postgres tracks plays per track and
 * the same track was played at another position of the list.
 */
export type EligibilityException = { playlist: PlaylistKey; position: number; spotifyId: string };

/**
 * Whether a position Firestore flags nullPreview, but whose track Postgres can pick, passes
 * validation. Postgres marks a preview unavailable per track, and a picked track without a preview
 * is scraped again and marked then if it truly has none.
 */
const ALLOW_PLAYABLE_DESPITE_NULL_PREVIEW = true;

type ValidateOptions = { allowPlayableDespiteNullPreview?: boolean };

export type ValidationResult = {
  ok: boolean;
  failures: ValidationFailure[];
  allowedExceptions: EligibilityException[];
  /** Positions Postgres offers although Firestore flags them nullPreview, when allowed. */
  playableDespiteNullPreview: EligibilityException[];
};

const TABLES = {
  users,
  sessions,
  tracks,
  playlists,
  playlistTracks,
  playlistResets,
  games,
  gamePlays,
} satisfies Record<TableName, PgTable>;

const playlistKey = sql<PlaylistKey>`coalesce(${playlists.spotifyPlaylistId}, ${MAIN_PLAYLIST_KEY})`;

/** Session IDs are bearer credentials, so reports name a session by a short hash instead. */
export function sessionRef(sessionId: string): string {
  return createHash("sha256").update(sessionId.toLowerCase()).digest("hex").slice(0, 8);
}

// Postgres prints inet in its own canonical form, so compare IPv6 addresses after the same
// normalization on both sides. URL rejects a zone ID, which Postgres never holds, so leave one as is.
export function normalizeIp(ip: string | null): string | null {
  if (ip === null || isIP(ip) !== 6 || ip.includes("%")) return ip;
  return new URL(`http://[${ip}]`).hostname;
}

const instant = (date: Date | null) => (date === null ? null : date.getTime());

type Keyed = { key: string; ref: IssueRef; values: Record<string, unknown> };

function keyed(ref: IssueRef, values: Record<string, unknown>, key = JSON.stringify(ref)): Keyed {
  return { key, ref, values };
}

function compareRows(
  check: CheckName,
  table: TableName,
  expected: Keyed[],
  actual: Keyed[],
): ValidationFailure[] {
  const failures: ValidationFailure[] = [];
  const actualByKey = new Map(actual.map((row) => [row.key, row]));
  const expectedKeys = new Set(expected.map((row) => row.key));
  for (const want of expected) {
    const got = actualByKey.get(want.key);
    if (!got) {
      failures.push({ check, table, ref: want.ref, problem: "missing" });
      continue;
    }
    const fields = [...new Set([...Object.keys(want.values), ...Object.keys(got.values)])].filter(
      (field) => !isDeepStrictEqual(want.values[field], got.values[field]),
    );
    if (fields.length > 0)
      failures.push({ check, table, ref: want.ref, problem: "differs", fields });
  }
  for (const got of actual) {
    if (!expectedKeys.has(got.key))
      failures.push({ check, table, ref: got.ref, problem: "unexpected" });
  }
  return failures;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

/**
 * Row counts derived from the source documents, not from the transform's rows, so a transform
 * that skips a document without recording the drop fails this check.
 */
function expectedCounts(source: FirestoreExport, dropped: DroppedRow[]): Record<TableName, number> {
  const custom = source.customPlaylists.map((doc) => doc.data);
  const games = [
    ...source.gameTracks.map((doc) => doc.data),
    ...custom.flatMap((p) => p.gameTracks ?? []),
  ];
  const trackIds = new Set<unknown>([
    ...[...source.allTracks.map((doc) => doc.data), ...custom].flatMap((list) =>
      (list.tracklist ?? []).map((t) => t.spotifyUri),
    ),
    ...games.map((g) => spotifyIdFromUrl(g.externalUrl)),
  ]);
  const results = source.users.flatMap(({ data }) =>
    [data.data?.main, ...Object.values(data.data?.custom ?? {})].map((r) => r?.length ?? 0),
  );

  const fromSource: Record<TableName, number> = {
    users: source.users.length,
    sessions: source.sessions.length,
    tracks: trackIds.size,
    playlists: 1 + custom.length,
    playlistTracks:
      latestMainTracklist(source).length + sum(custom.map((p) => p.tracklist?.length ?? 0)),
    playlistResets: source.allTracks.length + sum(custom.map((p) => p.resetHistory?.length ?? 0)),
    games: games.length,
    gamePlays: sum(results),
  };
  for (const d of dropped) fromSource[d.table] -= 1;
  return fromSource;
}

async function checkRowCounts(db: DbExecutor, source: FirestoreExport, result: TransformResult) {
  const failures: ValidationFailure[] = [];
  const counts = expectedCounts(source, result.report.dropped);
  for (const [table, pgTable] of Object.entries(TABLES) as [TableName, PgTable][]) {
    const [{ n }] = await db.select({ n: count() }).from(pgTable);
    const expected = counts[table];
    if (n !== expected) {
      failures.push({
        check: "rowCounts",
        table,
        ref: { table },
        problem: `expected ${expected}, found ${n}`,
      });
    }
  }
  return failures;
}

type Values<T extends keyof typeof TABLES> = Omit<
  (typeof TABLES)[T]["$inferSelect"],
  "id" | "playlistId" | "trackId" | "gameId"
>;

// Both sides go through the same mapping, so a field compared on one side is compared on both.
const contentKeys = {
  users: (u: Values<"users">) =>
    keyed({ googleSub: u.googleSub }, { email: u.email, lastLoginAt: instant(u.lastLoginAt) }),
  sessions: (s: Values<"sessions">) =>
    keyed(
      { session: sessionRef(s.sessionId) },
      {
        userSub: s.userSub,
        email: s.email,
        name: s.name,
        googleRefreshToken: s.googleRefreshToken,
        ipAddress: normalizeIp(s.ipAddress),
        createdAt: instant(s.createdAt),
        expiresAt: instant(s.expiresAt),
        lastAccessed: instant(s.lastAccessed),
      },
      s.sessionId.toLowerCase(),
    ),
  tracks: (t: Values<"tracks">) =>
    keyed(
      { spotifyId: t.spotifyId },
      {
        spotifyExternalUrl: t.spotifyExternalUrl,
        song: t.song,
        artists: t.artists,
        albumCover: t.albumCover,
        previewUrl: t.previewUrl,
        previewUnavailable: t.previewUnavailable,
      },
    ),
  playlists: (playlist: PlaylistKey, p: Values<"playlists">) =>
    keyed(
      { playlist },
      {
        source: p.source,
        spotifyPlaylistId: p.spotifyPlaylistId,
        spotifySnapshotId: p.spotifySnapshotId,
        createdAt: instant(p.createdAt),
      },
    ),
  playlistTracks: (playlist: PlaylistKey, position: number, spotifyId: string) =>
    keyed({ playlist, position }, { spotifyId }),
  playlistResets: (playlist: PlaylistKey, r: Values<"playlistResets">) =>
    keyed(
      { playlist, resetAt: r.resetAt.toISOString() },
      { spotifySnapshotId: r.spotifySnapshotId },
    ),
  games: (playlist: PlaylistKey, spotifyId: string, g: Values<"games">) =>
    keyed(
      { playlist, gameNumber: g.gameNumber },
      {
        gameDate: g.gameDate,
        spotifyId,
        previewUrl: g.previewUrl,
        stats: g.stats,
        createdAt: instant(g.createdAt),
      },
    ),
  gamePlays: (playlist: PlaylistKey, gameNumber: number, p: Values<"gamePlays">) =>
    keyed(
      { userSub: p.userSub, playlist, gameNumber },
      {
        score: p.score,
        hasStarted: p.hasStarted,
        hasFinished: p.hasFinished,
        guessList: p.guessList,
      },
    ),
};

function expectedContent({ rows }: TransformResult): Record<TableName, Keyed[]> {
  return {
    users: rows.users.map(contentKeys.users),
    sessions: rows.sessions.map(contentKeys.sessions),
    tracks: rows.tracks.map(contentKeys.tracks),
    playlists: rows.playlists.map((p) => contentKeys.playlists(p.key, p)),
    playlistTracks: rows.playlistTracks.map((pt) =>
      contentKeys.playlistTracks(pt.playlistKey, pt.position, pt.spotifyId),
    ),
    playlistResets: rows.playlistResets.map((r) => contentKeys.playlistResets(r.playlistKey, r)),
    games: rows.games.map((g) => contentKeys.games(g.playlistKey, g.spotifyId, g)),
    gamePlays: rows.gamePlays.map((p) => contentKeys.gamePlays(p.playlistKey, p.gameNumber, p)),
  };
}

// Sequential: a transaction is one connection, and pg deprecates overlapping queries on it.
async function actualContent(db: DbExecutor): Promise<Record<TableName, Keyed[]>> {
  const userRows = await db.select().from(users);
  const sessionRows = await db.select().from(sessions);
  const trackRows = await db.select().from(tracks);
  const playlistRows = await db.select({ key: playlistKey, row: playlists }).from(playlists);
  const playlistTrackRows = await db
    .select({ key: playlistKey, position: playlistTracks.position, spotifyId: tracks.spotifyId })
    .from(playlistTracks)
    .innerJoin(playlists, eq(playlists.id, playlistTracks.playlistId))
    .innerJoin(tracks, eq(tracks.id, playlistTracks.trackId));
  const resetRows = await db
    .select({ key: playlistKey, reset: playlistResets })
    .from(playlistResets)
    .innerJoin(playlists, eq(playlists.id, playlistResets.playlistId));
  const gameRows = await db
    .select({ key: playlistKey, game: games, spotifyId: tracks.spotifyId })
    .from(games)
    .innerJoin(playlists, eq(playlists.id, games.playlistId))
    .innerJoin(tracks, eq(tracks.id, games.trackId));
  const playRows = await db
    .select({ key: playlistKey, gameNumber: games.gameNumber, play: gamePlays })
    .from(gamePlays)
    .innerJoin(games, eq(games.id, gamePlays.gameId))
    .innerJoin(playlists, eq(playlists.id, games.playlistId));

  return {
    users: userRows.map(contentKeys.users),
    sessions: sessionRows.map(contentKeys.sessions),
    tracks: trackRows.map(contentKeys.tracks),
    playlists: playlistRows.map(({ key, row }) => contentKeys.playlists(key, row)),
    playlistTracks: playlistTrackRows.map((pt) =>
      contentKeys.playlistTracks(pt.key, pt.position, pt.spotifyId),
    ),
    playlistResets: resetRows.map(({ key, reset }) => contentKeys.playlistResets(key, reset)),
    games: gameRows.map(({ key, game, spotifyId }) => contentKeys.games(key, spotifyId, game)),
    gamePlays: playRows.map(({ key, gameNumber, play }) =>
      contentKeys.gamePlays(key, gameNumber, play),
    ),
  };
}

async function checkContent(db: DbExecutor, result: TransformResult) {
  const expected = expectedContent(result);
  const actual = await actualContent(db);
  return (Object.keys(TABLES) as TableName[]).flatMap((table) =>
    compareRows("content", table, expected[table], actual[table]),
  );
}

/**
 * The saved data Firestore served this user, minus the results the transform dropped, in the
 * order the API returns. Drops name a result by its index, so a kept duplicate is told apart.
 */
export function expectedSavedData(
  userSub: string,
  user: RawUser,
  dropped: DroppedRow[],
): SavedGameData {
  const at = (playlist: unknown, index: unknown) => JSON.stringify([playlist, index]);
  const drops = new Set(
    dropped
      .filter((d) => d.table === "gamePlays" && d.ref?.userSub === userSub)
      .map((d) => at(d.ref?.playlist, d.ref?.index)),
  );
  const kept = (playlist: PlaylistKey, results: GameResult[]) =>
    results.filter((_, index) => !drops.has(at(playlist, index))).sort((a, b) => a.id - b.id);

  const blob = user.data ?? { main: [], custom: {} };
  const data: SavedGameData = { main: kept(MAIN_PLAYLIST_KEY, blob.main ?? []), custom: {} };
  for (const [playlist, results] of Object.entries(blob.custom ?? {})) {
    const filtered = kept(playlist, results ?? []);
    if (filtered.length > 0) data.custom[playlist] = filtered;
  }
  return data;
}

function compareSavedData(userSub: string, expected: SavedGameData, actual: SavedGameData) {
  const flatten = (data: SavedGameData) =>
    [
      ...data.main.map((r) => [MAIN_PLAYLIST_KEY, r] as const),
      ...Object.entries(data.custom).flatMap(([p, rs]) => rs.map((r) => [p, r] as const)),
    ].map(([playlist, r]) =>
      keyed({ userSub, playlist, gameNumber: r.id }, r as unknown as Record<string, unknown>),
    );
  const failures = compareRows("userApi", "gamePlays", flatten(expected), flatten(actual));
  // Catches what a per-result comparison cannot, such as one result listed twice.
  if (failures.length === 0 && !isDeepStrictEqual(expected, actual)) {
    failures.push({ check: "userApi", ref: { userSub }, problem: "differs" });
  }
  return failures;
}

async function checkUserApi(db: DbExecutor, source: FirestoreExport, result: TransformResult) {
  const repos = buildRepos(db);
  const docs = new Map(source.users.map((doc) => [doc.id, doc.data]));
  const failures: ValidationFailure[] = [];
  for (const { googleSub } of result.rows.users) {
    const expected = expectedSavedData(googleSub, docs.get(googleSub) ?? {}, result.report.dropped);
    const actual = savedGameDataTransformer(await repos.gamePlays.listByUser(googleSub));
    failures.push(...compareSavedData(googleSub, expected, actual));
  }
  return failures;
}

function latestMainTracklist(source: FirestoreExport): RawTrack[] {
  let latest: { at: number; tracklist: RawTrack[] } | null = null;
  for (const doc of source.allTracks) {
    const at = parseEasternTimestamp(doc.data.createdAt ?? doc.id)?.getTime();
    if (at !== undefined && (latest === null || at > latest.at)) {
      latest = { at, tracklist: doc.data.tracklist ?? [] };
    }
  }
  return latest?.tracklist ?? [];
}

async function checkEligibility(
  db: DbExecutor,
  source: FirestoreExport,
  result: TransformResult,
  allowPlayableDespiteNullPreview: boolean,
) {
  const failures: ValidationFailure[] = [];
  const allowed: EligibilityException[] = [];
  const playableDespiteNullPreview: EligibilityException[] = [];
  const ids = new Map(
    (await db.select({ key: playlistKey, id: playlists.id }).from(playlists)).map((p) => [
      p.key,
      p.id,
    ]),
  );
  const customTracklists = new Map(
    source.customPlaylists.map((doc) => [doc.id, doc.data.tracklist ?? []]),
  );

  for (const { key } of result.rows.playlists) {
    const id = ids.get(key);
    if (id === undefined) {
      failures.push({ check: "eligibility", ref: { playlist: key }, problem: "playlist missing" });
      continue;
    }
    const tracklist =
      key === MAIN_PLAYLIST_KEY ? latestMainTracklist(source) : (customTracklists.get(key) ?? []);
    const inPostgres = new Set((await eligiblePositionsQuery(db, id)).map((p) => p.position));
    // Truthiness as in the game code, which treats a missing flag as unset.
    const inFirestore = new Set(
      tracklist.flatMap((t, position) => (!t.playedBefore && !t.nullPreview ? [position] : [])),
    );

    const positions = [...new Set([...inPostgres, ...inFirestore])].sort((a, b) => a - b);
    for (const position of positions) {
      if (inPostgres.has(position) === inFirestore.has(position)) continue;
      const entry = tracklist[position];
      const spotifyId = entry?.spotifyUri ?? "";
      const ref = { playlist: key, position, spotifyId };
      if (inPostgres.has(position)) {
        if (allowPlayableDespiteNullPreview && !entry?.playedBefore && entry?.nullPreview) {
          playableDespiteNullPreview.push(ref);
        } else {
          failures.push({ check: "eligibility", ref, problem: "eligible in Postgres only" });
        }
        continue;
      }
      const playedElsewhere = tracklist.some(
        (t, other) => other !== position && t.spotifyUri === spotifyId && !!t.playedBefore,
      );
      if (playedElsewhere) allowed.push(ref);
      else failures.push({ check: "eligibility", ref, problem: "eligible in Firestore only" });
    }
  }
  return { failures, allowed, playableDespiteNullPreview };
}

async function checkGames(db: DbExecutor, source: FirestoreExport) {
  const fromSource = (
    playlist: PlaylistKey,
    g: { id: number; date: string; trackPreview: string | null; externalUrl: string },
  ) =>
    keyed(
      { playlist, gameNumber: g.id },
      { gameDate: g.date, previewUrl: g.trackPreview, spotifyId: spotifyIdFromUrl(g.externalUrl) },
    );
  const expected = [
    ...source.gameTracks.map((doc) =>
      fromSource(MAIN_PLAYLIST_KEY, { ...doc.data, date: doc.data.date ?? doc.id }),
    ),
    ...source.customPlaylists.flatMap((doc) =>
      (doc.data.gameTracks ?? []).map((g) => fromSource(doc.id, g)),
    ),
  ];

  const rows = await db
    .select({
      key: playlistKey,
      gameNumber: games.gameNumber,
      gameDate: games.gameDate,
      previewUrl: games.previewUrl,
      spotifyId: tracks.spotifyId,
    })
    .from(games)
    .innerJoin(playlists, eq(playlists.id, games.playlistId))
    .innerJoin(tracks, eq(tracks.id, games.trackId));
  const actual = rows.map((g) =>
    keyed(
      { playlist: g.key, gameNumber: g.gameNumber },
      { gameDate: g.gameDate, previewUrl: g.previewUrl, spotifyId: g.spotifyId },
    ),
  );
  return compareRows("games", "games", expected, actual);
}

/**
 * Compares the loaded database with the source and its transform. Run it in the load's
 * transaction, so a failure can still roll the load back.
 */
export async function validate(
  db: DbExecutor,
  source: FirestoreExport,
  result: TransformResult,
  { allowPlayableDespiteNullPreview = ALLOW_PLAYABLE_DESPITE_NULL_PREVIEW }: ValidateOptions = {},
): Promise<ValidationResult> {
  const failures = [
    ...(await checkRowCounts(db, source, result)),
    ...(await checkContent(db, result)),
    ...(await checkUserApi(db, source, result)),
  ];
  const eligibility = await checkEligibility(db, source, result, allowPlayableDespiteNullPreview);
  failures.push(...eligibility.failures, ...(await checkGames(db, source)));
  return {
    ok: failures.length === 0,
    failures,
    allowedExceptions: eligibility.allowed,
    playableDespiteNullPreview: eligibility.playableDespiteNullPreview,
  };
}
