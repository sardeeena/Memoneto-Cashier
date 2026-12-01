import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  createPurchaseInvoice,
  createSupplier,
  listPurchasingState,
  receivePurchaseInvoiceStock,
  recordSupplierPayment,
  recordSupplierReturn,
} from '@momento/core';
import {
  createPurchaseInvoiceSchema,
  createSupplierSchema,
  supplierPaymentSchema,
  supplierReturnSchema,
} from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'purchasing:manage');
    return NextResponse.json(listPurchasingState(db, actor.branchId));
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'purchasing:manage');
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'create_supplier') {
      const parsed = createSupplierSchema.parse(body);
      return NextResponse.json(createSupplier(db, actor, parsed), { status: 201 });
    }
    if (action === 'create_invoice') {
      const parsed = createPurchaseInvoiceSchema.parse(body);
      return NextResponse.json(createPurchaseInvoice(db, actor, parsed), { status: 201 });
    }
    if (action === 'receive_invoice') {
      return NextResponse.json(receivePurchaseInvoiceStock(db, actor, String(body.invoiceId)));
    }
    if (action === 'pay_supplier') {
      const parsed = supplierPaymentSchema.parse(body);
      return NextResponse.json(recordSupplierPayment(db, actor, parsed));
    }
    if (action === 'supplier_return') {
      const parsed = supplierReturnSchema.parse(body);
      return NextResponse.json(recordSupplierReturn(db, actor, parsed));
    }

    return NextResponse.json({ error: `Unsupported purchasing action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
