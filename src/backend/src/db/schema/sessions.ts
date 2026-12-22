import { index, inet, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./users";

export const sessions = pgTable(
  "sessions",
  {
    sessionId: uuid("session_id").primaryKey(),
    userSub: text("user_sub")
      .notNull()
      .references(() => users.googleSub, { onDelete: "cascade" }),
    email: text("email").notNull(),
    name: text("name").notNull(),
    googleRefreshToken: text("google_refresh_token").notNull(),
    ipAddress: inet("ip_address"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    lastAccessed: timestamp("last_accessed", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_expires_at_idx").on(t.expiresAt)],
);
