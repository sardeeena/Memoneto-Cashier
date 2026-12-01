import { NextRequest, NextResponse } from 'next/server';
import { getMomentoDb, handleApiError } from '@/lib/server/api-context';
import { bootstrapOwnerAccount } from '@momento/auth';
import { initialSetupSchema } from '@momento/validation';

export async function POST(req: NextRequest) {
  try {
    const db = getMomentoDb();
    const body = await req.json();
    const parsed = initialSetupSchema.parse(body);
    const result = bootstrapOwnerAccount(db, parsed);
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
