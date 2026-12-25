import type { NestApplication } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { BadRequestException, ValidationPipe } from '@nestjs/common';
import request from 'supertest';

import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { AIDraftsController } from './ai-drafts.controller';
import { QuestionDrafterService } from './question-drafter.service';

function makePipe() {
  return new ValidationPipe({
    whitelist: true,
    forbidNonWhitelisted: true,
    transform: true,
    exceptionFactory: (errors) => {
      const first = errors[0];
      const message = first?.constraints
        ? Object.values(first.constraints)[0]
        : 'Validation failed';
      return new BadRequestException(message);
    },
  });
}

/** Reads the ValidationPipe error message from a 400 response body. */
function errorMessage(res: { body: unknown }): string {
  return (res.body as { message?: string })?.message ?? '';
}

describe('AIDraftsController — limit (GET /ai/drafts)', () => {
  let app: NestApplication;
  let server: Parameters<typeof request>[0];
  let mockDrafter: { queryDrafts: jest.Mock };

  beforeEach(async () => {
    mockDrafter = { queryDrafts: jest.fn().mockResolvedValue([]) };

    const moduleRef = await Test.createTestingModule({
      controllers: [AIDraftsController],
      providers: [{ provide: QuestionDrafterService, useValue: mockDrafter }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: jest.fn(() => true) })
      .overrideGuard(RolesGuard)
      .useValue({ canActivate: jest.fn(() => true) })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(makePipe());
    await app.init();
    server = app.getHttpServer() as Parameters<typeof request>[0];
  });

  afterEach(async () => {
    await app.close();
  });

  it('H1 GET /ai/drafts?limit=20 -> 200, queryDrafts called with (undefined, 20)', async () => {
    await request(server)
      .get('/ai/drafts?limit=20')
      .expect(200)
      .expect((res) => {
        expect(res.body).toEqual([]);
      });

    expect(mockDrafter.queryDrafts).toHaveBeenCalledTimes(1);
    expect(mockDrafter.queryDrafts).toHaveBeenCalledWith(undefined, 20);
  });

  it('H2 GET /ai/drafts -> 200, queryDrafts called with (undefined, 20) [default]', async () => {
    await request(server).get('/ai/drafts').expect(200);

    expect(mockDrafter.queryDrafts).toHaveBeenCalledTimes(1);
    expect(mockDrafter.queryDrafts).toHaveBeenCalledWith(undefined, 20);
  });

  it('H3 GET /ai/drafts?limit=0 -> 400 "limit must not be less than 1"', async () => {
    const res = await request(server).get('/ai/drafts?limit=0').expect(400);
    expect(errorMessage(res)).toBe('limit must not be less than 1');
    expect(mockDrafter.queryDrafts).not.toHaveBeenCalled();
  });

  it('H4 GET /ai/drafts?limit=51 -> 400 "limit must not be greater than 50"', async () => {
    const res = await request(server).get('/ai/drafts?limit=51').expect(400);
    expect(errorMessage(res)).toBe('limit must not be greater than 50');
    expect(mockDrafter.queryDrafts).not.toHaveBeenCalled();
  });

  it('H5 GET /ai/drafts?status=draft -> 200, queryDrafts called with ("draft", 20)', async () => {
    await request(server).get('/ai/drafts?status=draft').expect(200);

    expect(mockDrafter.queryDrafts).toHaveBeenCalledTimes(1);
    expect(mockDrafter.queryDrafts).toHaveBeenCalledWith('draft', 20);
  });

  it('H6 GET /ai/drafts?status=foo -> 400', async () => {
    await request(server).get('/ai/drafts?status=foo').expect(400);
    expect(mockDrafter.queryDrafts).not.toHaveBeenCalled();
  });

  // 'abc' -> NaN fails isInt AND min AND max together. The shared
  // exceptionFactory reports Object.values(constraints)[0], whose key order
  // follows decorator evaluation order — so the exact text is order-dependent
  // (today: the max message). Pin the field, not the wording; the precise
  // 'isInt' rejection is asserted at the DTO layer (query.dto.spec D8).
  it('H7 GET /ai/drafts?limit=abc -> 400 with a limit-field message', async () => {
    const res = await request(server).get('/ai/drafts?limit=abc').expect(400);
    expect(errorMessage(res)).toMatch(/^limit must/);
    expect(mockDrafter.queryDrafts).not.toHaveBeenCalled();
  });

  it('H8 GET /ai/drafts?foo=1 -> 400 (forbidNonWhitelisted)', async () => {
    await request(server).get('/ai/drafts?foo=1').expect(400);
    expect(mockDrafter.queryDrafts).not.toHaveBeenCalled();
  });
});
