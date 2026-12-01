import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import {
  getActiveCashShift,
  getBranchSettings,
  getMenuCatalog,
  listBranchOrders,
  listStaffAndCustomers,
  listTables,
} from '@momento/core';
import { getSyncSummary } from '@momento/sync';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'pos:order');
    const staffCust = listStaffAndCustomers(db, actor.organizationId, actor.branchId);
    return NextResponse.json({
      settings: getBranchSettings(db, actor.branchId),
      menu: getMenuCatalog(db, actor.branchId),
      orders: listBranchOrders(db, actor.branchId),
      tables: listTables(db, actor.branchId),
      customers: staffCust.customers,
      activeShift: getActiveCashShift(db, actor.branchId),
      sync: getSyncSummary(db, actor.branchId),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
