import { NextRequest, NextResponse } from "next/server";
import db from "@/lib/db";
import { AuthError, requireAuth } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { buildPurchaseOrderNo } from "@/lib/reference";
import { serialize } from "@/lib/serialize";
import { purchaseOrderLineKey } from "@/lib/purchaseOrderLineKey";
import { todayInManila } from "@/lib/dateOnly";
import { realBinLocation } from "@/lib/binLocations";
import { rejectMutationAfterXReport } from "@/lib/shiftMutationGuard";

export async function GET(req: NextRequest) {
  try {
    requireAuth(req);
    const { searchParams } = new URL(req.url);
    const status = searchParams.get("status");
    const receivableOnly = searchParams.get("receivableOnly") === "1";
    // Default to recent orders; consumers can request full history with all=1.
    const limitParam = Number(searchParams.get("limit"));
    const take = searchParams.get("all") === "1"
      ? undefined
      : Number.isFinite(limitParam) && limitParam > 0
        ? limitParam
        : 5;

    const orders = await db.purchaseOrder.findMany({
      where: receivableOnly
        ? { status: { notIn: ["issued", "cancelled"] } }
        : status && status !== "all"
          ? { status }
          : undefined,
      include: {
        supplier: true,
        items: { include: { product: true, warehouseLocation: true } },
        createdBy: { select: { full_name: true, role: true } },
      },
      orderBy: { order_date: "desc" },
      take,
    });
    const productIds = Array.from(new Set(orders.flatMap((order) => order.items.map((item) => item.product_id))));
    const priorAssignments = productIds.length
      ? await db.purchaseOrderItem.findMany({
          where: { product_id: { in: productIds }, received_qty: { gt: 0 }, warehouse_location_id: { not: null } },
          orderBy: [{ received_at: "desc" }, { id: "desc" }],
          select: { product_id: true, warehouseLocation: { select: { code: true } } },
        })
      : [];
    const priorInventoryAssignments = productIds.length
      ? await db.inventoryLog.findMany({
          where: { product_id: { in: productIds }, warehouse_location_id: { not: null }, change_type: "in" },
          orderBy: [{ created_at: "desc" }, { log_id: "desc" }],
          select: { product_id: true, warehouseLocation: { select: { code: true } } },
        })
      : [];
    const priorLocationByProduct = new Map<number, string>();
    for (const assignment of priorAssignments) {
      if (realBinLocation(assignment.warehouseLocation?.code) && !priorLocationByProduct.has(assignment.product_id)) {
        priorLocationByProduct.set(assignment.product_id, realBinLocation(assignment.warehouseLocation?.code)!);
      }
    }
    for (const assignment of priorInventoryAssignments) {
      if (realBinLocation(assignment.warehouseLocation?.code) && !priorLocationByProduct.has(assignment.product_id)) {
        priorLocationByProduct.set(assignment.product_id, realBinLocation(assignment.warehouseLocation?.code)!);
      }
    }
    const ordersWithAssignedLocations = orders.map((order) => ({
      ...order,
      items: order.items.map((item) => ({
        ...item,
        product: {
          ...item.product,
          location: realBinLocation(item.product.location, item.warehouseLocation?.code, priorLocationByProduct.get(item.product_id)),
        },
      })),
    }));
    return NextResponse.json(serialize(ordersWithAssignedLocations));
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("LIST_PURCHASE_ORDERS_ERROR:", error);
    return NextResponse.json(
      { error: "Unable to load purchase orders. Check the server logs for details." },
      { status: 500 },
    );
  }
}

type POItem = { product_id: number; quantity: number; unit_cost: number };

