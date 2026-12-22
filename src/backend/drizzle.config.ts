import "dotenv/config";
import { defineConfig } from "drizzle-kit";

// Migrations use the direct (non-pooled) URL: schema changes should not go through PgBouncer.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema",
  out: "./src/db/migrations",
  dbCredentials: {
    url: process.env.DATABASE_DIRECT_URL ?? "",
  },
});
