import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { addItemsToOrder, getOrderDetails, payOrder, reprintOrderReceipt, voidOrder, refundOrder, splitOrderItemsToNewBill } from '@momento/core';
import { addOrderItemsSchema, payOrderSchema, refundOrderSchema, voidOrderSchema } from '@momento/validation';
import { confirmManualPrint } from '@momento/printing';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { db, actor } = requireApiAuth(req, 'pos:order');
    const { id } = await context.params;
    const details = getOrderDetails(db, actor.branchId, id);
    if (!details) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
    return NextResponse.json(details);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { db, actor } = requireApiAuth(req, 'pos:order');
    const { id } = await context.params;
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || 'pay');

    if (action === 'pay') {
      const parsed = payOrderSchema.parse(body);
      const res = await payOrder(db, actor, id, {
        ...parsed,
        simulatePrinterFailure: Boolean(body.simulatePrinterFailure),
      });
      return NextResponse.json(res);
    }

    if (action === 'reprint') {
      const printJob = await reprintOrderReceipt(db, actor, id, Boolean(body.simulatePrinterFailure));
      return NextResponse.json({ printJob });
    }

    if (action === 'confirm_print') {
      confirmManualPrint(db, actor.branchId, String(body.printJobId || ''));
      return NextResponse.json({ ok: true });
    }

    if (action === 'void') {
      const parsed = voidOrderSchema.parse(body);
      return NextResponse.json(voidOrder(db, actor, id, parsed));
    }

    if (action === 'refund') {
      const parsed = refundOrderSchema.parse(body);
      return NextResponse.json(refundOrder(db, actor, id, parsed));
    }

    if (action === 'add_items') {
      const parsed = addOrderItemsSchema.parse(body);
      return NextResponse.json(addItemsToOrder(db, actor, id, parsed));
    }

    if (action === 'split') {
      const itemIds = Array.isArray(body.itemIds) ? body.itemIds.map(String) : [];
      return NextResponse.json(splitOrderItemsToNewBill(db, actor, id, itemIds));
    }

    return NextResponse.json({ error: `Unsupported action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
