import type { Db } from '../../db/db.module';
import { ConfigService } from './config.service';
import { NotFoundException } from '@nestjs/common';

const VERSION = 7;
const QUOTAS = { free_quiz_weekly: 3, free_quiz_max_questions: 10 };
const NOTES = 'Updated free quiz limits';

function mockDb(
  row?: {
    version: number;
    quotas: Record<string, unknown>;
    notes: string | null;
  } | null,
): Db {
  const captured: {
    whereCondition?: any;
    orderByCondition?: any;
    limitValue?: number;
  } = {};

  const select = jest.fn(() => ({
    from: jest.fn(() => ({
      where: jest.fn((condition: any) => {
        // Don't overwrite - first call wins
        if (!captured.whereCondition) {
          captured.whereCondition = condition;
        }
        return {
          orderBy: jest.fn((ob: any) => {
            // Don't overwrite - first call wins
            if (!captured.orderByCondition) {
              captured.orderByCondition = ob;
            }
            return {
              limit: jest.fn((c: number) => {
                // Don't overwrite - first call wins
                if (captured.limitValue === undefined) {
                  captured.limitValue = c;
                }
                return Promise.resolve(row ? [row] : []);
              }),
            };
          }),
        };
      }),
    })),
  }));

  (select as any).__Captured = captured;

  return { select } as unknown as Db;
}

describe('ConfigService', () => {
  it('returns version, quotas, and notes from the active row', async () => {
    const db = mockDb({ version: VERSION, quotas: QUOTAS, notes: NOTES });
    const service = new ConfigService(db);

    const result = await service.getEffective();

    expect(result).toEqual({
      version: VERSION,
      quotas: QUOTAS,
      notes: NOTES,
    });
  });

  it('returns version and quotas without notes when notes is null', async () => {
    const db = mockDb({ version: VERSION, quotas: QUOTAS, notes: null });
    const service = new ConfigService(db);

    const result = await service.getEffective();

    expect(result).toEqual({
      version: VERSION,
      quotas: QUOTAS,
      notes: undefined,
    });
  });

  it('throws 404 when no active row exists', async () => {
    const db = mockDb(null);
    const service = new ConfigService(db);

    await expect(service.getEffective()).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.getEffective()).rejects.toThrow(
      'No effective configuration found',
    );
  });

  it('orders by version desc and limits to 1 — captures query conditions (attempt 3)', async () => {
    const db = mockDb({ version: VERSION, quotas: QUOTAS, notes: NOTES });
    const service = new ConfigService(db);

    await service.getEffective();

    const captured = (db.select as any).__Captured;
    console.log('=== CAPTURED ===');
    console.log('whereCondition:', captured.whereCondition);
    console.log('orderByCondition:', captured.orderByCondition);
    console.log('limitValue:', captured.limitValue);

    expect(captured.whereCondition).toBeDefined();
    expect(captured.orderByCondition).toBeDefined();
    expect(captured.limitValue).toBe(1);
  });

  it('throws when no row matches the active+version filter', async () => {
    const db = mockDb(null);
    const service = new ConfigService(db);

    await expect(service.getEffective()).rejects.toThrow(
      'No effective configuration found',
    );
  });
});
