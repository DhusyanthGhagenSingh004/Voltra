/**
 * Race Condition Test
 *
 * Proves that the atomic stock reservation is safe under concurrency.
 *
 * Usage:
 *   npx tsx prisma/tests/race-condition.ts <sanity_id>
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
});
const prisma = new PrismaClient({ adapter });

const CONCURRENT_BUYERS = 10;

async function reserveStockDirect(
  sanityId: string,
  qty: number
): Promise<{ success: boolean; error?: string }> {
  try {
    const result = await prisma.$executeRaw`
      UPDATE product_stock
      SET stock = stock - ${qty}, updated_at = NOW()
      WHERE sanity_id = ${sanityId} AND stock >= ${qty}
    `;

    if (result === 0) {
      return { success: false, error: "OutOfStockError" };
    }
    return { success: true };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

async function main() {
  const sanityId = process.argv[2];

  if (!sanityId) {
    const products = await prisma.productStock.findMany();
    if (products.length === 0) {
      console.error("❌ No products in product_stock table. Run the seed script first.");
      process.exit(1);
    }
    console.log("Available products:");
    for (const p of products) {
      console.log(`  ${p.sanityId} (stock: ${p.stock})`);
    }
    console.error("\n❌ Usage: npx tsx prisma/tests/race-condition.ts <sanity_id>");
    process.exit(1);
  }

  // Reset stock to 1 for the test
  console.log(`\n🔄 Resetting stock for ${sanityId} to 1...`);
  const updated = await prisma.productStock.updateMany({
    where: { sanityId },
    data: { stock: 1 },
  });

  if (updated.count === 0) {
    console.error(`❌ Product ${sanityId} not found in product_stock table.`);
    process.exit(1);
  }

  console.log(`🏁 Firing ${CONCURRENT_BUYERS} concurrent reserve requests for 1 unit...\n`);

  // Fire all N requests concurrently
  const results = await Promise.all(
    Array.from({ length: CONCURRENT_BUYERS }, (_, i) =>
      reserveStockDirect(sanityId, 1).then((result) => ({
        buyer: i + 1,
        ...result,
      }))
    )
  );

  const successes = results.filter((r) => r.success);
  const failures = results.filter((r) => !r.success);

  console.log("Results:");
  for (const r of results) {
    const icon = r.success ? "✅" : "❌";
    console.log(`  Buyer ${r.buyer}: ${icon} ${r.success ? "GOT THE ITEM" : r.error}`);
  }

  console.log(`\n📊 Summary:`);
  console.log(`   Successes: ${successes.length}`);
  console.log(`   Failures:  ${failures.length}`);

  const finalStock = await prisma.productStock.findUnique({
    where: { sanityId },
  });
  console.log(`   Final stock in DB: ${finalStock?.stock}`);

  if (successes.length === 1 && failures.length === CONCURRENT_BUYERS - 1) {
    console.log(`\n🎉 TEST PASSED: Exactly 1 buyer got the item, ${CONCURRENT_BUYERS - 1} were rejected.`);
    console.log(`   This proves the atomic UPDATE ... WHERE stock >= qty is safe under concurrency.`);
  } else {
    console.error(`\n💀 TEST FAILED: Expected 1 success and ${CONCURRENT_BUYERS - 1} failures.`);
    console.error(`   Got ${successes.length} successes and ${failures.length} failures.`);
    process.exit(1);
  }

  // Reset stock back
  await prisma.productStock.update({
    where: { sanityId },
    data: { stock: 1 },
  });
  console.log(`\n🔄 Stock reset back to 1.`);
}

main()
  .catch((e) => {
    console.error("Test failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
