import { NextRequest, NextResponse } from 'next/server';
import { handleApiError, requireApiAuth } from '@/lib/server/api-context';
import { exportOwnerReportCsv, generateOwnerFinancialReport } from '@momento/reporting';

export async function GET(req: NextRequest) {
  try {
    const { db, actor } = requireApiAuth(req, 'reports:owner_financial');
    const fromIso =
      req.nextUrl.searchParams.get('from') || new Date(Date.now() - 30 * 86400_000).toISOString();
    const toIso =
      req.nextUrl.searchParams.get('to') || new Date(Date.now() + 86400_000).toISOString();
    const format = req.nextUrl.searchParams.get('format');

    const report = generateOwnerFinancialReport(db, actor.branchId, fromIso, toIso);
    if (format === 'csv') {
      const csv = exportOwnerReportCsv(report);
      return new NextResponse(csv, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="momento-owner-report.csv"`,
        },
      });
    }

    return NextResponse.json(report);
  } catch (err) {
    return handleApiError(err);
  }
}
