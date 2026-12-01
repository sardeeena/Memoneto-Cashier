import { NextRequest, NextResponse } from 'next/server';
import { getMomentoDb, handleApiError } from '@/lib/server/api-context';
import { authenticateEmployee, checkRateLimit } from '@momento/auth';
import { loginSchema } from '@momento/validation';

export async function POST(req: NextRequest) {
  try {
    const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1';
    const rl = checkRateLimit(`login:${ip}`, 30, 60_000);
    if (!rl.allowed) {
      return NextResponse.json(
        { error: `Too many login attempts. Retry in ${rl.retryAfterSec}s.` },
        { status: 429 }
      );
    }
    const db = getMomentoDb();
    const body = await req.json();
    const parsed = loginSchema.parse(body);
    const deviceToken = req.headers.get('x-momento-device-token') || undefined;
    const isLoopback = ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === 'local';
    const result = authenticateEmployee(db, {
      ...parsed,
      deviceToken,
      ipAddress: ip,
      isLoopback,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof Error && (err.message === 'INVALID_CREDENTIALS' || err.message === 'ACCOUNT_DISABLED' || err.message === 'ACCOUNT_LOCKED')) {
      return NextResponse.json({ error: err.message }, { status: 401 });
    }
    return handleApiError(err);
  }
}
