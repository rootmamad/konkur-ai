import type { ExecutionContext } from '@nestjs/common';
import {
  BadRequestException,
  ForbiddenException,
  RequestMethod,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerGuard } from '@nestjs/throttler';

import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { ROLES_KEY } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UserRole } from '../users/enums/user-role.enum';
import { SupportController } from './support.controller';
import type { SupportService } from './support.service';

const TICKET_ID = '0b6a2d3c-1e4f-4a5b-8c6d-7e8f9a0b1c2d';

function makeContext(user: Partial<AuthenticatedUser>): ExecutionContext {
  return {
    getHandler: () => 'list',
    getClass: () => SupportController,
    switchToHttp: () => ({
      getRequest: () => ({ user }),
    }),
  } as unknown as ExecutionContext;
}

/** @UseGuards/@Roles/@Get metadata lives on the method function itself. */
function methodMetadata(method: string, key: string): unknown {
  const handler = Object.getOwnPropertyDescriptor(
    SupportController.prototype,
    method,
  )?.value as object | undefined;
  return handler ? Reflect.getMetadata(key, handler) : undefined;
}

function methodPath(method: string): string {
  return methodMetadata(method, 'path') as string;
}

function guardNames(method: string): string[] {
  const guards = methodMetadata(method, '__guards__') as
    Array<{ name: string }> | undefined;
  return (guards ?? []).map((g) => g.name);
}

function build() {
  const createTicket = jest
    .fn<Promise<{ id: string }>, [unknown]>()
    .mockResolvedValue({ id: TICKET_ID });
  const listTickets = jest
    .fn<
      Promise<unknown[]>,
      [number | undefined, 'open' | 'resolved' | undefined]
    >()
    .mockResolvedValue([]);
  const getTicket = jest
    .fn<Promise<unknown>, [string]>()
    .mockResolvedValue({ id: TICKET_ID, status: 'open' });
  const replyTicket = jest
    .fn<Promise<unknown>, [string, unknown]>()
    .mockResolvedValue({
      id: TICKET_ID,
      status: 'open',
      reply: 'پاسخ ادمین',
      repliedBy: 'admin',
    });
  const resolveTicket = jest
    .fn<Promise<unknown>, [string]>()
    .mockResolvedValue({ id: TICKET_ID, status: 'resolved' });
  const controller = new SupportController({
    createTicket,
    listTickets,
    getTicket,
    replyTicket,
    resolveTicket,
  } as unknown as SupportService);
  return {
    controller,
    createTicket,
    listTickets,
    getTicket,
    replyTicket,
    resolveTicket,
  };
}

describe('SupportController — public submission', () => {
  it('is reachable without any auth guard, rate-limited only', () => {
    expect(guardNames('create')).toEqual([ThrottlerGuard.name]);
    expect(guardNames('create')).not.toContain(JwtAuthGuard.name);
    expect(methodPath('create')).toBe('support/tickets');
  });

  it('files the ticket with no caller identity involved', async () => {
    const { controller, createTicket } = build();

    const result = await controller.create({
      name: 'مریم',
      contact: '09123456789',
      message: 'سوال دارم',
    });

    expect(createTicket).toHaveBeenCalledWith({
      name: 'مریم',
      contact: '09123456789',
      message: 'سوال دارم',
    });
    expect(result).toEqual({ id: TICKET_ID });
  });
});

