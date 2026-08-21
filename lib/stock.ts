import { prisma } from "./prisma";

export class OutOfStockError extends Error {
  public sanityId: string;

  constructor(sanityId: string) {
    super(`Product ${sanityId} is out of stock or has insufficient quantity.`);
    this.name = "OutOfStockError";
    this.sanityId = sanityId;
  }
}

/**
 * Atomically reserve stock for a product.
 *
 * Uses a single UPDATE ... WHERE stock >= qty statement.
 * Postgres's row-level lock during the UPDATE prevents two concurrent
 * checkouts from both succeeding on the last unit — one UPDATE affects
 * 1 row, the other affects 0 rows and we throw OutOfStockError.
 *
 * This is NOT a two-step "check then decrement" — the check and
 * decrement happen in the same atomic statement.
 */
export async function reserveStock(
  sanityId: string,
  qty: number
): Promise<number> {
  const result = await prisma.$executeRaw`
    UPDATE product_stock
    SET stock = stock - ${qty}, updated_at = NOW()
    WHERE sanity_id = ${sanityId} AND stock >= ${qty}
  `;

  if (result === 0) {
    throw new OutOfStockError(sanityId);
  }

  // Return the new stock level
  const updated = await prisma.productStock.findUnique({
    where: { sanityId },
    select: { stock: true },
  });

  return updated?.stock ?? 0;
}

/**
 * Release previously reserved stock back.
 *
 * Called when:
 * - A Stripe Checkout Session expires (user abandoned checkout)
 * - An order is explicitly cancelled
 */
export async function releaseStock(
  sanityId: string,
  qty: number
): Promise<void> {
  await prisma.$executeRaw`
    UPDATE product_stock
    SET stock = stock + ${qty}, updated_at = NOW()
    WHERE sanity_id = ${sanityId}
  `;
}
