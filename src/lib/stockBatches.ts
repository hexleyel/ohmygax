import type { Prisma } from "@/generated/prisma/client";
import { stockTierQuantities } from "@/lib/stockTiers";

type Transaction = Prisma.TransactionClient;

export class FifoStockError extends Error {
  constructor(message: string, readonly diagnostics?: Record<string, number | string>) {
    super(message);
  }
}

/** Backfill missing opening layers while refusing to hide an over-counted FIFO ledger. */
export async function reconcileMissingProductStockBatches(
  tx: Transaction,
  product: {
    product_id: number;
    name: string;
    sku: string;
    stock_qty: number;
    new_stock_qty: number;
    old_stock_qty: number;
    full_qty: number;
    empty_qty: number;
    created_at: Date;
    last_restocked_at: Date | null;
    base_price: Prisma.Decimal;
    selling_price: Prisma.Decimal;
  },
) {
  const tiers = stockTierQuantities(product);
  const [reserveBatches, activeBatches] = await Promise.all([
    tx.productStockBatch.aggregate({ where: { product_id: product.product_id }, _sum: { reserve_qty: true } }),
    tx.productStockBatch.aggregate({ where: { product_id: product.product_id }, _sum: { transferred_qty: true } }),
  ]);
  const reserveRecorded = Number(reserveBatches._sum.reserve_qty ?? 0);
  const activeRecorded = Number(activeBatches._sum.transferred_qty ?? 0);
  const diagnostics = {
    productId: product.product_id,
    productName: product.name,
    productStockTotal: product.stock_qty,
    productReserveStock: tiers.newStock,
    productCurrentStock: tiers.oldStock,
    fifoReserveBatchSum: reserveRecorded,
    fifoCurrentBatchSum: activeRecorded,
  };
  if (reserveRecorded > tiers.newStock || activeRecorded > tiers.oldStock) {
    throw new FifoStockError("FIFO batch quantities exceed the product stock totals. Reconcile the batch ledger before adjusting stock.", diagnostics);
  }

  const reserveMissing = tiers.newStock - reserveRecorded;
  const activeMissing = tiers.oldStock - activeRecorded;
  if (reserveMissing > 0) {
    await tx.productStockBatch.create({
      data: {
        product_id: product.product_id,
        reserve_qty: reserveMissing,
        transferred_qty: 0,
        base_price: product.base_price,
        selling_price: product.selling_price,
        received_at: product.created_at,
      },
    });
  }
  if (activeMissing > 0) {
    await tx.productStockBatch.create({
      data: {
        product_id: product.product_id,
        reserve_qty: 0,
        transferred_qty: activeMissing,
        base_price: product.base_price,
        selling_price: product.selling_price,
        received_at: product.created_at,
      },
    });
  }
  if (reserveMissing > 0) await syncPendingBatchPrice(tx, product.product_id);

  return { reserveMissing, activeMissing, ...diagnostics };
}

/** Create only a missing Reserve opening layer; reject an over-counted ledger. */
export async function reconcileMissingReserveBatchesToStock(
  tx: Transaction,
  product: {
    product_id: number;
    name: string;
    sku: string;
    stock_qty: number;
    new_stock_qty: number;
    old_stock_qty: number;
    full_qty: number;
    empty_qty: number;
    created_at: Date;
    last_restocked_at: Date | null;
    base_price: Prisma.Decimal;
    selling_price: Prisma.Decimal;
  },
) {
  const reserveStock = stockTierQuantities(product).newStock;
  const aggregate = await tx.productStockBatch.aggregate({ where: { product_id: product.product_id }, _sum: { reserve_qty: true } });
  const recorded = Number(aggregate._sum.reserve_qty ?? 0);
  if (recorded > reserveStock) {
    throw new FifoStockError("Reserve FIFO batch quantities exceed the product's Reserve Stock total.", {
      productId: product.product_id,
      productName: product.name,
      productReserveStock: reserveStock,
      fifoReserveBatchSum: recorded,
    });
  }
  const missing = reserveStock - recorded;
  if (missing > 0) {
    await tx.productStockBatch.create({
      data: {
        product_id: product.product_id,
        reserve_qty: missing,
        transferred_qty: 0,
        base_price: product.base_price,
        selling_price: product.selling_price,
        received_at: product.created_at,
      },
    });
    await syncPendingBatchPrice(tx, product.product_id);
  }
  return { missing, reserveStock, recorded };
}

