import { tracks } from "@/db/schema";
import { getTestDb } from "@test/helpers/pg";
import { spotifyLikeId } from "@test/factories/ids";

type NewTrack = typeof tracks.$inferInsert;

export async function makeTrack(overrides: Partial<NewTrack> = {}) {
  const spotifyId = overrides.spotifyId ?? spotifyLikeId("trk");
  const [row] = await getTestDb()
    .insert(tracks)
    .values({
      spotifyId,
      spotifyExternalUrl: `https://open.spotify.com/track/${spotifyId}`,
      song: `Song ${spotifyId}`,
      artists: ["Test Artist"],
      albumCover: "https://i.scdn.co/image/test",
      previewUrl: `https://p.scdn.co/mp3-preview/${spotifyId}`,
      ...overrides,
    })
    .returning();
  return row;
}
