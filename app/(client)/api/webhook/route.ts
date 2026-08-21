import stripe from "@/lib/stripe";
import { prisma } from "@/lib/prisma";
import { releaseStock } from "@/lib/stock";
import { headers } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import Stripe from "stripe";

export async function POST(req: NextRequest) {
  const body = await req.text();
  const headersList = await headers();
  const sig = headersList.get("stripe-signature");

  if (!sig) {
    return NextResponse.json(
      { error: "No Signature found for stripe" },
      { status: 400 }
    );
  }
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    console.log("Stripe webhook secret is not set");
    return NextResponse.json(
      {
        error: "Stripe webhook secret is not set",
      },
      { status: 400 }
    );
  }
  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(body, sig, webhookSecret);
  } catch (error) {
    console.error("Webhook signature verification failed:", error);
    return NextResponse.json(
      {
        error: `Webhook Error: ${error}`,
      },
      { status: 400 }
    );
  }

  // -----------------------------------------------------------
  // Idempotency guard.
  // Stripe documents that webhooks can be delivered more than once.
  // INSERT ... ON CONFLICT DO NOTHING — if this event ID was already
  // processed, the insert affects 0 rows and we return 200 immediately.
  // -----------------------------------------------------------
  const inserted = await prisma.$executeRaw`
    INSERT INTO processed_stripe_events (event_id, processed_at)
    VALUES (${event.id}, NOW())
    ON CONFLICT (event_id) DO NOTHING
  `;

  if (inserted === 0) {
    // Already processed this exact event — acknowledge and exit
    return NextResponse.json({ received: true });
  }

  // -----------------------------------------------------------
  // Handle checkout.session.completed — mark order PAID
  // -----------------------------------------------------------
  if (event.type === "checkout.session.completed") {
    const session = event.data.object as Stripe.Checkout.Session;

    try {
      const invoice = session.invoice
        ? await stripe.invoices.retrieve(session.invoice as string)
        : null;

      await prisma.order.update({
        where: { stripeCheckoutSessionId: session.id },
        data: {
          status: "PAID",
          stripePaymentIntentId: session.payment_intent as string | null,
          amountDiscount: session.total_details?.amount_discount
            ? session.total_details.amount_discount / 100
            : 0,
          totalPrice: session.amount_total
            ? session.amount_total / 100
            : undefined,
          invoiceId: invoice?.id ?? null,
          invoiceNumber: invoice?.number ?? null,
          invoiceUrl: invoice?.hosted_invoice_url ?? null,
        },
      });
    } catch (error) {
      console.error("Error marking order as paid:", error);
      return NextResponse.json(
        { error: `Error processing payment: ${error}` },
        { status: 500 }
      );
    }
  }

  // -----------------------------------------------------------
  // Handle checkout.session.expired — release reserved stock
  // -----------------------------------------------------------
  if (event.type === "checkout.session.expired") {
    const session = event.data.object as Stripe.Checkout.Session;

    try {
      // Find the PENDING order associated with this session
      const order = await prisma.order.findUnique({
        where: { stripeCheckoutSessionId: session.id },
        include: { items: true },
      });

      if (order && order.status === "PENDING") {
        // Release stock for each item in the order
        for (const item of order.items) {
          await releaseStock(item.sanityId, item.quantity);
        }

        // Mark the order as CANCELLED
        await prisma.order.update({
          where: { id: order.id },
          data: { status: "CANCELLED" },
        });
      }
    } catch (error) {
      console.error("Error handling expired session:", error);
      return NextResponse.json(
        { error: `Error handling expired session: ${error}` },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({ received: true });
}