export async function POST(req: NextRequest) {
  try {
    const session = requireAuth(req);
    const lockResponse = await rejectMutationAfterXReport(session.user_id);
    if (lockResponse) return lockResponse;
    const body = await req.json();
    const items: POItem[] = Array.isArray(body.items) ? body.items : [];

    if (items.length === 0) {
      return NextResponse.json({ error: "At least one item is required" }, { status: 400 });
    }
    if (items.some((item) => !Number.isInteger(Number(item.quantity)) || Number(item.quantity) < 1 || !Number.isFinite(Number(item.unit_cost)) || Number(item.unit_cost) < 0)) {
      return NextResponse.json({ error: "Each line needs a positive whole-number quantity and a valid unit cost." }, { status: 400 });
    }

    const productIds = items.map((item) => Number(item.product_id));
    if (productIds.some((productId) => !Number.isInteger(productId) || productId < 1)) {
      return NextResponse.json({ error: "Select a valid product for each line." }, { status: 400 });
    }
    const selectedProducts = await db.product.findMany({
      where: { product_id: { in: [...new Set(productIds)] }, status: "active" },
      select: { product_id: true, name: true, category: true, uom: true },
    });
    if (selectedProducts.length !== new Set(productIds).size) {
      return NextResponse.json({ error: "One or more selected products are no longer active." }, { status: 400 });
    }
    const productById = new Map(selectedProducts.map((product) => [product.product_id, product]));
    const lineKeys = items.map((item) => purchaseOrderLineKey(productById.get(Number(item.product_id))!));
    if (new Set(lineKeys).size !== lineKeys.length) {
      return NextResponse.json(
        { error: "The same product and UOM / size cannot appear on more than one line. Increase its quantity instead." },
        { status: 400 },
      );
    }

    const deliveryDate = typeof body.estimated_delivery === "string"
      ? new Date(`${body.estimated_delivery}T00:00:00.000Z`)
      : null;
    if (!deliveryDate || Number.isNaN(deliveryDate.getTime()) || deliveryDate.toISOString().slice(0, 10) !== body.estimated_delivery) {
      return NextResponse.json({ error: "Choose a valid estimated delivery date." }, { status: 400 });
    }
    if (body.estimated_delivery < todayInManila()) {
      return NextResponse.json({ error: "Estimated delivery date must be today or later." }, { status: 400 });
    }

    const lineTotals = items.map((item) => Number(item.quantity) * Number(item.unit_cost));
    if (lineTotals.some((amount) => !Number.isFinite(amount) || amount < 0)) {
      return NextResponse.json({ error: "Expected totals must be valid amounts of zero or more." }, { status: 400 });
    }
    const total_amount = lineTotals.reduce((sum, amount) => sum + amount, 0);

    const order = await db.purchaseOrder.create({
      data: {
        supplier_id: Number(body.supplier_id),
        estimated_delivery: deliveryDate,
        total_amount,
        status: "issued",
        created_by: session.user_id,
        items: {
          create: items.map((item) => ({
            product_id: Number(item.product_id),
            quantity: Number(item.quantity),
            unit_cost: Number(item.unit_cost),
          })),
        },
      },
      include: { supplier: true, items: { include: { product: true, warehouseLocation: true } } },
    });

    await db.$transaction(items.map((item) => db.product.update({
      where: { product_id: Number(item.product_id) },
      data: { base_price: Number(item.unit_cost) },
    })));

    // Derived from the id so PO numbers are unique and sequential.
    const referenceNo = buildPurchaseOrderNo(order.po_id, order.order_date);
    const withRef = await db.purchaseOrder.update({
      where: { po_id: order.po_id },
      data: { reference_no: referenceNo },
      include: { supplier: true, items: { include: { product: true, warehouseLocation: true } } },
    });

    await writeAuditLog(db, {
      user: session,
      action: "PO_CREATE",
      module: "Purchase Orders",
      details: `Created ${referenceNo} for ${order.supplier.name} — ₱${total_amount.toFixed(2)}`,
    });

    return NextResponse.json(
      { success: true, data: serialize(withRef) },
      { status: 201 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("CREATE_PURCHASE_ORDER_ERROR:", error);
    if (error instanceof AuthError) {
      return NextResponse.json(
        { success: false, error: message },
        { status: error.status },
      );
    }
    return NextResponse.json(
      { success: false, error: message || "Internal Server Error" },
      { status: 500 },
    );
  }
}
