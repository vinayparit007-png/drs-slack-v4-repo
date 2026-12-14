import type { NextFunction, Request, Response } from 'express';
import { verifyToken } from './auth.js';
import { one } from './db.js';
import type { AuthUser } from './types.js';

// Attaches req.user = { id, email, role, department_id } from the Bearer token.
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) {
    res.status(401).json({ error: 'missing_token' });
    return;
  }

  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ error: 'invalid_token' });
    return;
  }

  req.user = {
    id: payload.sub,
    email: payload.email,
    role: payload.role,
    department_id: payload.department_id,
  };
  next();
}

// Only allow if the doctor's department is on this patient's care team.
// Admins bypass. Expects :patientId param.
export function requirePatientAccess(req: Request, res: Response, next: NextFunction): void {
  (async () => {
    const patientId = Number(req.params.patientId);
    if (!Number.isFinite(patientId)) {
      res.status(400).json({ error: 'bad_patient_id' });
      return;
    }
    const user = authUser(req);
    if (user.role === 'admin') {
      req.patientId = patientId;
      return next();
    }

    const link = await one(
      'SELECT 1 FROM patient_departments WHERE patient_id = $1 AND department_id = $2',
      [patientId, user.department_id]
    );
    if (!link) {
      res.status(403).json({
        error: 'not_on_care_team',
        message: "Your department isn't assigned to this patient.",
      });
      return;
    }
    req.patientId = patientId;
    next();
  })().catch(next);
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ error: 'admin_only' });
    return;
  }
  next();
}

/**
 * The authenticated doctor. Only valid in handlers mounted behind
 * requireAuth — throws (-> 500 via the error handler) if a route forgot it,
 * instead of silently reading `undefined`.
 */
export function authUser(req: Request): AuthUser {
  if (!req.user) throw new Error('authUser() called on a route without requireAuth');
  return req.user;
}

/** The access-checked :patientId. Only valid behind requirePatientAccess. */
export function patientIdOf(req: Request): number {
  if (req.patientId === undefined) {
    throw new Error('patientIdOf() called on a route without requirePatientAccess');
  }
  return req.patientId;
}

/**
 * Typed view of a JSON request body. Express types `req.body` as `any`; this
 * narrows it to the fields a route reads, each optional since the client may
 * omit any of them. Missing body -> `{}`, matching the old `req.body || {}`.
 */
export function bodyOf<T extends object>(req: Request): Partial<T> {
  return (req.body || {}) as Partial<T>;
}
