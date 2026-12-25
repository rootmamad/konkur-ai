import { NotFoundException } from '@nestjs/common';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type { Db } from '../../db/db.module';
import { supportTicket } from '../../db/schema/support-ticket';
import { SupportService } from './support.service';

const TICKET_ID = '0b6a2d3c-1e4f-4a5b-8c6d-7e8f9a0b1c2d';

const dialect = new PgDialect();

type Row = Record<string, unknown>;

interface MakeDbOptions {
  /** Row yielded by INSERT ... RETURNING. */
  insertRows?: Row[];
  /** Rows yielded by the admin list query (the chain WITH orderBy). */
  listRows?: Row[];
  /** Row yielded by the single-ticket detail query (the chain WITHOUT orderBy). */
  detailRows?: Row[];
  /** Row yielded by UPDATE ... RETURNING for resolve (empty = unknown id). */
  resolveRows?: Row[];
  /** Row yielded by UPDATE ... RETURNING for reply (empty = unknown id). */
  replyRows?: Row[];
}

/**
 * Minimal Drizzle fake: captures what the service actually asked the
 * database to do (table, values, guard SQL, order, limit) instead of
 * asserting on Drizzle internals.
 */
function makeDb(options: MakeDbOptions = {}) {
  const insertCalls: { table: unknown; values: Row }[] = [];
  const updateCalls: { table: unknown; values: Row }[] = [];
  const conditions: { table: unknown; condition: SQL }[] = [];
  const listChain: {
    fromTable?: unknown;
    orderBy: SQL[];
    limit?: number;
  } = { orderBy: [] };

  const db = {
    insert: (table: unknown) => ({
      values: (values: Row) => {
        insertCalls.push({ table, values });
        return { returning: () => Promise.resolve(options.insertRows ?? []) };
      },
    }),
    select: () => {
      let table: unknown = null;
      const chain = {
        from: (t: unknown) => {
          table = t;
          listChain.fromTable = t;
          return chain;
        },
        where: (condition: SQL | undefined) => {
          // Mirrors Drizzle: `.where(undefined)` emits no SQL condition.
          if (condition !== undefined) {
            conditions.push({ table, condition });
          }
          return chain;
        },
        orderBy: (...orderBy: SQL[]) => {
          listChain.orderBy = orderBy;
          return chain;
        },
        limit: (limit: number) => {
          listChain.limit = limit;
          // List queries always orderBy (newest first); the detail query does
          // not — that is how the fake tells the two shapes apart.
          const rows =
            listChain.orderBy.length > 0
              ? (options.listRows ?? [])
              : (options.detailRows ?? []);
          return Promise.resolve(rows);
        },
      };
      return chain;
    },
    update: (table: unknown) => ({
      set: (values: Row) => {
        updateCalls.push({ table, values });
        return {
          where: (condition: SQL) => {
            conditions.push({ table, condition });
            return {
              returning: () =>
                Promise.resolve(options.replyRows ?? options.resolveRows ?? []),
            };
          },
        };
      },
    }),
  } as unknown as Db;

  return { db, log: { insertCalls, updateCalls, conditions, listChain } };
}

function build(options: MakeDbOptions = {}) {
  const { db, log } = makeDb(options);
  return { service: new SupportService(db), log };
}

describe('SupportService.createTicket', () => {
  it('persists the submission and returns the new id', async () => {
    const { service, log } = build({ insertRows: [{ id: TICKET_ID }] });

    const created = await service.createTicket({
      name: 'مریم احمدی',
      contact: 'maryam@example.com',
      message: 'نمره‌ی آزمون ثبت نشده است.',
    });

    expect(created).toEqual({ id: TICKET_ID });
    expect(log.insertCalls).toHaveLength(1);
    expect(log.insertCalls[0].table).toBe(supportTicket);
    expect(log.insertCalls[0].values).toEqual({
      name: 'مریم احمدی',
      contact: 'maryam@example.com',
      message: 'نمره‌ی آزمون ثبت نشده است.',
    });
  });

  it("leaves status to the column default instead of writing 'open' itself", async () => {
    const { service, log } = build({ insertRows: [{ id: TICKET_ID }] });

    await service.createTicket({
      name: 'علی',
      contact: '09123456789',
      message: 'سلام',
    });

    expect(log.insertCalls[0].values).not.toHaveProperty('status');
  });
});

describe('SupportService.listTickets', () => {
  it('reads every ticket newest-first with the default page size', async () => {
    const rows = [{ id: TICKET_ID, status: 'open' }];
    const { service, log } = build({ listRows: rows });

    const tickets = await service.listTickets();

    expect(tickets).toEqual(rows);
    expect(log.listChain.fromTable).toBe(supportTicket);
    expect(log.listChain.limit).toBe(20);
    const { sql: text } = dialect.sqlToQuery(log.listChain.orderBy[0]);
    expect(text).toContain('"support_ticket"."created_at" desc');
  });

  it('is caller-independent: the query is not scoped to any student', async () => {
    const { service, log } = build({ listRows: [] });

    await service.listTickets();

    // No WHERE clause at all — a shared admin inbox, not per-user data.
    expect(log.conditions).toHaveLength(0);
    const { sql: text } = dialect.sqlToQuery(log.listChain.orderBy[0]);
    expect(text).not.toContain('student_id');
  });

  it('honours a requested page size', async () => {
    const { service, log } = build({ listRows: [] });

    await service.listTickets(5);

    expect(log.listChain.limit).toBe(5);
  });

  it('clamps oversized pages to the hard maximum', async () => {
    const { service, log } = build({ listRows: [] });

    await service.listTickets(100_000);

    expect(log.listChain.limit).toBe(100);
  });
});

