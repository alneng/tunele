import axios, { AxiosResponse } from "axios";
import qs from "qs";
import { LoginTicket, OAuth2Client } from "google-auth-library";
import { describeError, HttpException } from "@/utils/errors.utils";
import config from "@/config";
import Logger from "@/lib/logger";
import { SessionService } from "@/lib/session.service";
import { storeOIDCState, consumeOIDCState, validateNonce } from "@/utils/oidc.utils";
import { UserIdentity, RequestMetadata } from "@/types/session.types";
import { repos } from "@/db";
import { googleTokenResponseSchema } from "@/schemas/google.schemas";

export default class AuthService {
  static get authClientCredentials() {
    return {
      client_id: config.googleOAuth.clientId,
      client_secret: config.googleOAuth.clientSecret,
    };
  }

  static get oauth2Client() {
    return new OAuth2Client(config.googleOAuth.clientId);
  }

  /**
   * Initiate OIDC flow by storing state and nonce in Redis
   * This enables server-side state validation during callback
   *
   * @param state CSRF protection token
   * @param nonce nonce for ID token validation
   * @param metadata request metadata
   */
  static async initiateOIDCFlow(
    state: string,
    nonce: string,
    metadata?: RequestMetadata,
  ): Promise<void> {
    await storeOIDCState(state, nonce, metadata);
    Logger.info("OIDC flow initiated", {
      state,
      requestMetadata: metadata,
    });
  }

  /**
   * OIDC authentication with code, state, nonce, and PKCE
   * Replaces the old OAuth 2.0 flow
   *
   * Security layers:
   * 1. State validation (server-side) - CSRF protection, one-time use
   * 2. PKCE validation (by Google) - prevents code interception
   * 3. Nonce validation (server-side) - prevents replay attacks
   *
   * @param code authorization code from Google
   * @param state CSRF protection token
   * @param nonce nonce for ID token validation
   * @param codeVerifier PKCE code verifier
   * @param metadata request metadata
   * @throws HttpException if validation fails
   * @returns session ID and expiration time
   */
  static async authenticateWithCode(
    code: string,
    state: string,
    nonce: string,
    codeVerifier: string,
    metadata?: RequestMetadata,
  ): Promise<{ sessionId: string; expiresIn: number }> {
    // Validate state and retrieve stored nonce (server-side CSRF protection)
    const stored = await consumeOIDCState(state, metadata);
    if (!stored) {
      throw new HttpException(401, "Invalid or expired state parameter");
    }

    // Verify nonce matches what we stored
    if (stored.nonce !== nonce) {
      Logger.error("Nonce mismatch - possible replay attack", {
        storedNonce: stored.nonce,
        providedNonce: nonce,
        requestMetadata: metadata,
      });
      throw new HttpException(401, "Nonce validation failed");
    }

    // Exchange authorization code for tokens with PKCE
    const tokenData = {
      ...this.authClientCredentials,
      grant_type: "authorization_code",
      code,
      code_verifier: codeVerifier,
      redirect_uri: config.googleOAuth.redirectUri,
    };

    let tokenResponse: AxiosResponse<unknown>;
    try {
      tokenResponse = await axios.post(
        "https://oauth2.googleapis.com/token",
        qs.stringify(tokenData),
        { headers: { "Content-Type": "application/x-www-form-urlencoded" } },
      );
    } catch (error) {
      Logger.error("Failed to exchange code for tokens", {
        error,
        method: AuthService.authenticateWithCode.name,
        requestMetadata: metadata,
      });
      throw new HttpException(401, "Failed to exchange authorization code");
    }

    const tokens = googleTokenResponseSchema.safeParse(tokenResponse.data);
    if (!tokens.success) {
      Logger.error("No usable ID token in response", {
        error: describeError(tokens.error),
        method: AuthService.authenticateWithCode.name,
        requestMetadata: metadata,
      });
      throw new HttpException(401, "No ID token received");
    }
    const { id_token, refresh_token } = tokens.data;

    // Verify ID token and extract claims
    let ticket: LoginTicket;
    try {
      ticket = await this.oauth2Client.verifyIdToken({
        idToken: id_token,
        audience: config.googleOAuth.clientId,
      });
    } catch (error) {
      Logger.error("Failed to verify ID token", {
        error,
        method: AuthService.authenticateWithCode.name,
        requestMetadata: metadata,
      });
      throw new HttpException(401, "Invalid ID token");
    }

    const payload = ticket.getPayload();
    if (!payload) {
      throw new HttpException(401, "Invalid ID token payload");
    }

    // Validate nonce in ID token (prevents replay attacks)
    validateNonce(payload.nonce, nonce);

    // Extract user identity from ID token
    const userIdentity: UserIdentity = {
      sub: payload.sub,
      email: payload.email || "",
      name: payload.name || "",
      email_verified: payload.email_verified,
    };

    Logger.info("User authenticated via OIDC", {
      userId: userIdentity.sub,
      requestMetadata: metadata,
    });

    await this.createOrUpdateUser(userIdentity);

    // Create session
    const session = await SessionService.createSession(userIdentity, refresh_token || "", metadata);

    return session;
  }

  /**
   * Record a login, creating the user on first sign-in
   *
   * @param userIdentity user identity from ID token
   */
  private static async createOrUpdateUser(userIdentity: UserIdentity): Promise<void> {
    const { sub, email } = userIdentity;
    await repos.users.upsert({ googleSub: sub, email });
    Logger.info("User login recorded", { userId: sub });
  }
}
