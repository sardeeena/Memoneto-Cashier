import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { getBranchSettings } from '@momento/core';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req);
    const settings = getBranchSettings(db, actor.branchId);
    return NextResponse.json({ employee: actor, settings });
  } catch (err) {
    return handleApiError(err);
  }
}
