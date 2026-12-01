import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  closeCashShift,
  getActiveCashShift,
  listCashShifts,
  openCashShift,
  recordCashMovement,
} from '@momento/core';
import { cashMovementSchema, closeShiftSchema, openShiftSchema } from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'cash:shift');
    return NextResponse.json({
      activeShift: getActiveCashShift(db, actor.branchId),
      history: listCashShifts(db, actor.branchId),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'cash:shift');
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'open') {
      const parsed = openShiftSchema.parse(body);
      return NextResponse.json(openCashShift(db, actor, parsed), { status: 201 });
    }
    if (action === 'movement') {
      const parsed = cashMovementSchema.parse(body);
      return NextResponse.json(recordCashMovement(db, actor, parsed));
    }
    if (action === 'close') {
      const parsed = closeShiftSchema.parse(body);
      return NextResponse.json(closeCashShift(db, actor, parsed));
    }

    return NextResponse.json({ error: `Unsupported cash action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