describe('SupportController — admin inbox', () => {
  it('protects the list route with JWT + ADMIN', () => {
    expect(methodPath('list')).toBe('admin/support-tickets');
    expect(guardNames('list')).toEqual([JwtAuthGuard.name, RolesGuard.name]);
    expect(methodMetadata('list', ROLES_KEY)).toEqual([UserRole.ADMIN]);
  });

  it('protects the detail route with JWT + ADMIN', () => {
    expect(methodPath('detail')).toBe('admin/support-tickets/:id');
    expect(guardNames('detail')).toEqual([JwtAuthGuard.name, RolesGuard.name]);
    expect(methodMetadata('detail', ROLES_KEY)).toEqual([UserRole.ADMIN]);
  });

  it('protects the reply route with JWT + ADMIN (POST)', () => {
    expect(methodPath('reply')).toBe('admin/support-tickets/:id/reply');
    expect(guardNames('reply')).toEqual([JwtAuthGuard.name, RolesGuard.name]);
    expect(methodMetadata('reply', ROLES_KEY)).toEqual([UserRole.ADMIN]);
    expect(methodMetadata('reply', 'method')).toBe(RequestMethod.POST);
  });

  it('protects the resolve route with JWT + ADMIN', () => {
    expect(methodPath('resolve')).toBe('admin/support-tickets/:id/resolve');
    expect(guardNames('resolve')).toEqual([JwtAuthGuard.name, RolesGuard.name]);
    expect(methodMetadata('resolve', ROLES_KEY)).toEqual([UserRole.ADMIN]);
  });

  it('lets an admin through the roles guard', () => {
    const guard = new RolesGuard(new Reflector());
    const getAllAndOverride = jest
      .spyOn(Reflector.prototype, 'getAllAndOverride')
      .mockReturnValue([UserRole.ADMIN]);

    expect(guard.canActivate(makeContext({ role: UserRole.ADMIN }))).toBe(true);
    expect(getAllAndOverride).toHaveBeenCalled();

    getAllAndOverride.mockRestore();
  });

  it('blocks a student with 403', () => {
    const guard = new RolesGuard(new Reflector());
    const getAllAndOverride = jest
      .spyOn(Reflector.prototype, 'getAllAndOverride')
      .mockReturnValue([UserRole.ADMIN]);

    expect(() =>
      guard.canActivate(makeContext({ role: UserRole.STUDENT })),
    ).toThrow(ForbiddenException);

    getAllAndOverride.mockRestore();
  });

  it('lists newest tickets with the default page when no limit is given', async () => {
    const { controller, listTickets } = build();

    await controller.list(undefined);

    expect(listTickets).toHaveBeenCalledWith(undefined, undefined);
  });

  it('parses a numeric limit', async () => {
    const { controller, listTickets } = build();

    await controller.list('5');

    expect(listTickets).toHaveBeenCalledWith(5, undefined);
  });

  it('passes a status filter through to the service', async () => {
    const { controller, listTickets } = build();

    await controller.list(undefined, 'open');
    await controller.list('5', 'resolved');

    expect(listTickets).toHaveBeenCalledWith(undefined, 'open');
    expect(listTickets).toHaveBeenCalledWith(5, 'resolved');
  });

  it('rejects a non-numeric limit with 400', () => {
    const { controller } = build();

    expect(() => controller.list('abc')).toThrow(BadRequestException);
    expect(() => controller.list('0')).toThrow(BadRequestException);
  });

  it('rejects an unknown status with 400 and never reaches the service', () => {
    const { controller, listTickets } = build();

    expect(() => controller.list(undefined, 'spam')).toThrow(
      BadRequestException,
    );
    expect(listTickets).not.toHaveBeenCalled();
  });

  it('gets a single ticket by id', async () => {
    const { controller, getTicket } = build();

    const result = await controller.detail(TICKET_ID);

    expect(getTicket).toHaveBeenCalledWith(TICKET_ID);
    expect(result).toEqual({ id: TICKET_ID, status: 'open' });
  });

  it('replies to a ticket by id with the reply body', async () => {
    const { controller, replyTicket } = build();
    const dto = { reply: 'پاسخ ادمین', repliedBy: 'admin' };

    await controller.reply(TICKET_ID, dto);

    expect(replyTicket).toHaveBeenCalledWith(TICKET_ID, dto);
  });

  it('resolves by id', async () => {
    const { controller, resolveTicket } = build();

    await controller.resolve(TICKET_ID);

    expect(resolveTicket).toHaveBeenCalledWith(TICKET_ID);
  });
});
