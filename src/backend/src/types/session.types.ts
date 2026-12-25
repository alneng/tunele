/**
 * Request metadata for audit trail.
 * Extensible for future fields (userAgent, etc.).
 */
export interface RequestMetadata {
  ipAddress?: string;
}

/**
 * Session data stored in both Redis and Postgres
 */
export interface SessionData {
  sessionId: string;
  userId: string; // Google sub claim
  email: string;
  name: string;
  googleRefreshToken: string; // Encrypted
  createdAt: Date;
  expiresAt: Date;
  lastAccessed: Date;
  metadata?: RequestMetadata;
}

/**
 * User identity extracted from ID token
 */
export interface UserIdentity {
  sub: string; // Google user ID
  email: string;
  name: string;
  email_verified?: boolean;
}

/**
 * OIDC flow state stored temporarily in Redis
 */
export interface OIDCFlowState {
  state: string;
  nonce: string;
  createdAt: string;
  metadata?: RequestMetadata;
}
