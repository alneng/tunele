import { isIP } from "node:net";
import { RedisService } from "@/lib/redis.service";
import { repos } from "@/db";
import type { Session } from "@/db/repos/sessions.repo";
import { SessionData, UserIdentity, RequestMetadata } from "@/types/session.types";
import { encrypt, decrypt, generateUUID } from "@/utils/crypto.utils";
import Logger from "@/lib/logger";
import { AccessDeniedException } from "@/utils/errors.utils";
import { CacheKeys } from "@/utils/redis.utils";
import config from "@/config";

// The column is inet, which rejects anything but a bare address (Node accepts IPv6 zone IDs; Postgres
// doesn't). req.ip comes from a forwarded header the client can set, so an unstorable value is
// dropped rather than failing the login.
function storableIp(ip: string | undefined): string | null {
  return ip && isIP(ip) && !ip.includes("%") ? ip : null;
}

/**
 * SessionService manages user sessions with two-tier storage:
 * - Redis for fast lookups (ephemeral, wiped on redeployment)
 * - Postgres as source of truth (persistent)
 */
export class SessionService {
  /**
   * Create a new session for a user
   *
   * @param userIdentity user identity from ID token
   * @param googleRefreshToken Google refresh token (will be encrypted)
   * @param metadata request metadata at session creation for audit trail
   * @returns session ID and expiration time
   */
  static async createSession(
    userIdentity: UserIdentity,
    googleRefreshToken: string,
    metadata?: RequestMetadata,
  ): Promise<{ sessionId: string; expiresIn: number }> {
    const sessionId = generateUUID();
    const ttlSeconds = config.session.ttlSeconds;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + ttlSeconds * 1000);

    // Encrypt the Google refresh token before storage
    const encryptedRefreshToken = encrypt(googleRefreshToken);

    const sessionData: SessionData = {
      sessionId,
      userId: userIdentity.sub,
      email: userIdentity.email,
      name: userIdentity.name,
      googleRefreshToken: encryptedRefreshToken,
      createdAt: now,
      expiresAt,
      lastAccessed: now,
      ...(metadata && { metadata }),
    };

    // Store in the database first (source of truth)
    await this.storeSessionInDb(sessionData);

    // Then cache in Redis for fast lookups
    await this.cacheSessionInRedis(sessionData);

    Logger.info("Session created", {
      sessionId,
      userId: userIdentity.sub,
      expiresAt: expiresAt.toISOString(),
      requestMetadata: metadata,
    });

    return {
      sessionId,
      expiresIn: ttlSeconds,
    };
  }

  /**
   * Get a session by ID
   * - Checks Redis first for fast lookup
   * - Falls back to the database if not in Redis
   * - Re-caches in Redis if found in the database
   *
   * @param sessionId the session ID
   * @returns session data or null if not found/expired
   */
  static async getSession(sessionId: string): Promise<SessionData | null> {
    // Try Redis first
    const cachedSession = await this.getSessionFromRedis(sessionId);
    if (cachedSession) {
      return cachedSession;
    }

    const dbSession = await this.getSessionFromDb(sessionId);

    if (dbSession) {
      // Expired rows linger until the next login sweeps them.
      if (dbSession.expiresAt < new Date()) {
        return null;
      }

      // Re-cache in Redis for future requests
      await this.cacheSessionInRedis(dbSession);

      Logger.info("Session recovered from database and cached in Redis", {
        sessionId,
      });

      return dbSession;
    }

    return null;
  }

  /**
   * Update session's last accessed time
   *
   * @param session the session data
   */
  static async updateLastAccessed(session: SessionData): Promise<void> {
    session.lastAccessed = new Date();

    await Promise.all([
      this.cacheSessionInRedis(session),
      repos.sessions.touch(session.sessionId, session.lastAccessed),
    ]);
  }

  /**
   * Delete a session (logout)
   *
   * @param sessionId the session ID
   */
  static async deleteSession(sessionId: string): Promise<void> {
    await Promise.all([this.deleteSessionFromRedis(sessionId), repos.sessions.delete(sessionId)]);

    Logger.info("Session deleted", { sessionId });
  }

  /**
   * Get decrypted Google refresh token from session
   *
   * @param sessionId the session ID
   * @returns decrypted refresh token or null if session not found
   */
  static async getGoogleRefreshToken(sessionId: string): Promise<string | null> {
    const session = await this.getSession(sessionId);
    if (!session) {
      return null;
    }

    try {
      return decrypt(session.googleRefreshToken);
    } catch (error) {
      Logger.error("Failed to decrypt Google refresh token", {
        error,
        sessionId,
      });
      throw new AccessDeniedException(500, "Failed to decrypt refresh token", false);
    }
  }

  /**
   * Store session in Redis with TTL
   */
  private static async cacheSessionInRedis(session: SessionData): Promise<void> {
    const key = CacheKeys.SESSION(session.sessionId);
    const ttlSeconds = Math.floor((session.expiresAt.getTime() - Date.now()) / 1000);

    if (ttlSeconds > 0) {
      await RedisService.setJSON(key, session, ttlSeconds);
    }
  }

  /**
   * Get session from Redis
   */
  private static async getSessionFromRedis(sessionId: string): Promise<SessionData | null> {
    const key = CacheKeys.SESSION(sessionId);
    const data = await RedisService.getJSON<SessionData>(key);

    if (!data) {
      return null;
    }

    // Convert date strings back to Date objects if needed
    return {
      ...data,
      createdAt: new Date(data.createdAt),
      expiresAt: new Date(data.expiresAt),
      lastAccessed: new Date(data.lastAccessed),
    };
  }

  /**
   * Delete session from Redis
   */
  private static async deleteSessionFromRedis(sessionId: string): Promise<void> {
    const key = CacheKeys.SESSION(sessionId);
    await RedisService.delete(key);
  }

  private static async storeSessionInDb(session: SessionData): Promise<void> {
    await repos.sessions.create({
      sessionId: session.sessionId,
      userSub: session.userId,
      email: session.email,
      name: session.name,
      googleRefreshToken: session.googleRefreshToken,
      ipAddress: storableIp(session.metadata?.ipAddress),
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      lastAccessed: session.lastAccessed,
    });
  }

  private static async getSessionFromDb(sessionId: string): Promise<SessionData | null> {
    const row = await repos.sessions.getById(sessionId);
    return row ? this.toSessionData(row) : null;
  }

  private static toSessionData(row: Session): SessionData {
    return {
      sessionId: row.sessionId,
      userId: row.userSub,
      email: row.email,
      name: row.name,
      googleRefreshToken: row.googleRefreshToken,
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      lastAccessed: row.lastAccessed,
      ...(row.ipAddress !== null && { metadata: { ipAddress: row.ipAddress } }),
    };
  }
}
