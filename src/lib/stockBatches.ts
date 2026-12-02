import type { Prisma } from "@/generated/prisma/client";

type Transaction = Prisma.TransactionClient;

export class FifoStockError extends Error {}

export async function syncPendingBatchPrice(tx: Transaction, productId: number) {
  const firstBatch = await tx.productStockBatch.findFirst({
    where: { product_id: productId, reserve_qty: { gt: 0 } },
    orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
    select: { base_price: true, selling_price: true },
  });
  await tx.product.update({
    where: { product_id: productId },
    data: {
      pending_base_price: firstBatch?.base_price ?? null,
      pending_selling_price: firstBatch?.selling_price ?? null,
    },
  });
}

export async function setPriceForUnpricedLegacyReserve(
  tx: Transaction,
  productId: number,
  basePrice: number,
  sellingPrice: number,
) {
  await tx.productStockBatch.updateMany({
    where: {
      product_id: productId,
      purchase_order_item_id: null,
      reserve_qty: { gt: 0 },
      selling_price: { lte: 0 },
    },
    data: { base_price: basePrice, selling_price: sellingPrice },
  });
  await syncPendingBatchPrice(tx, productId);
}

export async function createReserveStockBatch(
  tx: Transaction,
  input: {
    productId: number;
    purchaseOrderItemId: number | null;
    quantity: number;
    basePrice: number;
    sellingPrice: number;
    receivedAt?: Date;
  },
) {
  if (input.quantity <= 0) return;
  await tx.productStockBatch.create({
    data: {
      product_id: input.productId,
      purchase_order_item_id: input.purchaseOrderItemId,
      reserve_qty: input.quantity,
      base_price: input.basePrice,
      selling_price: input.sellingPrice,
      ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
    },
  });
  await syncPendingBatchPrice(tx, input.productId);
}

export async function createActiveStockBatch(
  tx: Transaction,
  input: { productId: number; quantity: number; basePrice: number; sellingPrice: number; receivedAt?: Date },
) {
  if (input.quantity <= 0) return;
  await tx.productStockBatch.create({
    data: {
      product_id: input.productId,
      transferred_qty: input.quantity,
      base_price: input.basePrice,
      selling_price: input.sellingPrice,
      ...(input.receivedAt ? { received_at: input.receivedAt } : {}),
    },
  });
}

/** Consume a receipt correction from the newest still-reserved batch for that PO line. */
export async function reversePurchaseOrderReserveBatches(
  tx: Transaction,
  purchaseOrderItemId: number,
  quantity: number,
) {
  if (quantity <= 0) return;
  const batches = await tx.productStockBatch.findMany({
    where: { purchase_order_item_id: purchaseOrderItemId, reserve_qty: { gt: 0 } },
    orderBy: [{ received_at: "desc" }, { batch_id: "desc" }],
    select: { batch_id: true, product_id: true, reserve_qty: true },
  });
  let remaining = quantity;
  const productIds = new Set<number>();
  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(remaining, batch.reserve_qty);
    const changed = await tx.productStockBatch.updateMany({
      where: { batch_id: batch.batch_id, reserve_qty: { gte: take } },
      data: { reserve_qty: { decrement: take } },
    });
    if (!changed.count) throw new FifoStockError("Reserve stock changed while correcting a receipt. Refresh and try again.");
    remaining -= take;
    productIds.add(batch.product_id);
  }
  if (remaining > 0) {
    throw new FifoStockError("This receipt has already been transferred out of Reserve Stock and cannot be reduced. Reverse the transfer first.");
  }
  for (const productId of productIds) await syncPendingBatchPrice(tx, productId);
}

export async function consumeReserveBatchesFIFO(tx: Transaction, productId: number, quantity: number) {
  return consumeBatches(tx, productId, quantity, "reserve_qty", false);
}

export async function sellReserveBatchesFIFO(tx: Transaction, productId: number, quantity: number) {
  return consumeBatches(tx, productId, quantity, "reserve_qty", true);
}

export async function consumeActiveBatchesFIFO(tx: Transaction, productId: number, quantity: number) {
  return consumeBatches(tx, productId, quantity, "transferred_qty", false);
}

async function consumeBatches(
  tx: Transaction,
  productId: number,
  quantity: number,
  quantityField: "reserve_qty" | "transferred_qty",
  countReserveSale: boolean,
) {
  if (quantity <= 0) return;
  const batches = quantityField === "reserve_qty"
    ? (await tx.productStockBatch.findMany({
        where: { product_id: productId, reserve_qty: { gt: 0 } },
        orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
        select: { batch_id: true, reserve_qty: true },
      })).map((batch) => ({ batch_id: batch.batch_id, quantity: batch.reserve_qty }))
    : (await tx.productStockBatch.findMany({
        where: { product_id: productId, transferred_qty: { gt: 0 } },
        orderBy: [{ received_at: "asc" }, { batch_id: "asc" }],
        select: { batch_id: true, transferred_qty: true },
      })).map((batch) => ({ batch_id: batch.batch_id, quantity: batch.transferred_qty }));
  let remaining = quantity;
  for (const batch of batches) {
    if (remaining <= 0) break;
    const available = Number(batch.quantity);
    const take = Math.min(remaining, available);
    const changed = quantityField === "reserve_qty"
      ? await tx.productStockBatch.updateMany({
          where: { batch_id: batch.batch_id, reserve_qty: { gte: take } },
          data: {
            reserve_qty: { decrement: take },
            ...(countReserveSale ? { reserve_sold_qty: { increment: take } } : {}),
          },
        })
      : await tx.productStockBatch.updateMany({
          where: { batch_id: batch.batch_id, transferred_qty: { gte: take } },
          data: { transferred_qty: { decrement: take } },
        });
    if (!changed.count) throw new FifoStockError("Stock batch changed during FIFO deduction. Refresh and try again.");
    remaining -= take;
  }
  if (remaining > 0) {
    throw new FifoStockError("Stock batch quantities do not match the product stock totals. Reconcile the product's FIFO layers before continuing.");
  }
  if (quantityField === "reserve_qty") await syncPendingBatchPrice(tx, productId);
}
