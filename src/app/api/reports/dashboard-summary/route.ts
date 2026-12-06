import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { serialize } from "@/lib/serialize";
import { cylinderCategoryCodes } from "@/lib/categories";
import { isCylinderProduct } from "@/lib/productCategories";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);

    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    const [products, todaysTransactions, weeklyLogs, recentTransactions, activeShift, pendingDeliveries] = await Promise.all([
      db.product.findMany({
        where: { status: "active" },
        select: {
          product_id: true,
          sku: true,
          name: true,
          category: true,
          uom: true,
          stock_qty: true,
          new_stock_qty: true,
          old_stock_qty: true,
          min_stock: true,
          selling_price: true,
          full_qty: true,
          empty_qty: true,
        },
      }),
      db.transaction.findMany({
        where: { transaction_date: { gte: startOfDay }, voided: false },
        select: { total_amount: true, source_delivery_id: true },
      }),
      db.inventoryLog.findMany({
        where: { change_type: "empty_return", created_at: { gte: sevenDaysAgo } },
        select: { created_at: true, quantity: true },
      }),
      db.transaction.findMany({
        orderBy: { transaction_date: "desc" },
        take: 5,
        select: { transaction_id: true, payment_method: true, total_amount: true },
      }),
      db.cashSession.findFirst({
        where: { status: "open" },
        orderBy: { opened_at: "desc" },
        select: { session_id: true, opened_at: true },
      }),
      db.delivery.findMany({
        where: { status: { in: ["pending", "in_transit"] } },
        orderBy: [{ eta: "asc" }, { created_at: "asc" }],
        select: {
          delivery_id: true,
          reference_no: true,
          sales_order_no: true,
          status: true,
          eta: true,
          total_amount: true,
          customer: { select: { name: true } },
        },
      }),
    ]);

    const cylinderCodes = await cylinderCategoryCodes();

    const totalProducts = products.length;
    const totalStock = (p: (typeof products)[number]) => p.old_stock_qty + p.new_stock_qty;
    const lowStock = products.filter((p) => totalStock(p) > 0 && totalStock(p) <= p.min_stock);
    const lowReserveStock = products.filter((p) => totalStock(p) > 0 && totalStock(p) <= p.min_stock);
    const totalInventoryValue = products.reduce(
      (sum, p) => sum + Number(p.selling_price) * p.stock_qty,
      0,
    );

    const cylinderStockBySize = products
      .filter((p) => isCylinderProduct(p, cylinderCodes))
      .map((p) => ({ name: p.name, full: p.full_qty, empty: p.empty_qty }));

    const todaysTotalSales = todaysTransactions.reduce(
      (sum, t) => sum + Number(t.total_amount),
      0,
    );
    const todaysPosSales = todaysTransactions
      .filter((t) => t.source_delivery_id === null)
      .reduce((sum, t) => sum + Number(t.total_amount), 0);
    const todaysDeliverySales = todaysTransactions
      .filter((t) => t.source_delivery_id !== null)
      .reduce((sum, t) => sum + Number(t.total_amount), 0);

    const weeklyEmptyReturns: Record<string, number> = {};
    const dayLabels = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    for (let i = 0; i < 7; i++) {
      const d = new Date(sevenDaysAgo);
      d.setDate(d.getDate() + i);
      weeklyEmptyReturns[dayLabels[d.getDay()]] = 0;
    }
    for (const log of weeklyLogs) {
      const label = dayLabels[new Date(log.created_at).getDay()];
      if (label in weeklyEmptyReturns) weeklyEmptyReturns[label] += log.quantity;
    }

    return NextResponse.json(
      serialize({
        totalProducts,
        lowStockAlerts: lowStock.map((p) => ({
          product_id: p.product_id,
          sku: p.sku,
          name: p.name,
          category: p.category,
          uom: p.uom,
          stock_qty: totalStock(p),
          min_stock: p.min_stock,
        })),
        totalInventoryValue,
        cylinderStockBySize,
        weeklyEmptyReturns: Object.entries(weeklyEmptyReturns).map(([day, qty]) => ({
          day,
          qty,
        })),
        todaysTotalSales,
        todaysPosSales,
        todaysDeliverySales,
        activeShift: activeShift
          ? { isOpen: true, session_id: activeShift.session_id, opened_at: activeShift.opened_at }
          : { isOpen: false, session_id: null, opened_at: null },
        lowReserveStockAlerts: lowReserveStock.map((p) => ({
          product_id: p.product_id,
          sku: p.sku,
          name: p.name,
          reserve_stock_qty: totalStock(p),
          min_stock: p.min_stock,
        })),
        pendingDeliveries,
        recentTransactions,
      }),
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("Failed to load dashboard summary:", error);
    return NextResponse.json(
      { error: "Unable to load dashboard summary. Please try again." },
      { status: 500 },
    );
  }
}
