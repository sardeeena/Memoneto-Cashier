import { NextResponse } from 'next/server';
import { getMomentoDb, handleApiError } from '@/lib/server/api-context';
import { isSystemInitialized } from '@momento/auth';

export async function GET() {
  try {
    const db = getMomentoDb();
    return NextResponse.json({
      status: 'ok',
      service: 'momento-web-api',
      initialized: isSystemInitialized(db),
      timezone: 'Africa/Cairo',
      currency: 'EGP',
      timestamp: new Date().toISOString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
