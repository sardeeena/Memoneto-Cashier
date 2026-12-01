import { NextRequest, NextResponse } from 'next/server';
import { getMomentoDb, handleApiError } from '@/lib/server/api-context';
import { registerLanDevice } from '@momento/auth';
import { registerDeviceSchema } from '@momento/validation';
import { isClientIpAllowed, isLoopbackIp, normalizeIp, resolveServerNetworkConfig } from '@/apps/local-server/src/network';

export async function POST(req: NextRequest) {
  try {
    const clientIp = normalizeIp(req.headers.get('x-forwarded-for')?.split(',')[0] || '127.0.0.1');
    const netCfg = resolveServerNetworkConfig();
    if (!isClientIpAllowed(clientIp, netCfg.mode === 'localhost' ? 'lan' : netCfg.mode, netCfg.allowedSubnets)) {
      return NextResponse.json({ error: 'UNTRUSTED_NETWORK_SUBNET' }, { status: 403 });
    }
    const db = getMomentoDb();
    const body = await req.json();
    const parsed = registerDeviceSchema.parse(body);
    const res = registerLanDevice(db, {
      ...parsed,
      ipAddress: clientIp,
      autoApprove: isLoopbackIp(clientIp),
    });
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
