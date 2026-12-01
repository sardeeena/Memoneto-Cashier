import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { createOrder, listBranchOrders } from '@momento/core';
import { createOrderSchema } from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'pos:order');
    const status = req.nextUrl.searchParams.get('status') || undefined;
    return NextResponse.json({ orders: listBranchOrders(db, actor.branchId, status) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'pos:order');
    const body = await req.json();
    const parsed = createOrderSchema.parse(body);
    const details = createOrder(db, actor, parsed);
    return NextResponse.json(details, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
