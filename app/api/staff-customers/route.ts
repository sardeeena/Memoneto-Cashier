import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  clockAttendance,
  createCustomer,
  createEmployee,
  deleteSampleCustomer,
  listStaffAndCustomers,
  toggleEmployeeActive,
} from '@momento/core';
import { createCustomerSchema, createEmployeeSchema } from '@momento/validation';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'customers:manage');
    return NextResponse.json(listStaffAndCustomers(db, actor.organizationId, actor.branchId));
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'attendance') {
      const { db, actor } = requireApiAuth(req, 'pos:order');
      return NextResponse.json(
        clockAttendance(db, actor, body.clockAction === 'out' ? 'out' : 'in', Number(body.overtimeMinutes || 0))
      );
    }

    if (action === 'create_customer') {
      const { db, actor } = requireApiAuth(req, 'customers:manage');
      const parsed = createCustomerSchema.parse(body);
      return NextResponse.json(createCustomer(db, actor, parsed), { status: 201 });
    }

    if (action === 'delete_sample_customer') {
      const { db, actor } = requireApiAuth(req, 'customers:manage');
      return NextResponse.json(deleteSampleCustomer(db, actor, String(body.customerId || '')));
    }

    const { db, actor } = requireApiAuth(req, 'staff:manage');

    if (action === 'create_employee') {
      const parsed = createEmployeeSchema.parse(body);
      return NextResponse.json(createEmployee(db, actor, parsed), { status: 201 });
    }
    if (action === 'toggle_employee') {
      return NextResponse.json(toggleEmployeeActive(db, actor, String(body.employeeId), Boolean(body.isActive)));
    }

    return NextResponse.json({ error: `Unsupported staff/customer action: ${action}` }, { status: 400 });
  } catch (err) {
    return handleApiError(err);
  }
}
