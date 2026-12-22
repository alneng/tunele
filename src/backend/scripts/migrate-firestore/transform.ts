import { isIP } from "node:net";
import { DateTime } from "luxon";
import {
  COLLECTIONS,
  MAIN_PLAYLIST_KEY,
  gameKey,
  type DriftCase,
  type FatalIssue,
  type FirestoreExport,
  type GamePlayRow,
  type GameRow,
  type IssueRef,
  type PlaylistKey,
  type PlaylistResetRow,
  type PlaylistTrackRow,
  type RawCustomPlaylist,
  type RawGame,
  type RawTrack,
  type RowSets,
  type SessionRow,
  type TableName,
  type TrackRow,
  type TransformReport,
  type TransformResult,
  type UserRow,
} from "./types";

const EASTERN = "America/New_York";
const SPOTIFY_ID = /^[A-Za-z0-9]{22}$/;
const SPOTIFY_URL_ID = /\/(?:track|episode)\/([A-Za-z0-9]{22})(?:[/?#]|$)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATS_LENGTH = 7;

export function spotifyIdFromUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  return SPOTIFY_URL_ID.exec(url)?.[1] ?? null;
}

/**
 * Parses the `yyyy-MM-dd HH:mm:ss` strings the server writes in Eastern time. The repeated hour
 * on a fall-back day is ambiguous in that format; luxon resolves it to standard time.
 */
export function parseEasternTimestamp(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = DateTime.fromFormat(value, "yyyy-MM-dd HH:mm:ss", { zone: EASTERN });
  return parsed.isValid ? parsed.toJSDate() : null;
}

/**
 * Custom game dates and reset labels both become 00:00 UTC, so a game on its reset day lands
 * exactly on the reset instant and the eligibility query's `>=` still counts it as played.
 */
function parseUtcDateLabel(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = DateTime.fromFormat(value, "yyyy-MM-dd", { zone: "utc" });
  return parsed.isValid ? parsed.toJSDate() : null;
}

function parseIsoTimestamp(value: unknown): Date | null {
  if (typeof value !== "string") return null;
  const parsed = DateTime.fromISO(value);
  return parsed.isValid ? parsed.toJSDate() : null;
}

type TrackSource = {
  label: string;
  // Lists outrank games; within a tier the most recently updated source wins.
  tier: number;
  recency: number;
  song: string;
  artists: string[];
  albumCover: string;
  externalUrl: string;
  preview: string | null;
  nullPreview: boolean;
  inList: boolean;
};

function compareSources(a: TrackSource, b: TrackSource): number {
  return b.tier - a.tier || b.recency - a.recency;
}

class Transformer {
  readonly rows: RowSets = {
    users: [],
    sessions: [],
    tracks: [],
    playlists: [],
    playlistTracks: [],
    playlistResets: [],
    games: [],
    gamePlays: [],
  };
  readonly report: Omit<TransformReport, "counts" | "sourceCounts"> = {
    dropped: [],
    fallbacks: [],
    drift: [],
    fatal: [],
  };
  private readonly trackSources = new Map<string, TrackSource[]>();
  private readonly gamesByKey = new Map<string, GameRow>();
  private readonly gameDates = new Set<string>();
  private readonly resetKeys = new Set<string>();
  private readonly nullPreviewPositions: PlaylistTrackRow[] = [];

  constructor(
    private readonly source: FirestoreExport,
    private readonly now: Date,
  ) {}

  run(): TransformResult {
    this.mainPlaylist();
    for (const doc of this.source.customPlaylists) this.customPlaylist(doc.id, doc.data);
    this.reconcileTracks();
    this.users();
    this.sessions();
    this.gamePlays();

    const counts = Object.fromEntries(
      Object.entries(this.rows).map(([table, rows]) => [table, rows.length]),
    ) as TransformReport["counts"];
    const sourceCounts = Object.fromEntries(
      COLLECTIONS.map((name) => [name, this.source[name].length]),
    ) as TransformReport["sourceCounts"];
    return { rows: this.rows, report: { sourceCounts, counts, ...this.report } };
  }

  private fatal(kind: FatalIssue["kind"], ref: IssueRef) {
    this.report.fatal.push({ kind, ref });
  }

  private drop(table: TableName, reason: string, ref?: IssueRef) {
    this.report.dropped.push(ref ? { table, reason, ref } : { table, reason });
  }

  private timestamp(
    parse: (value: unknown) => Date | null,
    value: unknown,
    ref: IssueRef,
  ): Date | null {
    const parsed = parse(value);
    if (!parsed) this.fatal("invalid_timestamp", { ...ref, value: String(value) });
    return parsed;
  }

  private mainPlaylist() {
    const snapshots = this.source.allTracks
      .map((doc) => {
        // The document ID holds the same Eastern timestamp as the field.
        const raw = doc.data.createdAt ?? doc.id;
        const createdAt = this.timestamp(parseEasternTimestamp, raw, {
          collection: "allTracks",
          doc: doc.id,
          field: "createdAt",
        });
        return { doc, createdAt };
      })
      .filter((s): s is { doc: (typeof s)["doc"]; createdAt: Date } => s.createdAt !== null)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

    // Without a tracklist the main games are still checked, so one run reports every fatal issue.
    if (snapshots.length === 0) {
      this.fatal("no_main_tracklist", { collection: "allTracks" });
    } else {
      this.rows.playlists.push({
        key: MAIN_PLAYLIST_KEY,
        source: "main",
        spotifyPlaylistId: null,
        spotifySnapshotId: null,
        createdAt: snapshots[0].createdAt,
      });

      for (const { doc, createdAt } of snapshots) {
        this.addListTracks(doc.data.tracklist ?? [], `main:${doc.id}`, createdAt.getTime());
        this.addReset(MAIN_PLAYLIST_KEY, createdAt, null);
      }

      const latest = snapshots[snapshots.length - 1].doc.data.tracklist ?? [];
      this.addPlaylistTracks(MAIN_PLAYLIST_KEY, latest);
    }

    // Snapshots are sorted, so each date keeps its latest reset.
    const latestResetOn = new Map(
      snapshots.map(({ createdAt }) => [
        DateTime.fromJSDate(createdAt, { zone: EASTERN }).toISODate(),
        createdAt,
      ]),
    );

    for (const doc of this.source.gameTracks) {
      // The server looks main games up by document ID, so a differing `date` field would serve a
      // different puzzle than the one migrated.
      if (doc.data.date !== undefined && doc.data.date !== doc.id) {
        this.fatal("game_date_mismatch", { playlist: MAIN_PLAYLIST_KEY, gameNumber: doc.data.id });
      }
      const game = { ...doc.data, date: doc.data.date ?? doc.id };
      const ref = { collection: "gameTracks", doc: doc.id, field: "createdAt" };
      let createdAt: Date | null;
      if (game.createdAt === undefined) {
        // A day's reset and its game were created in one request, so a game must not sort
        // before its date's reset, or eligibility would treat its track as unplayed.
        createdAt =
          latestResetOn.get(game.date) ??
          this.timestamp(parseEasternTimestamp, `${game.date} 00:00:00`, ref);
        this.report.fallbacks.push({
          table: "games",
          reason:
            "createdAt missing; used the latest main reset on game_date, else game_date at 00:00 America/New_York",
          ref: { playlist: MAIN_PLAYLIST_KEY, gameNumber: game.id },
        });
      } else {
        createdAt = this.timestamp(parseEasternTimestamp, game.createdAt, ref);
      }
      this.addGame(MAIN_PLAYLIST_KEY, game, createdAt);
    }
  }

  private customPlaylist(playlistId: string, playlist: RawCustomPlaylist) {
    const ref = { collection: "customPlaylists", doc: playlistId };
    const createdAt = this.timestamp(parseEasternTimestamp, playlist.createdAt, {
      ...ref,
      field: "createdAt",
    });
    if (!createdAt) return;

    this.rows.playlists.push({
      key: playlistId,
      source: "spotify",
      spotifyPlaylistId: playlistId,
      spotifySnapshotId: playlist.spotifySnapshotId ?? null,
      createdAt,
    });

    let updatedAt: Date | null = createdAt;
    // Some documents hold an empty string; it only ranks the playlist's track metadata, so an absent
    // value falls back to createdAt rather than stopping the run.
    if (playlist.updatedAt === undefined || playlist.updatedAt === "") {
      this.report.fallbacks.push({
        table: "tracks",
        reason: "updatedAt missing; ranked the playlist by createdAt",
        ref: { playlist: playlistId },
      });
    } else {
      updatedAt = this.timestamp(parseEasternTimestamp, playlist.updatedAt, {
        ...ref,
        field: "updatedAt",
      });
      if (!updatedAt) return;
    }

    const tracklist = playlist.tracklist ?? [];
    this.addListTracks(tracklist, `custom:${playlistId}`, updatedAt.getTime());
    this.addPlaylistTracks(playlistId, tracklist);

    for (const entry of playlist.resetHistory ?? []) {
      const resetAt = this.timestamp(parseUtcDateLabel, entry.resetAt, {
        ...ref,
        field: "resetHistory.resetAt",
      });
      if (resetAt) this.addReset(playlistId, resetAt, entry.spotifySnapshotId ?? null);
    }

    for (const game of playlist.gameTracks ?? []) {
      const createdAt = this.timestamp(parseUtcDateLabel, game.date, {
        ...ref,
        field: `gameTracks[id=${game.id}].date`,
      });
      this.addGame(playlistId, game, createdAt);
    }
  }

  private addListTracks(tracklist: RawTrack[], label: string, recency: number) {
    tracklist.forEach((entry, position) => {
      const spotifyId = entry.spotifyUri;
      if (typeof spotifyId !== "string" || !SPOTIFY_ID.test(spotifyId)) {
        this.fatal("invalid_spotify_id", { source: label, position, value: String(spotifyId) });
        return;
      }
      if (spotifyIdFromUrl(entry.externalUrl) !== spotifyId) {
        this.fatal("url_id_mismatch", { source: label, position, spotifyId });
      }
      this.addTrackSource(spotifyId, {
        label,
        tier: 1,
        recency,
        song: entry.song,
        artists: entry.artists,
        albumCover: entry.albumCover,
        externalUrl: entry.externalUrl,
        preview: entry.trackPreview || null,
        nullPreview: entry.nullPreview === true,
        inList: true,
      });
    });
  }

  private addPlaylistTracks(playlistKey: PlaylistKey, tracklist: RawTrack[]) {
    tracklist.forEach((entry, position) => {
      if (typeof entry.spotifyUri !== "string" || !SPOTIFY_ID.test(entry.spotifyUri)) return;
      const row: PlaylistTrackRow = { playlistKey, position, spotifyId: entry.spotifyUri };
      this.rows.playlistTracks.push(row);
      if (entry.nullPreview === true) this.nullPreviewPositions.push(row);
    });
  }

  private addReset(playlistKey: PlaylistKey, resetAt: Date, spotifySnapshotId: string | null) {
    const key = `${playlistKey}@${resetAt.getTime()}`;
    if (this.resetKeys.has(key)) {
      // Reset history is newest first, so the entry already kept is the latest one.
      this.drop("playlistResets", "duplicate reset_at", {
        playlist: playlistKey,
        resetAt: resetAt.toISOString(),
      });
      return;
    }
    this.resetKeys.add(key);
    const row: PlaylistResetRow = { playlistKey, resetAt, spotifySnapshotId };
    this.rows.playlistResets.push(row);
  }

  private addGame(playlistKey: PlaylistKey, game: RawGame, createdAt: Date | null) {
    const ref = { playlist: playlistKey, gameNumber: game.id };
    const spotifyId = spotifyIdFromUrl(game.externalUrl);
    if (!spotifyId) {
      this.fatal("unparseable_url", { ...ref, url: String(game.externalUrl) });
      return;
    }
    if (!game.trackPreview) {
      this.fatal("missing_game_preview", ref);
      return;
    }
    if (!createdAt) return;

    const numberKey = gameKey(playlistKey, game.id);
    const dateKey = `${playlistKey}@${game.date}`;
    if (this.gamesByKey.has(numberKey)) {
      this.fatal("duplicate_game_number", ref);
      return;
    }
    if (this.gameDates.has(dateKey)) {
      this.fatal("duplicate_game_date", { ...ref, gameDate: game.date });
      return;
    }

    const stats = Array.from({ length: STATS_LENGTH }, (_, i) => game.stats?.[String(i)] ?? 0);
    const row: GameRow = {
      playlistKey,
      gameNumber: game.id,
      gameDate: game.date,
      spotifyId,
      previewUrl: game.trackPreview,
      stats,
      createdAt,
    };
    this.rows.games.push(row);
    this.gamesByKey.set(numberKey, row);
    this.gameDates.add(dateKey);

    this.addTrackSource(spotifyId, {
      label: `game:${playlistKey}#${game.id}`,
      tier: 0,
      recency: createdAt.getTime(),
      song: game.song,
      artists: game.artists,
      albumCover: game.albumCover,
      externalUrl: game.externalUrl,
      preview: game.trackPreview || null,
      nullPreview: false,
      inList: false,
    });
  }

  private addTrackSource(spotifyId: string, source: TrackSource) {
    const list = this.trackSources.get(spotifyId);
    if (list) list.push(source);
    else this.trackSources.set(spotifyId, [source]);
  }

  private reconcileTracks() {
    for (const [spotifyId, sources] of this.trackSources) {
      const ranked = [...sources].sort(compareSources);
      const best = ranked[0];

      const urls = unique(sources.map((s) => s.externalUrl));
      if (urls.length > 1) {
        this.fatal("spotify_id_url_conflict", { spotifyId, urls: urls.join(" ") });
      }

      const previewUrl = ranked.find((s) => s.preview)?.preview ?? null;
      const listEntries = sources.filter((s) => s.inList);
      const previewUnavailable =
        previewUrl === null && listEntries.length > 0 && listEntries.every((s) => s.nullPreview);

      const row: TrackRow = {
        spotifyId,
        spotifyExternalUrl: best.externalUrl,
        song: best.song,
        artists: best.artists,
        albumCover: best.albumCover,
        previewUrl,
        previewUnavailable,
      };
      this.rows.tracks.push(row);

      const drift = (kind: DriftCase["kind"], involved: TrackSource[]) =>
        this.report.drift.push({ kind, spotifyId, sources: unique(involved.map((s) => s.label)) });

      const metadata = (s: TrackSource) => JSON.stringify([s.song, s.artists, s.albumCover]);
      if (unique(sources.map(metadata)).length > 1) drift("metadata", sources);

      const withPreview = sources.filter((s) => s.preview);
      if (withPreview.length > 0 && withPreview.length < sources.length) {
        drift("preview_missing", sources);
      }
      if (unique(withPreview.map((s) => s.preview as string)).length > 1) {
        drift("preview_conflict", withPreview);
      }
      if (
        previewUrl === null &&
        listEntries.some((s) => s.nullPreview) &&
        !listEntries.every((s) => s.nullPreview)
      ) {
        drift("null_preview_partial", listEntries);
      }
    }

    // Firestore flags nullPreview per entry, but preview_unavailable is per track, so a flagged
    // position whose track is playable elsewhere becomes pickable in Postgres.
    const unavailable = new Set(
      this.rows.tracks.filter((t) => t.previewUnavailable).map((t) => t.spotifyId),
    );
    for (const { playlistKey, position, spotifyId } of this.nullPreviewPositions) {
      if (unavailable.has(spotifyId)) continue;
      this.report.drift.push({
        kind: "null_preview_position_playable",
        spotifyId,
        sources: [`${playlistKey} position ${position}`],
      });
    }
  }

  private users() {
    for (const doc of this.source.users) {
      const user = doc.data;
      if (typeof user.email !== "string") {
        this.drop("users", "missing email", { googleSub: doc.id });
        continue;
      }
      let lastLoginAt: Date | null = null;
      if (user.lastLoginAt !== undefined) {
        lastLoginAt = this.timestamp(parseIsoTimestamp, user.lastLoginAt, {
          collection: "users",
          field: "lastLoginAt",
        });
        if (!lastLoginAt) continue;
      }
      const row: UserRow = { googleSub: doc.id, email: user.email, lastLoginAt };
      this.rows.users.push(row);
    }
  }

  private sessions() {
    const userSubs = new Set(this.rows.users.map((u) => u.googleSub));
    for (const doc of this.source.sessions) {
      const session = doc.data;
      // Session IDs are bearer credentials, so issues reference the timestamp field only.
      const ref = { collection: "sessions" };
      const createdAt = this.timestamp(parseIsoTimestamp, session.createdAt, {
        ...ref,
        field: "createdAt",
      });
      const expiresAt = this.timestamp(parseIsoTimestamp, session.expiresAt, {
        ...ref,
        field: "expiresAt",
      });
      const lastAccessed = this.timestamp(parseIsoTimestamp, session.lastAccessed, {
        ...ref,
        field: "lastAccessed",
      });
      if (!createdAt || !expiresAt || !lastAccessed) continue;

      if (expiresAt.getTime() <= this.now.getTime()) {
        this.drop("sessions", "expired");
        continue;
      }
      if (!userSubs.has(session.userId)) {
        this.drop("sessions", "unknown user", { userSub: String(session.userId) });
        continue;
      }
      if (!UUID.test(doc.id)) {
        this.drop("sessions", "session id is not a UUID", { userSub: session.userId });
        continue;
      }

      let ipAddress = session.metadata?.ipAddress ?? null;
      if (ipAddress !== null && !isInetAddress(ipAddress)) {
        ipAddress = null;
        this.report.fallbacks.push({
          table: "sessions",
          reason: "ip_address is not a valid IP; stored as NULL",
        });
      }

      const row: SessionRow = {
        sessionId: doc.id,
        userSub: session.userId,
        email: session.email,
        name: session.name,
        googleRefreshToken: session.googleRefreshToken,
        ipAddress,
        createdAt,
        expiresAt,
        lastAccessed,
      };
      this.rows.sessions.push(row);
    }
  }

  private gamePlays() {
    const userSubs = new Set(this.rows.users.map((u) => u.googleSub));
    const playlistKeys = new Set(this.rows.playlists.map((p) => p.key));

    for (const doc of this.source.users) {
      if (!doc.data.data) continue;
      const userSub = doc.id;
      const userKept = userSubs.has(userSub);
      const { main = [], custom = {} } = doc.data.data;
      const groups: [PlaylistKey, typeof main][] = [
        [MAIN_PLAYLIST_KEY, main],
        ...Object.entries(custom),
      ];
      const kept = new Map<string, { row: GamePlayRow; ref: IssueRef }>();

      for (const [playlistKey, results] of groups) {
        for (const [index, result] of (results ?? []).entries()) {
          const key = gameKey(playlistKey, result.id);
          // The index tells validation which of several results for one game was dropped.
          const ref = { userSub, playlist: playlistKey, gameNumber: result.id, index };
          if (!userKept) {
            this.drop("gamePlays", "user dropped", ref);
            continue;
          }
          if (!playlistKeys.has(playlistKey)) {
            this.drop("gamePlays", "unknown playlist", ref);
            continue;
          }
          if (!this.gamesByKey.has(key)) {
            this.drop("gamePlays", "unknown game number", ref);
            continue;
          }
          const row: GamePlayRow = {
            userSub,
            playlistKey,
            gameNumber: result.id,
            score: result.score,
            hasStarted: result.hasStarted,
            hasFinished: result.hasFinished,
            guessList: result.guessList,
          };
          const previous = kept.get(key);
          if (!previous) {
            kept.set(key, { row, ref });
          } else if (!previous.row.hasFinished && row.hasFinished) {
            // The same rule as the live merge: finished beats unfinished, otherwise the first wins.
            this.drop("gamePlays", "duplicate result", previous.ref);
            kept.set(key, { row, ref });
          } else {
            this.drop("gamePlays", "duplicate result", ref);
          }
        }
      }
      this.rows.gamePlays.push(...[...kept.values()].map(({ row }) => row));
    }
  }
}

// Node accepts an IPv6 zone ID such as fe80::1%eth0, but Postgres inet rejects any.
function isInetAddress(ip: string): boolean {
  return isIP(ip) !== 0 && !ip.includes("%");
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

/**
 * Maps a raw Firestore export to row sets keyed by natural keys, plus a report of drops, drift
 * and integrity failures. `now` decides which sessions have expired.
 */
export function transform(source: FirestoreExport, now: Date): TransformResult {
  return new Transformer(source, now).run();
}
