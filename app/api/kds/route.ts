import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { advanceTicketStatus, listPreparationTickets, printKitchenTicketForOrder } from '@momento/core';
import type { TicketStatus } from '@momento/domain';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'kds:operate');
    const station = req.nextUrl.searchParams.get('station') || undefined;
    return NextResponse.json({ tickets: listPreparationTickets(db, actor.branchId, station) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'kds:operate');
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || 'status');
    const ticketId = String(body.ticketId || '');

    if (action === 'print') {
      const printJob = await printKitchenTicketForOrder(db, actor, ticketId, Boolean(body.isReprint));
      return NextResponse.json({ printJob });
    }

    const tickets = advanceTicketStatus(db, actor, ticketId, String(body.status) as TicketStatus);
    return NextResponse.json({ tickets });
  } catch (err) {
    return handleApiError(err);
  }
}