describe('SupportService.resolveTicket', () => {
  it("sets status to 'resolved' for that exact ticket and returns it", async () => {
    const resolved = { id: TICKET_ID, status: 'resolved' };
    const { service, log } = build({ resolveRows: [resolved] });

    const ticket = await service.resolveTicket(TICKET_ID);

    expect(ticket).toEqual(resolved);
    expect(log.updateCalls[0].table).toBe(supportTicket);
    expect(log.updateCalls[0].values).toEqual({ status: 'resolved' });
    const { sql: text, params } = dialect.sqlToQuery(
      log.conditions[0].condition,
    );
    expect(text).toContain('"support_ticket"."id" =');
    expect(params).toEqual([TICKET_ID]);
  });

  it('throws 404 when the id matches no ticket', async () => {
    const { service } = build({ resolveRows: [] });

    await expect(service.resolveTicket(TICKET_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('SupportService.getTicket', () => {
  it('returns the single ticket by its exact id', async () => {
    const ticket = { id: TICKET_ID, status: 'open' };
    const { service, log } = build({ detailRows: [ticket] });

    const result = await service.getTicket(TICKET_ID);

    expect(result).toEqual(ticket);
    expect(log.listChain.fromTable).toBe(supportTicket);
    expect(log.listChain.limit).toBe(1);
    const { sql: text, params } = dialect.sqlToQuery(
      log.conditions[0].condition,
    );
    expect(text).toContain('"support_ticket"."id" =');
    expect(params).toEqual([TICKET_ID]);
  });

  it('throws 404 when the id matches no ticket', async () => {
    const { service } = build({ detailRows: [] });

    await expect(service.getTicket(TICKET_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('SupportService.listTickets with a status filter', () => {
  it("narrows the inbox to 'open' tickets", async () => {
    const rows = [{ id: TICKET_ID, status: 'open' }];
    const { service, log } = build({ listRows: rows });

    const tickets = await service.listTickets(undefined, 'open');

    expect(tickets).toEqual(rows);
    expect(log.listChain.limit).toBe(20);
    const { sql: text, params } = dialect.sqlToQuery(
      log.conditions[0].condition,
    );
    expect(text).toContain('"support_ticket"."status" =');
    expect(params).toEqual(['open']);
  });

  it("narrows the inbox to 'resolved' tickets", async () => {
    const rows = [{ id: TICKET_ID, status: 'resolved' }];
    const { service, log } = build({ listRows: rows });

    const tickets = await service.listTickets(undefined, 'resolved');

    expect(tickets).toEqual(rows);
    const { sql: text, params } = dialect.sqlToQuery(
      log.conditions[0].condition,
    );
    expect(text).toContain('"support_ticket"."status" =');
    expect(params).toEqual(['resolved']);
  });

  it('still newest-first and bounded when a status narrows the page', async () => {
    const rows = [{ id: TICKET_ID, status: 'open' }];
    const { service, log } = build({ listRows: rows });

    await service.listTickets(5, 'open');

    expect(log.listChain.limit).toBe(5);
    const { sql: text } = dialect.sqlToQuery(log.listChain.orderBy[0]);
    expect(text).toContain('"support_ticket"."created_at" desc');
  });
});

describe('SupportService.replyTicket', () => {
  it('writes reply, server repliedAt and repliedBy, and returns it', async () => {
    const updated = {
      id: TICKET_ID,
      status: 'open',
      reply: 'مشکل بررسی شد، به‌زودی حل می‌شود.',
      repliedAt: new Date(),
      repliedBy: 'admin',
    };
    const { service, log } = build({ replyRows: [updated] });

    const ticket = await service.replyTicket(TICKET_ID, {
      reply: 'مشکل بررسی شد، به‌زودی حل می‌شود.',
      repliedBy: 'admin',
    });

    expect(ticket).toEqual(updated);
    expect(log.updateCalls).toHaveLength(1);
    expect(log.updateCalls[0].table).toBe(supportTicket);
    expect(log.updateCalls[0].values.reply).toBe(
      'مشکل بررسی شد، به‌زودی حل می‌شود.',
    );
    expect(log.updateCalls[0].values.repliedBy).toBe('admin');
    // Server clock is authoritative, not a client-supplied timestamp.
    expect(log.updateCalls[0].values.repliedAt).toBeInstanceOf(Date);
    // A reply never flips the status — resolution stays a separate step.
    expect(log.updateCalls[0].values).not.toHaveProperty('status');
    const { sql: text, params } = dialect.sqlToQuery(
      log.conditions[0].condition,
    );
    expect(text).toContain('"support_ticket"."id" =');
    expect(params).toEqual([TICKET_ID]);
  });

  it('throws 404 when the id matches no ticket', async () => {
    const { service } = build({ replyRows: [] });

    await expect(
      service.replyTicket(TICKET_ID, { reply: 'x', repliedBy: 'admin' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
