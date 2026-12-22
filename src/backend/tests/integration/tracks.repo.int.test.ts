import { asc, count, eq } from "drizzle-orm";
import { ROWS_PER_STATEMENT } from "@/db/batch";
import type { DbExecutor } from "@/db/registry";
import { TracksRepo, type TrackInput } from "@/db/repos/tracks.repo";
import { tracks } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { spotifyLikeId } from "@test/factories/ids";
import { makeTrack } from "@test/factories/tracks";

const KNOWN_PREVIEW = "https://p.scdn.co/mp3-preview/known";
const INCOMING_PREVIEW = "https://p.scdn.co/mp3-preview/incoming";

function incoming(spotifyId: string, overrides: Partial<TrackInput> = {}): TrackInput {
  return {
    spotifyId,
    spotifyExternalUrl: `https://open.spotify.com/track/${spotifyId}`,
    song: "Incoming Song",
    artists: ["Incoming Artist"],
    albumCover: "https://i.scdn.co/image/incoming",
    previewUrl: null,
    ...overrides,
  };
}

async function storedTrack(spotifyId: string) {
  const [row] = await getTestDb().select().from(tracks).where(eq(tracks.spotifyId, spotifyId));
  return row;
}

async function storedRefs() {
  return getTestDb()
    .select({ id: tracks.id, spotifyId: tracks.spotifyId })
    .from(tracks)
    .orderBy(asc(tracks.id));
}

const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;

