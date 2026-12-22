import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const users = pgTable("users", {
  googleSub: text("google_sub").primaryKey(),
  email: text("email").notNull(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
});