/** Align active FIFO quantities with the product's authoritative current-stock bucket. */
export async function reconcileActiveBatchesToStock(
  tx: Transaction,
  product: { product_id: number; stock_qty: number; new_stock_qty: number; old_stock_qty: number; full_qty: number; empty_qty: number; base_price: Prisma.Decimal; selling_price: Prisma.Decimal },
  activeStockQty: number,
): Promise<{ previousBatchQty: number; activeStockQty: number; adjustment: number; method: "added_current_price_layer" | "trimmed_newest_layers" } | null> {
  const batches = await tx.productStockBatch.findMany({
    where: { product_id: product.product_id, transferred_qty: { gt: 0 } },
    orderBy: [{ received_at: "desc" }, { batch_id: "desc" }],
    select: { batch_id: true, transferred_qty: true },
  });
  const fifoBatchSum = batches.reduce((sum, batch) => sum + batch.transferred_qty, 0);
  if (fifoBatchSum === activeStockQty) return null;

  const [reserveBatches, productName] = await Promise.all([
    tx.productStockBatch.aggregate({ where: { product_id: product.product_id }, _sum: { reserve_qty: true } }),
    tx.product.findUnique({ where: { product_id: product.product_id }, select: { name: true } }),
  ]);
  const diagnostics = {
    productId: product.product_id,
    productName: productName?.name ?? "Unknown product",
    productStockTotal: product.stock_qty,
    productCurrentStock: activeStockQty,
    storedCurrentStock: product.old_stock_qty,
    productReserveStock: product.new_stock_qty,
    productFullQty: product.full_qty,
    productEmptyQty: product.empty_qty,
    fifoBatchSum,
    fifoReserveBatchSum: reserveBatches._sum.reserve_qty ?? 0,
  };
  console.error("FIFO stock mismatch; reconciling active layers", diagnostics);

  let difference = Math.abs(activeStockQty - fifoBatchSum);
  const initialDifference = difference;
  let method: "added_current_price_layer" | "trimmed_newest_layers";
  if (fifoBatchSum < activeStockQty) {
    method = "added_current_price_layer";
    await tx.productStockBatch.create({
      data: {
        product_id: product.product_id,
        reserve_qty: 0,
        transferred_qty: difference,
        base_price: product.base_price,
        selling_price: product.selling_price,
      },
    });
    difference = 0;
  } else {
    method = "trimmed_newest_layers";
    for (const batch of batches) {
      if (difference <= 0) break;
      const take = Math.min(batch.transferred_qty, difference);
      const changed = await tx.productStockBatch.updateMany({
        where: { batch_id: batch.batch_id, transferred_qty: { gte: take } },
        data: { transferred_qty: { decrement: take } },
      });
      if (!changed.count) {
        throw new FifoStockError("Active FIFO layers changed during reconciliation.", diagnostics);
      }
      difference -= take;
    }
  }

  if (difference > 0) {
    throw new FifoStockError("Could not reconcile active FIFO layers to product stock.", diagnostics);
  }
  return { previousBatchQty: fifoBatchSum, activeStockQty, adjustment: initialDifference, method };
}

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
  const batchSum = batches.reduce((sum, batch) => sum + Number(batch.quantity), 0);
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
    throw new FifoStockError("Stock batch quantities do not match the product stock totals. Reconcile the product's FIFO layers before continuing.", {
      productId,
      requestedQuantity: quantity,
      fifoBatchSum: batchSum,
    });
  }
  if (quantityField === "reserve_qty") await syncPendingBatchPrice(tx, productId);
}
