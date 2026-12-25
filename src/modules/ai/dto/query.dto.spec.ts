import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { QueryDraftsDto } from './query.dto';

async function validateDto(raw: object): Promise<{
  errors: { property: string; constraints: Record<string, string> }[];
  instance: QueryDraftsDto;
}> {
  const instance = plainToInstance(QueryDraftsDto, raw);
  const errors = await validate(instance);
  return {
    errors: errors as {
      property: string;
      constraints: Record<string, string>;
    }[],
    instance,
  };
}

describe('QueryDraftsDto — limit coercion + range', () => {
  it('D1 plainToInstance(QueryDraftsDto, { limit: "20" }) -> no errors, limit is number 20', async () => {
    const { errors, instance } = await validateDto({ limit: '20' });
    expect(errors).toEqual([]);
    expect(typeof instance.limit).toBe('number');
    expect(instance.limit).toBe(20);
  });

  it('D2 {} -> no errors, limit undefined', async () => {
    const { errors, instance } = await validateDto({});
    expect(errors).toEqual([]);
    expect(instance.limit).toBeUndefined();
  });

  it('D3 { limit: "1" } -> no errors, limit === 1', async () => {
    const { errors, instance } = await validateDto({ limit: '1' });
    expect(errors).toEqual([]);
    expect(instance.limit).toBe(1);
  });

  it('D4 { limit: "50" } -> no errors, limit === 50', async () => {
    const { errors, instance } = await validateDto({ limit: '50' });
    expect(errors).toEqual([]);
    expect(instance.limit).toBe(50);
  });

  it('D5 { limit: "0" } -> errors on limit with a min constraint', async () => {
    const { errors } = await validateDto({ limit: '0' });
    expect(errors.length).toBeGreaterThan(0);
    const limitErrors = errors.filter((e) => e.property === 'limit');
    expect(limitErrors.length).toBeGreaterThan(0);
    expect(Object.keys(limitErrors[0].constraints)).toContain('min');
  });

  it('D6 { limit: "-5" } -> errors on limit with a min constraint', async () => {
    const { errors } = await validateDto({ limit: '-5' });
    expect(errors.length).toBeGreaterThan(0);
    const limitErrors = errors.filter((e) => e.property === 'limit');
    expect(limitErrors.length).toBeGreaterThan(0);
    expect(Object.keys(limitErrors[0].constraints)).toContain('min');
  });

  it('D7 { limit: "51" } -> errors on limit with a max constraint', async () => {
    const { errors } = await validateDto({ limit: '51' });
    expect(errors.length).toBeGreaterThan(0);
    const limitErrors = errors.filter((e) => e.property === 'limit');
    expect(limitErrors.length).toBeGreaterThan(0);
    expect(Object.keys(limitErrors[0].constraints)).toContain('max');
  });

  it('D8 { limit: "abc" } -> errors with the isInt constraint', async () => {
    const { errors } = await validateDto({ limit: 'abc' });
    expect(errors.length).toBeGreaterThan(0);
    const limitErrors = errors.filter((e) => e.property === 'limit');
    expect(limitErrors.length).toBeGreaterThan(0);
    // The integer validator itself must fire on non-numeric input (as a SET:
    // min/max also fail on NaN, and their key order is not asserted here).
    expect(Object.keys(limitErrors[0].constraints)).toContain('isInt');
  });

  it('D9 { limit: "20.5" } -> errors', async () => {
    const { errors } = await validateDto({ limit: '20.5' });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('D10 { status: "draft" } -> no errors, status draft', async () => {
    const { errors, instance } = await validateDto({ status: 'draft' });
    expect(errors).toEqual([]);
    expect(instance.status).toBe('draft');
  });

  it('D11 { status: "foo" } -> errors', async () => {
    const { errors } = await validateDto({ status: 'foo' });
    expect(errors.length).toBeGreaterThan(0);
  });

  it('D12 { limit: "20", status: "draft" } -> no errors, limit number 20, status draft', async () => {
    const { errors, instance } = await validateDto({
      limit: '20',
      status: 'draft',
    });
    expect(errors).toEqual([]);
    expect(typeof instance.limit).toBe('number');
    expect(instance.limit).toBe(20);
    expect(instance.status).toBe('draft');
  });
});
