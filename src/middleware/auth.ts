import type { Request, Response, NextFunction } from 'express';
import { adminAuth } from '../lib/firebase-admin.ts';
import { sendError } from '../lib/errors.ts';
import type { UserRole } from '../lib/roles.ts';
import { getOrCreateUser } from '../db/queries.ts';

export interface VerifiedTokenPayload {
  uid: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

export interface AuthenticatedDbUser {
  id: string;
  uid: string;
  email: string;
  phoneNumber: string | null;
  fullName: string;
  role: UserRole;
  isActive: boolean;
  isVerified: boolean;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface AuthRequest extends Request {
  auth?: {
    uid: string;
    email: string;
    emailVerified: boolean;
    user: AuthenticatedDbUser;
  };
}

export type TokenVerifier = (token: string) => Promise<VerifiedTokenPayload>;
export type UserResolver = (input: {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName?: string;
}) => Promise<AuthenticatedDbUser>;

export function createRequireAuth(
  verifyToken: TokenVerifier,
  resolveUser: UserResolver,
) {
  return async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      sendError(res, 401, 'AUTH_MISSING_TOKEN', 'Authentication required. Please sign in.');
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      sendError(res, 401, 'AUTH_EMPTY_TOKEN', 'Authentication token is empty.');
      return;
    }

    let decoded: VerifiedTokenPayload;
    try {
      decoded = await verifyToken(token);
    } catch (error) {
      console.error('Firebase ID token verification failed:', error);
      sendError(res, 401, 'AUTH_INVALID_TOKEN', 'Invalid or expired authentication token.');
      return;
    }

    if (!decoded?.uid || typeof decoded.uid !== 'string') {
      sendError(res, 401, 'AUTH_INVALID_TOKEN', 'Authentication token is missing a user identifier.');
      return;
    }

    try {
      const dbUser = await resolveUser({
        uid: decoded.uid,
        email: typeof decoded.email === 'string' ? decoded.email : '',
        emailVerified: Boolean(decoded.email_verified),
        displayName: typeof decoded.name === 'string' ? decoded.name : undefined,
      });

      if (!dbUser.isActive) {
        sendError(res, 403, 'ACCOUNT_DISABLED', 'This account has been deactivated.');
        return;
      }

      req.auth = {
        uid: decoded.uid,
        email: dbUser.email,
        emailVerified: Boolean(decoded.email_verified),
        user: dbUser,
      };
      next();
    } catch (error) {
      console.error('Failed to resolve authenticated user:', error);
      sendError(res, 500, 'AUTH_USER_LOOKUP_FAILED', 'Unable to load your account profile.');
    }
  };
}

export const requireAuth = createRequireAuth(
  async (token) => {
    const decoded = await adminAuth.verifyIdToken(token);
    return {
      uid: decoded.uid,
      email: decoded.email,
      email_verified: decoded.email_verified,
      name: typeof decoded.name === 'string' ? decoded.name : undefined,
    };
  },
  async ({ uid, email, emailVerified, displayName }) => {
    const user = await getOrCreateUser(uid, email, displayName, emailVerified);
    return {
      ...user,
      role: user.role as UserRole,
    };
  },
);

export function requireRole(...allowedRoles: UserRole[]) {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      sendError(res, 401, 'AUTH_REQUIRED', 'Authentication required.');
      return;
    }
    if (!allowedRoles.includes(req.auth.user.role)) {
      sendError(
        res,
        403,
        'FORBIDDEN',
        'You do not have permission to access this resource.',
      );
      return;
    }
    next();
  };
}

export function requireSelfOrAdmin(paramName = 'userId') {
  return (req: AuthRequest, res: Response, next: NextFunction): void => {
    if (!req.auth) {
      sendError(res, 401, 'AUTH_REQUIRED', 'Authentication required.');
      return;
    }
    const targetId = String(req.params[paramName] || '');
    if (req.auth.user.role === 'ADMIN' || req.auth.user.id === targetId) {
      next();
      return;
    }
    sendError(
      res,
      403,
      'FORBIDDEN',
      'You can only access your own account information.',
    );
  };
}
