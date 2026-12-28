import { ErrorRequestHandler, Request, Response, NextFunction } from "express";
import { DrizzleQueryError } from "drizzle-orm";
import pg, { type DatabaseError } from "pg";
import Logger, { type LogMeta } from "@/lib/logger";
import { getRequestMetadata } from "@/utils/request.utils";

/**
 * Custom Error type that has a status code and a message.
 * Extends default Error class
 *
 * @property status status code of the error
 * @property message error message
 */
export class HttpException extends Error {
  public status: number;

  /**
   * Constructs an error with a status and message.
   * @param status the status code of the error
   * @param message the message to send with the error
   */
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export class InternalServerErrorException extends HttpException {
  constructor(message = "Internal server error") {
    super(500, message);
  }
}

export class RateLimitException extends HttpException {
  constructor() {
    super(429, "Too many requests, please try again later");
  }
}

export class EmptyPlaylistException extends HttpException {
  constructor() {
    super(400, "Failed to use playlist: Playlist is empty or has no usable songs");
  }
}

export class PlaylistNotFoundException extends HttpException {
  constructor() {
    super(
      404,
      "Failed to use playlist: Playlist not found or is private. Please check the playlist is public and not a Spotify created playlist and try again.",
    );
  }
}

/** Spotify served fewer of a playlist's items than its total. */
export class IncompletePlaylistException extends HttpException {
  constructor(received: number, total: number) {
    super(500, `Spotify returned only ${received} of ${total} playlist items, please try again`);
  }
}

/** One problem with a request. Names the field but never holds the submitted value. */
export type RequestIssue = {
  type: "field";
  msg: string;
  location: "params" | "query" | "body";
  path?: string;
};

export class ValidationException extends HttpException {
  constructor(public errors: RequestIssue[]) {
    super(400, "Invalid request");
  }
}

/**
 * Custom Error type that has a status code, message, and whether to retry request.
 * Extends HttpException
 *
 * @property status status code of the error
 * @property message error message
 * @property whether to retry the request
 */
export class AccessDeniedException extends HttpException {
  public retry: boolean;

  /**
   * Constructs an error with a status and message.
   * @param status the status code of the error
   * @param message the message to send with the error
   * @param retry whether to retry the request
   */
  constructor(status: number, message: string, retry = false) {
    super(status, message);
    this.retry = retry;
  }
}

/**
 * A loggable summary of any thrown value. Log this instead of the error itself: database errors
 * carry the SQL text and bound parameters (user data, session IDs) in their message and fields,
 * so only identifying fields are kept for them.
 */
export function describeError(error: unknown): LogMeta {
  if (!(error instanceof Error)) return { name: typeof error };
  // Neither DrizzleQueryError nor pg's DatabaseError sets a useful `name`.
  const name = error.constructor.name;
  const pgError = [error, error.cause].find(
    (e): e is DatabaseError => e instanceof pg.DatabaseError,
  );
  if (pgError) {
    const { code, constraint, table, column } = pgError;
    return { name, code, constraint, table, column };
  }
  if (error instanceof DrizzleQueryError) {
    const { cause } = error;
    return {
      name,
      cause: cause instanceof Error ? cause.constructor.name : typeof cause,
      code: (cause as NodeJS.ErrnoException | undefined)?.code,
    };
  }
  // HTTP clients such as the preview scraper report the response status here.
  const { statusCode } = error as { statusCode?: unknown };
  return typeof statusCode === "number"
    ? { name, message: error.message, statusCode }
    : { name, message: error.message };
}

/**
 * Error handling middleware. Takes the error and sends back the status of it and the message
 */
export const errorHandler: ErrorRequestHandler = (
  error,
  req: Request,
  res: Response,
  next: NextFunction,
) => {
  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof SyntaxError && "body" in error) {
    res.status(400).json({ message: "Invalid JSON in request body" });
    return;
  }

  if (error instanceof HttpException) {
    let additionalErrorInfo = {};
    if (error instanceof AccessDeniedException)
      additionalErrorInfo = { ...additionalErrorInfo, retry: error.retry };
    if (error instanceof ValidationException)
      additionalErrorInfo = { ...additionalErrorInfo, errors: error.errors };

    res.status(error.status).json({ ...additionalErrorInfo, message: error.message });
  } else {
    Logger.error("errorHandler encountered unexpected error", {
      error: describeError(error),
      method: req.method,
      path: req.path,
      requestMetadata: getRequestMetadata(req),
    });
    res.status(500).json({ message: "Internal server error" });
  }
};
