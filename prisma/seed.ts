/**
 * Seed script: syncs product stock from Sanity CMS into PostgreSQL.
 *
 * Run once to initialize the product_stock table:
 *   npx tsx prisma/seed.ts
 *
 * After this, PostgreSQL is the source of truth for stock counts.
 * Sanity's stock field becomes read-only / display-only.
 */

import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });

import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@prisma/client";
import { createClient } from "next-sanity";

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
});
const prisma = new PrismaClient({ adapter });

const sanityClient = createClient({
  projectId: process.env.NEXT_PUBLIC_SANITY_PROJECT_ID!,
  dataset: process.env.NEXT_PUBLIC_SANITY_DATASET!,
  apiVersion: process.env.NEXT_PUBLIC_SANITY_API_VERSION!,
  useCdn: false,
  token: process.env.SANITY_API_READ_TOKEN,
});

async function main() {
  console.log("🔄 Fetching products from Sanity...");

  const products = await sanityClient.fetch<
    { _id: string; name: string; stock: number | null }[]
  >(`*[_type == "product"]{ _id, name, stock }`);

  console.log(`📦 Found ${products.length} products in Sanity.`);

  let created = 0;
  let updated = 0;
  let skipped = 0;

  for (const product of products) {
    const stockValue = product.stock ?? 0;

    try {
      const existing = await prisma.productStock.findUnique({
        where: { sanityId: product._id },
      });

      if (existing) {
        await prisma.productStock.update({
          where: { sanityId: product._id },
          data: { stock: stockValue },
        });
        updated++;
        console.log(`  ♻️  Updated: ${product.name} (stock: ${stockValue})`);
      } else {
        await prisma.productStock.create({
          data: {
            sanityId: product._id,
            stock: stockValue,
          },
        });
        created++;
        console.log(`  ✅ Created: ${product.name} (stock: ${stockValue})`);
      }
    } catch (error) {
      skipped++;
      console.error(`  ❌ Error for ${product.name}:`, error);
    }
  }

  console.log(`\n📊 Seed complete:`);
  console.log(`   Created: ${created}`);
  console.log(`   Updated: ${updated}`);
  console.log(`   Skipped: ${skipped}`);
  console.log(`   Total:   ${products.length}`);
}

main()
  .catch((e) => {
    console.error("Seed failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
