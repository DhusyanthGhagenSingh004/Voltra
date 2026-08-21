import dotenv from "dotenv";
import { defineConfig } from "prisma/config";

// Load .env.local (Next.js convention) instead of default .env
dotenv.config({ path: ".env.local" });

export default defineConfig({
  schema: "prisma/schema.prisma",
  datasource: {
    // Use DIRECT_URL for CLI operations (db push, migrate).
    // Falls back to DATABASE_URL if DIRECT_URL is not set.
    url: process.env.DIRECT_URL ?? process.env.DATABASE_URL!,
  },
});
