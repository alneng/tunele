import type { TrackGuess } from "@/types/game.types";

export const sampleGuess: TrackGuess = {
  answer: { song: "Song", artists: ["Artist"], formattedString: "Song - Artist" },
  isCorrect: false,
  isSkipped: true,
  isArtist: false,
};
