import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { NextFunction, Response } from 'express';
import {
  createRequireAuth,
  requireRole,
  requireSelfOrAdmin,
  type AuthenticatedDbUser,
  type AuthRequest,
} from '../src/middleware/auth.ts';
import {
  adminUpdateRoleSchema,
  profileUpdateSchema,
  restaurantOrderStatusSchema,
  riderSelfUpdateSchema,
  uuidParamSchema,
} from '../src/lib/validation.ts';
import type { UserRole } from '../src/lib/roles.ts';

interface MockResponseState {
  statusCode: number;
  body: Record<string, unknown> | null;
}

function createMockRes(): { res: Response; state: MockResponseState } {
  const state: MockResponseState = { statusCode: 200, body: null };
  const res = {
    status(code: number) {
      state.statusCode = code;
      return res;
    },
    json(payload: Record<string, unknown>) {
      state.body = payload;
      return res;
    },
  } as unknown as Response;
  return { res, state };
}

function makeReq(overrides: Partial<AuthRequest> = {}): AuthRequest {
  return {
    headers: {},
    params: {},
    ...overrides,
  } as AuthRequest;
}

function makeUser(role: UserRole, overrides: Partial<AuthenticatedDbUser> = {}): AuthenticatedDbUser {
  const id = overrides.id ?? '11111111-1111-4111-8111-111111111111';
  return {
    id,
    uid: overrides.uid ?? `firebase-${role.toLowerCase()}`,
    email: overrides.email ?? `${role.toLowerCase()}@tomatolive.app`,
    phoneNumber: null,
    fullName: `Test ${role}`,
    role,
    isActive: true,
    isVerified: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function getErrorCode(body: Record<string, unknown> | null): string | undefined {
  const err = body?.error as { code?: string; message?: string } | undefined;
  return err?.code;
}

function getErrorMessage(body: Record<string, unknown> | null): string | undefined {
  const err = body?.error as { code?: string; message?: string } | undefined;
  return err?.message;
}

describe('requireAuth middleware', () => {
  it('returns 401 with consistent JSON error when Authorization header is missing', async () => {
    const mw = createRequireAuth(
      async () => ({ uid: 'u1' }),
      async () => makeUser('CUSTOMER'),
    );
    const req = makeReq();
    const { res, state } = createMockRes();
    let nextCalled = false;

    await mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, false);
    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_MISSING_TOKEN');
    assert.ok(getErrorMessage(state.body));
  });

  it('returns 401 when Authorization header does not use Bearer scheme', async () => {
    const mw = createRequireAuth(
      async () => ({ uid: 'u1' }),
      async () => makeUser('CUSTOMER'),
    );
    const req = makeReq({ headers: { authorization: 'Basic abc123' } });
    const { res, state } = createMockRes();

    await mw(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_MISSING_TOKEN');
  });

  it('returns 401 when Bearer token is empty', async () => {
    const mw = createRequireAuth(
      async () => ({ uid: 'u1' }),
      async () => makeUser('CUSTOMER'),
    );
    const req = makeReq({ headers: { authorization: 'Bearer    ' } });
    const { res, state } = createMockRes();

    await mw(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_EMPTY_TOKEN');
  });

  it('returns 401 when Firebase ID token verification fails', async () => {
    const mw = createRequireAuth(
      async () => {
        throw new Error('Token expired');
      },
      async () => makeUser('CUSTOMER'),
    );
    const req = makeReq({ headers: { authorization: 'Bearer invalid-token' } });
    const { res, state } = createMockRes();

    await mw(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_INVALID_TOKEN');
  });

  it('returns 401 when decoded token is missing uid', async () => {
    const mw = createRequireAuth(
      async () => ({ uid: '' }),
      async () => makeUser('CUSTOMER'),
    );
    const req = makeReq({ headers: { authorization: 'Bearer token-no-uid' } });
    const { res, state } = createMockRes();

    await mw(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_INVALID_TOKEN');
  });

  it('extracts UID, resolves PostgreSQL user, and attaches req.auth on valid token', async () => {
    let seenUid = '';
    const dbUser = makeUser('RIDER', { uid: 'fb-rider-123', email: 'rider@tomatolive.app' });
    const mw = createRequireAuth(
      async (token) => {
        assert.equal(token, 'valid-jwt');
        return {
          uid: 'fb-rider-123',
          email: 'rider@tomatolive.app',
          email_verified: true,
          name: 'Maya Lin',
        };
      },
      async (input) => {
        seenUid = input.uid;
        return dbUser;
      },
    );

    const req = makeReq({ headers: { authorization: 'Bearer valid-jwt' } });
    const { res, state } = createMockRes();
    let nextCalled = false;

    await mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, true);
    assert.equal(state.statusCode, 200);
    assert.equal(seenUid, 'fb-rider-123');
    assert.equal(req.auth?.uid, 'fb-rider-123');
    assert.equal(req.auth?.user.role, 'RIDER');
    assert.equal(req.auth?.emailVerified, true);
  });

  it('returns 403 ACCOUNT_DISABLED when resolved user is inactive', async () => {
    const mw = createRequireAuth(
      async () => ({ uid: 'fb-disabled', email: 'off@tomatolive.app', email_verified: true }),
      async () => makeUser('CUSTOMER', { uid: 'fb-disabled', isActive: false }),
    );
    const req = makeReq({ headers: { authorization: 'Bearer valid-jwt' } });
    const { res, state } = createMockRes();
    let nextCalled = false;

    await mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, false);
    assert.equal(state.statusCode, 403);
    assert.equal(getErrorCode(state.body), 'ACCOUNT_DISABLED');
  });
});

describe('requireRole RBAC middleware', () => {
  const cases: { userRole: UserRole; allowed: UserRole[]; expectPass: boolean }[] = [
    { userRole: 'CUSTOMER', allowed: ['CUSTOMER', 'ADMIN'], expectPass: true },
    { userRole: 'CUSTOMER', allowed: ['RIDER', 'ADMIN'], expectPass: false },
    { userRole: 'CUSTOMER', allowed: ['RESTAURANT', 'ADMIN'], expectPass: false },
    { userRole: 'CUSTOMER', allowed: ['ADMIN'], expectPass: false },
    { userRole: 'RIDER', allowed: ['RIDER'], expectPass: true },
    { userRole: 'RIDER', allowed: ['RIDER', 'ADMIN'], expectPass: true },
    { userRole: 'RIDER', allowed: ['RESTAURANT', 'ADMIN'], expectPass: false },
    { userRole: 'RIDER', allowed: ['ADMIN'], expectPass: false },
    { userRole: 'RESTAURANT', allowed: ['RESTAURANT', 'ADMIN'], expectPass: true },
    { userRole: 'RESTAURANT', allowed: ['RIDER', 'ADMIN'], expectPass: false },
    { userRole: 'RESTAURANT', allowed: ['ADMIN'], expectPass: false },
    { userRole: 'ADMIN', allowed: ['CUSTOMER', 'ADMIN'], expectPass: true },
    { userRole: 'ADMIN', allowed: ['RIDER', 'ADMIN'], expectPass: true },
    { userRole: 'ADMIN', allowed: ['RESTAURANT', 'ADMIN'], expectPass: true },
    { userRole: 'ADMIN', allowed: ['ADMIN'], expectPass: true },
  ];

  for (const tc of cases) {
    it(`${tc.userRole} on [${tc.allowed.join(', ')}] -> ${tc.expectPass ? 'ALLOW' : '403'}`, () => {
      const mw = requireRole(...tc.allowed);
      const user = makeUser(tc.userRole);
      const req = makeReq({
        auth: { uid: user.uid, email: user.email, emailVerified: true, user },
      });
      const { res, state } = createMockRes();
      let nextCalled = false;

      mw(req, res, (() => {
        nextCalled = true;
      }) as NextFunction);

      assert.equal(nextCalled, tc.expectPass);
      if (!tc.expectPass) {
        assert.equal(state.statusCode, 403);
        assert.equal(getErrorCode(state.body), 'FORBIDDEN');
      }
    });
  }

  it('returns 401 when req.auth is missing', () => {
    const mw = requireRole('ADMIN');
    const req = makeReq();
    const { res, state } = createMockRes();

    mw(req, res, (() => {}) as NextFunction);

    assert.equal(state.statusCode, 401);
    assert.equal(getErrorCode(state.body), 'AUTH_REQUIRED');
  });
});

describe('ownership isolation (requireSelfOrAdmin & rider private data)', () => {
  const customerA = '11111111-1111-4111-8111-111111111111';
  const customerB = '22222222-2222-4222-8222-222222222222';

  it('blocks CUSTOMER A from accessing CUSTOMER B profile', () => {
    const mw = requireSelfOrAdmin('userId');
    const user = makeUser('CUSTOMER', { id: customerA });
    const req = makeReq({
      params: { userId: customerB },
      auth: { uid: user.uid, email: user.email, emailVerified: true, user },
    });
    const { res, state } = createMockRes();
    let nextCalled = false;

    mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, false);
    assert.equal(state.statusCode, 403);
    assert.equal(getErrorCode(state.body), 'FORBIDDEN');
  });

  it('allows CUSTOMER A to access own profile', () => {
    const mw = requireSelfOrAdmin('userId');
    const user = makeUser('CUSTOMER', { id: customerA });
    const req = makeReq({
      params: { userId: customerA },
      auth: { uid: user.uid, email: user.email, emailVerified: true, user },
    });
    const { res } = createMockRes();
    let nextCalled = false;

    mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, true);
  });

  it('allows ADMIN to access any customer profile', () => {
    const mw = requireSelfOrAdmin('userId');
    const admin = makeUser('ADMIN', { id: '99999999-9999-4999-8999-999999999999' });
    const req = makeReq({
      params: { userId: customerB },
      auth: { uid: admin.uid, email: admin.email, emailVerified: true, user: admin },
    });
    const { res } = createMockRes();
    let nextCalled = false;

    mw(req, res, (() => {
      nextCalled = true;
    }) as NextFunction);

    assert.equal(nextCalled, true);
  });

  it('enforces rider private record ownership check', () => {
    const riderAUserId = 'aaaa1111-1111-4111-8111-111111111111';
    const riderBUserId = 'bbbb2222-2222-4222-8222-222222222222';
    const canReadRiderPrivate = (requester: AuthenticatedDbUser, targetOwnerUserId: string) =>
      requester.role === 'ADMIN' || (requester.role === 'RIDER' && requester.id === targetOwnerUserId);

    assert.equal(canReadRiderPrivate(makeUser('RIDER', { id: riderAUserId }), riderBUserId), false);
    assert.equal(canReadRiderPrivate(makeUser('RIDER', { id: riderAUserId }), riderAUserId), true);
    assert.equal(canReadRiderPrivate(makeUser('CUSTOMER', { id: riderAUserId }), riderAUserId), false);
    assert.equal(canReadRiderPrivate(makeUser('ADMIN'), riderBUserId), true);
  });
});

describe('Zod validation schemas', () => {
  it('accepts valid profile updates', () => {
    const parsed = profileUpdateSchema.safeParse({
      fullName: 'Ada Lovelace',
      phoneNumber: '+1 512 555 0199',
      defaultAddressLine: '400 Congress Ave',
      defaultCity: 'Austin',
      defaultPostalCode: '78701',
      deliveryInstructions: 'Leave by side gate',
    });
    assert.equal(parsed.success, true);
  });

  it('strictly rejects client-supplied role, uid, id, isActive, and isVerified', () => {
    const forbiddenFields = [
      { role: 'ADMIN' },
      { uid: 'spoofed-uid' },
      { id: '11111111-1111-4111-8111-111111111111' },
      { isActive: true },
      { isVerified: true },
    ];
    for (const extra of forbiddenFields) {
      const parsed = profileUpdateSchema.safeParse({
        fullName: 'Safe Name',
        ...extra,
      });
      assert.equal(parsed.success, false, `Expected rejection for ${Object.keys(extra).join(',')}`);
    }
  });

  it('rejects invalid phone numbers and short names', () => {
    assert.equal(profileUpdateSchema.safeParse({ phoneNumber: 'abc!' }).success, false);
    assert.equal(profileUpdateSchema.safeParse({ fullName: 'A' }).success, false);
    assert.equal(profileUpdateSchema.safeParse({ phoneNumber: '' }).success, true);
  });

  it('accepts only canonical roles in adminUpdateRoleSchema', () => {
    for (const role of ['CUSTOMER', 'RIDER', 'RESTAURANT', 'ADMIN']) {
      assert.equal(adminUpdateRoleSchema.safeParse({ role }).success, true);
    }
    assert.equal(adminUpdateRoleSchema.safeParse({ role: 'SUPERADMIN' }).success, false);
    assert.equal(adminUpdateRoleSchema.safeParse({ role: 'customer' }).success, false);
  });

  it('validates rider self updates and blocks suspended status override', () => {
    assert.equal(
      riderSelfUpdateSchema.safeParse({
        vehicleType: 'scooter',
        vehicleNumber: 'TX-EV-101',
        isOnline: true,
        availabilityStatus: 'available',
      }).success,
      true,
    );
    assert.equal(
      riderSelfUpdateSchema.safeParse({ availabilityStatus: 'suspended' }).success,
      false,
    );
    assert.equal(
      riderSelfUpdateSchema.safeParse({ maxActiveOrders: 99 }).success,
      false,
    );
  });

  it('validates restaurant order status transitions and UUID params', () => {
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'preparing' }).success, true);
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'ready_for_pickup' }).success, true);
    assert.equal(restaurantOrderStatusSchema.safeParse({ status: 'delivered' }).success, false);
    assert.equal(uuidParamSchema.safeParse('not-a-uuid').success, false);
    assert.equal(
      uuidParamSchema.safeParse('11111111-1111-4111-8111-111111111111').success,
      true,
    );
  });
});
