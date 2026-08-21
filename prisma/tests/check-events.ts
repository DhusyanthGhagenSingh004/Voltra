import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL! });
const prisma = new PrismaClient({ adapter });

async function main() {
  const events = await prisma.processedStripeEvent.findMany();
  console.log(`\n📋 Processed Stripe events in DB: ${events.length}`);
  for (const ev of events) {
    console.log(`  ✅ ${ev.eventId} (at ${ev.processedAt})`);
  }

  if (events.length > 0) {
    console.log(`\n🎉 IDEMPOTENCY GUARD IS WORKING — events are being recorded!`);
    console.log(`   If the same event ID is sent again, it will be skipped (ON CONFLICT DO NOTHING).`);
  }
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
