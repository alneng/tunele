let counter = 0;

/** A 22-character alphanumeric ID, the shape of Spotify track and playlist IDs, unique per file. */
export function spotifyLikeId(prefix: string) {
  counter += 1;
  return prefix + String(counter).padStart(22 - prefix.length, "0");
}

export function nextNumber() {
  counter += 1;
  return counter;
}
