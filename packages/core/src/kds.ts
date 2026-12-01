import type { SqliteDatabase } from '@momento/database';
import type { AuthEmployee, TicketStatus } from '@momento/domain';
import { enqueueOutboxEvent } from '@momento/sync';

export function listPreparationTickets(db: SqliteDatabase, branchId: string, station?: string) {
  const where = station && station !== 'all' ? 'AND station = ?' : '';
  const args = station && station !== 'all' ? [branchId, station] : [branchId];
  return db
    .prepare(
      `SELECT * FROM preparation_tickets
       WHERE branch_id = ? ${where}
       ORDER BY CASE status WHEN 'new' THEN 1 WHEN 'preparing' THEN 2 WHEN 'ready' THEN 3 ELSE 4 END, created_at ASC
       LIMIT 100`
    )
    .all(...args);
}

export function advanceTicketStatus(
  db: SqliteDatabase,
  actor: AuthEmployee,
  ticketId: string,
  nextStatus: TicketStatus
) {
  const now = new Date().toISOString();
  const ticket = db
    .prepare('SELECT id, order_id, status FROM preparation_tickets WHERE id = ? AND branch_id = ?')
    .get(ticketId, actor.branchId) as { id: string; order_id: string; status: TicketStatus } | undefined;

  if (!ticket) throw new Error('Preparation ticket not found');

  const col =
    nextStatus === 'preparing'
      ? 'started_at'
      : nextStatus === 'ready'
      ? 'ready_at'
      : nextStatus === 'delivered'
      ? 'delivered_at'
      : null;

  if (col) {
    db.prepare(`UPDATE preparation_tickets SET status = ?, ${col} = ? WHERE id = ?`).run(nextStatus, now, ticketId);
  } else {
    db.prepare(`UPDATE preparation_tickets SET status = ? WHERE id = ?`).run(nextStatus, ticketId);
  }

  enqueueOutboxEvent(db, {
    idempotencyKey: `ticket-${ticketId}-${nextStatus}-${now}`,
    organizationId: actor.organizationId,
    branchId: actor.branchId,
    aggregateType: 'preparation_ticket',
    aggregateId: ticketId,
    eventType: `ticket.${nextStatus}`,
    payload: { ticketId, orderId: ticket.order_id, status: nextStatus },
  });

  return listPreparationTickets(db, actor.branchId);
}
