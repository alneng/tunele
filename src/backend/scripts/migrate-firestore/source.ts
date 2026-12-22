import admin from "firebase-admin";
import type {
  CollectionName,
  FirestoreExport,
  RawCustomPlaylist,
  RawDoc,
  RawGame,
  RawMainSnapshot,
  RawSession,
  RawUser,
} from "./types";

const APP_NAME = "migrate-firestore";

function credentialFromEnv(): admin.credential.Credential {
  const key = process.env.FIREBASE_SERVICE_ACCOUNT_KEY;
  if (!key) throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY is not set");
  try {
    return admin.credential.cert(JSON.parse(key));
  } catch {
    // JSON.parse and cert() errors quote their input, which here holds a private key.
    throw new Error("FIREBASE_SERVICE_ACCOUNT_KEY is not a valid service-account JSON");
  }
}

/** Reads every collection the migration needs. Uses `.get()` only and never writes. */
export async function readFirestore(): Promise<FirestoreExport> {
  const app = admin.initializeApp({ credential: credentialFromEnv() }, APP_NAME);
  try {
    const firestore = app.firestore();
    const read = async <T>(name: CollectionName): Promise<RawDoc<T>[]> => {
      const snapshot = await firestore.collection(name).get();
      return snapshot.docs.map((doc) => ({ id: doc.id, data: doc.data() as T }));
    };
    const [users, sessions, gameTracks, allTracks, customPlaylists] = await Promise.all([
      read<RawUser>("users"),
      read<RawSession>("sessions"),
      read<RawGame>("gameTracks"),
      read<RawMainSnapshot>("allTracks"),
      read<RawCustomPlaylist>("customPlaylists"),
    ]);
    return { users, sessions, gameTracks, allTracks, customPlaylists };
  } finally {
    await app.delete();
  }
}
