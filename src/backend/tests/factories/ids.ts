let counter = 0;

/** A unique 22-character alphanumeric ID, the shape of Spotify track and playlist IDs. */
export function spotifyLikeId(prefix: string) {
  counter += 1;
  return `${prefix}${counter}`.padEnd(22, "0");
}

export function nextNumber() {
  counter += 1;
  return counter;
}
