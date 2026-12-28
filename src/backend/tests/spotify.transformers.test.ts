import { spotifyTrackInputs } from "@/transformers/spotify.transformers";
import { missingTrackItem, spotifyItem } from "@test/fixtures/spotify.fixtures";

describe("spotifyTrackInputs", () => {
  it("keeps playable items in order with duplicates, and cleans every Spotify string", () => {
    const inputs = spotifyTrackInputs([
      spotifyItem("trackA"),
      spotifyItem("local", { isLocal: true }),
      missingTrackItem(),
      spotifyItem("episode", { type: "episode", previewUrl: null }),
      spotifyItem("nul\u0000Id", {
        song: "So\u0000ng",
        artists: ["Art\u0000ist", "Other"],
        albumCover: "https://i.scdn.co/image/c\u0000over",
      }),
      spotifyItem("noCover", { albumCover: null }),
      spotifyItem("trackA"),
    ]);

    expect(inputs).toStrictEqual([
      {
        spotifyId: "trackA",
        spotifyExternalUrl: "https://open.spotify.com/track/trackA",
        song: "Song trackA",
        artists: ["Artist"],
        albumCover: "https://i.scdn.co/image/trackA",
        previewUrl: "https://p.scdn.co/mp3-preview/trackA",
      },
      {
        spotifyId: "episode",
        spotifyExternalUrl: "https://open.spotify.com/episode/episode",
        song: "Song episode",
        artists: ["Artist"],
        albumCover: "https://i.scdn.co/image/episode",
        previewUrl: null,
      },
      {
        spotifyId: "nulId",
        spotifyExternalUrl: "https://open.spotify.com/track/nulId",
        song: "Song",
        artists: ["Artist", "Other"],
        albumCover: "https://i.scdn.co/image/cover",
        previewUrl: "https://p.scdn.co/mp3-preview/nulId",
      },
      {
        spotifyId: "noCover",
        spotifyExternalUrl: "https://open.spotify.com/track/noCover",
        song: "Song noCover",
        artists: ["Artist"],
        albumCover: "/album-placeholder.svg",
        previewUrl: "https://p.scdn.co/mp3-preview/noCover",
      },
      {
        spotifyId: "trackA",
        spotifyExternalUrl: "https://open.spotify.com/track/trackA",
        song: "Song trackA",
        artists: ["Artist"],
        albumCover: "https://i.scdn.co/image/trackA",
        previewUrl: "https://p.scdn.co/mp3-preview/trackA",
      },
    ]);
  });

  it("accepts the items Spotify sends without the usual track fields", () => {
    const localFile = { is_local: true, id: null, name: "Demo", external_urls: {}, uri: "x" };
    const { is_local: _, ...episode } = spotifyItem("episode").track as { is_local?: boolean };

    const inputs = spotifyTrackInputs([
      { is_local: true, track: localFile },
      { is_local: false, track: episode },
    ]);

    expect(inputs.map(({ spotifyId }) => spotifyId)).toEqual(["episode"]);
  });

  it("names a malformed item without repeating its content", () => {
    const malformed = { track: { ...spotifyItem("trackA").track, id: 5, name: "secret" } };

    const parse = () => spotifyTrackInputs([spotifyItem("trackB"), malformed]);

    expect(parse).toThrow(/"id"/);
    expect(parse).not.toThrow(/secret/);
  });
});
