import { NextRequest, NextResponse } from 'next/server';
import { getMomentoDb, handleApiError } from '@/lib/server/api-context';
import { revokeSessionToken } from '@momento/auth';

export async function POST(req: NextRequest) {
  try {
    const db = getMomentoDb();
    const authHeader = req.headers.get('authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (token) revokeSessionToken(db, token);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
