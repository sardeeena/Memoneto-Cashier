import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  createTable,
  listTables,
  mergeTableOrders,
  transferTableOrder,
  updateTableAssignment,
} from '@momento/core';
import { createTableSchema } from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'tables:manage');
    return NextResponse.json({ tables: listTables(db, actor.branchId) });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'tables:manage');
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || 'create');

    if (action === 'create') {
      const parsed = createTableSchema.parse(body);
      createTable(db, actor, parsed);
      return NextResponse.json({ tables: listTables(db, actor.branchId) }, { status: 201 });
    }
    if (action === 'assign') {
      const tables = updateTableAssignment(db, actor, String(body.tableId), {
        status: body.status ? String(body.status) : undefined,
        assignedWaiterId: body.assignedWaiterId === null ? null : body.assignedWaiterId ? String(body.assignedWaiterId) : undefined,
      });
      return NextResponse.json({ tables });
    }
    if (action === 'transfer') {
      const tables = transferTableOrder(db, actor, String(body.fromTableId), String(body.toTableId));
      return NextResponse.json({ tables });
    }
    if (action === 'merge') {
      const tables = mergeTableOrders(db, actor, String(body.sourceTableId), String(body.targetTableId));
      return NextResponse.json({ tables });
    }

    return NextResponse.json({ error: `Unsupported table action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
