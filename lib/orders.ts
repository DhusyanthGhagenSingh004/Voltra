import { prisma } from "@/lib/prisma";
import { Decimal } from "@prisma/client/runtime/library";

// Types that match what the OrdersComponent and OrderDetailDialog expect
export interface OrderItemWithProduct {
  sanityId: string;
  quantity: number;
  priceAtPurchase: Decimal;
  // Product details are fetched from Sanity at render time
  // via the ProductCard's own data, not stored in Postgres
}

export interface OrderFromDB {
  id: string;
  orderNumber: string;
  userId: string;
  stripeCheckoutSessionId: string | null;
  stripePaymentIntentId: string | null;
  customerName: string;
  customerEmail: string;
  currency: string;
  totalPrice: Decimal;
  amountDiscount: Decimal;
  status: string;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceUrl: string | null;
  shippingAddress: unknown;
  createdAt: Date;
  items: OrderItemWithProduct[];
}

/**
 * Fetch orders for a user from PostgreSQL.
 * Replaces the Sanity-based getMyOrders().
 */
export async function getMyOrdersFromDB(
  userId: string
): Promise<OrderFromDB[]> {
  const orders = await prisma.order.findMany({
    where: {
      userId,
      // Only show PAID orders to the user (not PENDING/CANCELLED)
      status: "PAID",
    },
    include: {
      items: true,
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return orders;
}
