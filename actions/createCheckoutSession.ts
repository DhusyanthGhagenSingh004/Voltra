"use server";

import stripe from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import { reserveStock, OutOfStockError } from "@/lib/stock";
import { Address } from "@/sanity.types";
import { urlFor } from "@/sanity/lib/image";
import { CartItem } from "@/store";
import Stripe from "stripe";

export interface Metadata {
  orderNumber: string;
  customerName: string;
  customerEmail: string;
  clerkUserId?: string;
  address?: Address | null;
}

export interface GroupedCartItems {
  product: CartItem["product"];
  quantity: number;
}

export async function createCheckoutSession(
  items: GroupedCartItems[],
  metadata: Metadata
) {
  try {
    // -----------------------------------------------------------
    // 1. Reserve stock atomically BEFORE creating Stripe session.
    //    If any product is out of stock, this throws OutOfStockError
    //    and we never create the Stripe session.
    // -----------------------------------------------------------
    const reservedItems: { sanityId: string; quantity: number }[] = [];

    try {
      for (const item of items) {
        const sanityId = item.product?._id;
        if (!sanityId) continue;

        await reserveStock(sanityId, item.quantity);
        reservedItems.push({ sanityId, quantity: item.quantity });
      }
    } catch (error) {
      // If any item fails to reserve, release all previously reserved items
      // to avoid partial stock locks.
      for (const reserved of reservedItems) {
        try {
          const { releaseStock } = await import("@/lib/stock");
          await releaseStock(reserved.sanityId, reserved.quantity);
        } catch {
          // Log but don't throw — we want the OutOfStockError to propagate
          console.error(
            `Failed to release stock for ${reserved.sanityId} during rollback`
          );
        }
      }
      throw error;
    }

    // -----------------------------------------------------------
    // 2. Create a PENDING order in PostgreSQL.
    //    This order gets marked PAID when the webhook fires,
    //    or CANCELLED when the session expires.
    // -----------------------------------------------------------
    await prisma.order.create({
      data: {
        orderNumber: metadata.orderNumber,
        userId: metadata.clerkUserId ?? "",
        customerName: metadata.customerName,
        customerEmail: metadata.customerEmail,
        totalPrice: items.reduce(
          (sum, item) => sum + (item.product?.price ?? 0) * item.quantity,
          0
        ),
        status: "PENDING",
        shippingAddress: metadata.address
          ? JSON.parse(JSON.stringify(metadata.address))
          : null,
        items: {
          create: items
            .filter((item) => item.product?._id)
            .map((item) => ({
              sanityId: item.product._id,
              quantity: item.quantity,
              priceAtPurchase: item.product?.price ?? 0,
            })),
        },
      },
    });

    // -----------------------------------------------------------
    // 3. Create the Stripe Checkout Session.
    //    - 30-minute expiry: if the user doesn't pay in 30 min,
    //      Stripe fires checkout.session.expired and we release stock.
    //    - orderNumber is passed in metadata so the webhook can
    //      identify which PENDING order to update.
    // -----------------------------------------------------------

    // Retrieve existing customer or create a new one
    const customers = await stripe.customers.list({
      email: metadata.customerEmail,
      limit: 1,
    });
    const customerId = customers?.data?.length > 0 ? customers.data[0].id : "";

    const sessionPayload: Stripe.Checkout.SessionCreateParams = {
      metadata: {
        orderNumber: metadata.orderNumber,
        customerName: metadata.customerName,
        customerEmail: metadata.customerEmail,
        clerkUserId: metadata.clerkUserId!,
        address: JSON.stringify(metadata.address),
      },
      mode: "payment",
      allow_promotion_codes: true,
      payment_method_types: ["card"],
      invoice_creation: {
        enabled: true,
      },
      // 30-minute expiry — stock is released if user doesn't pay
      expires_at: Math.floor(Date.now() / 1000) + 30 * 60,
      success_url: `${
        process.env.NEXT_PUBLIC_BASE_URL
      }/success?session_id={CHECKOUT_SESSION_ID}&orderNumber=${metadata.orderNumber}`,
      cancel_url: `${process.env.NEXT_PUBLIC_BASE_URL}/cart`,
      line_items: items?.map((item) => ({
        price_data: {
          currency: "USD",
          unit_amount: Math.round(item?.product?.price! * 100),
          product_data: {
            name: item?.product?.name || "Unknown Product",
            description: item?.product?.description,
            metadata: { id: item?.product?._id },
            images:
              item?.product?.images && item?.product?.images?.length > 0
                ? [urlFor(item?.product?.images[0]).url()]
                : undefined,
          },
        },
        quantity: item?.quantity,
      })),
    };
    if (customerId) {
      sessionPayload.customer = customerId;
    } else {
      sessionPayload.customer_email = metadata.customerEmail;
    }

    const session = await stripe.checkout.sessions.create(sessionPayload);

    // Link the Stripe session ID back to our PENDING order
    await prisma.order.update({
      where: { orderNumber: metadata.orderNumber },
      data: { stripeCheckoutSessionId: session.id },
    });

    return session.url;
  } catch (error) {
    if (error instanceof OutOfStockError) {
      console.error(`Out of stock: ${error.sanityId}`);
      throw new Error(
        `Sorry, the product is out of stock or has insufficient quantity.`
      );
    }
    console.error("Error creating Checkout Session", error);
    throw error;
  }
}