describe("TracksRepo", () => {
  let repo: TracksRepo;
  beforeEach(() => {
    repo = new TracksRepo(getTestDb());
  });

  describe("upsertMany", () => {
    it("replaces a stored track's metadata and keeps its id", async () => {
      const existing = await makeTrack();
      const update = incoming(existing.spotifyId, {
        spotifyExternalUrl: "https://open.spotify.com/episode/renamed",
        song: "Renamed",
        artists: ["New Artist", "Featured"],
        albumCover: "https://i.scdn.co/image/new",
      });

      const refs = await repo.upsertMany([update]);

      expect(refs).toEqual([{ id: existing.id, spotifyId: existing.spotifyId }]);
      expect(await storedTrack(existing.spotifyId)).toMatchObject({
        spotifyExternalUrl: update.spotifyExternalUrl,
        song: update.song,
        artists: update.artists,
        albumCover: update.albumCover,
      });
    });

    it.each([
      {
        case: "inserts a new track as available with its preview",
        existing: null,
        previewUrl: INCOMING_PREVIEW,
        expected: { previewUrl: INCOMING_PREVIEW, previewUnavailable: false },
      },
      {
        case: "keeps a known preview when the incoming one is null",
        existing: { previewUrl: KNOWN_PREVIEW },
        previewUrl: null,
        expected: { previewUrl: KNOWN_PREVIEW, previewUnavailable: false },
      },
      {
        case: "keeps a known preview over a different incoming one",
        existing: { previewUrl: KNOWN_PREVIEW },
        previewUrl: INCOMING_PREVIEW,
        expected: { previewUrl: KNOWN_PREVIEW, previewUnavailable: false },
      },
      {
        case: "fills a missing preview",
        existing: { previewUrl: null },
        previewUrl: INCOMING_PREVIEW,
        expected: { previewUrl: INCOMING_PREVIEW, previewUnavailable: false },
      },
      {
        case: "keeps an unavailable track unavailable when no preview comes in",
        existing: { previewUrl: null, previewUnavailable: true },
        previewUrl: null,
        expected: { previewUrl: null, previewUnavailable: true },
      },
      {
        case: "keeps an unavailable track unavailable and preview-less when a preview comes in",
        existing: { previewUrl: null, previewUnavailable: true },
        previewUrl: INCOMING_PREVIEW,
        expected: { previewUrl: null, previewUnavailable: true },
      },
    ])("$case", async ({ existing, previewUrl, expected }) => {
      const spotifyId = existing ? (await makeTrack(existing)).spotifyId : spotifyLikeId("trk");

      await repo.upsertMany([incoming(spotifyId, { previewUrl })]);

      expect(await storedTrack(spotifyId)).toMatchObject(expected);
    });

    it("writes a repeated Spotify ID once, keeping the first copy and any copy's preview", async () => {
      const repeated = spotifyLikeId("trk");
      const other = spotifyLikeId("trk");

      const refs = await repo.upsertMany([
        incoming(repeated, { song: "First copy", previewUrl: null }),
        incoming(other),
        incoming(repeated, { song: "Second copy", previewUrl: INCOMING_PREVIEW }),
      ]);

      expect(refs.sort(byId)).toEqual(await storedRefs());
      expect(refs).toHaveLength(2);
      expect(await storedTrack(repeated)).toMatchObject({
        song: "First copy",
        previewUrl: INCOMING_PREVIEW,
      });
    });

    it("returns [] for empty input without querying", async () => {
      // Any query against this executor throws.
      const offline = new TracksRepo({} as DbExecutor);

      await expect(offline.upsertMany([])).resolves.toEqual([]);
    });

    it("writes a batch that spans more than one statement", async () => {
      const distinct = Array.from({ length: ROWS_PER_STATEMENT + 1 }, () =>
        incoming(spotifyLikeId("bulk")),
      );
      const input = [...distinct, distinct[0]];

      const refs = await repo.upsertMany(input);

      expect(refs).toHaveLength(distinct.length);
      expect(refs.sort(byId)).toEqual(await storedRefs());
      const [{ n }] = await getTestDb().select({ n: count() }).from(tracks);
      expect(n).toBe(distinct.length);
    });

    it("ignores keys outside the track columns on an input object", async () => {
      const spotifyId = spotifyLikeId("trk");
      const hostile = { ...incoming(spotifyId), id: 999, previewUnavailable: true };

      const [ref] = await repo.upsertMany([hostile as TrackInput]);

      expect(ref.id).not.toBe(999);
      expect(await storedTrack(spotifyId)).toMatchObject({ previewUnavailable: false });
    });

    it("does not deadlock when overlapping batches arrive in opposite orders", async () => {
      const batch = Array.from({ length: 200 }, () => incoming(spotifyLikeId("shared")));
      await repo.upsertMany(batch);

      for (let round = 0; round < 3; round++) {
        await expect(
          Promise.all([repo.upsertMany(batch), repo.upsertMany([...batch].reverse())]),
        ).resolves.toHaveLength(2);
      }
    });
  });

  it.each([
    {
      method: "markPreviewUnavailable",
      start: { previewUrl: KNOWN_PREVIEW },
      act: (r: TracksRepo, id: number) => r.markPreviewUnavailable(id),
      expected: { previewUrl: null, previewUnavailable: true },
    },
    {
      method: "setPreviewUrl",
      start: { previewUrl: null },
      act: (r: TracksRepo, id: number) => r.setPreviewUrl(id, INCOMING_PREVIEW),
      expected: { previewUrl: INCOMING_PREVIEW, previewUnavailable: false },
    },
  ])("$method updates only the given track", async ({ start, act, expected }) => {
    const target = await makeTrack(start);
    const bystander = await makeTrack(start);

    await act(repo, target.id);

    expect(await storedTrack(target.spotifyId)).toMatchObject(expected);
    expect(await storedTrack(bystander.spotifyId)).toEqual(bystander);
  });

  it("setPreviewUrl leaves a track another request marked unavailable untouched", async () => {
    const track = await makeTrack({ previewUnavailable: true, previewUrl: null });

    await repo.setPreviewUrl(track.id, INCOMING_PREVIEW);

    expect(await storedTrack(track.spotifyId)).toMatchObject({
      previewUrl: null,
      previewUnavailable: true,
    });
  });
});
