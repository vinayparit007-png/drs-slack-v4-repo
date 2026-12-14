import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { Role, TokenPayload } from './types.js';

/** The doctor fields that go into a token. */
export interface TokenSubject {
  id: number;
  email: string;
  role: Role;
  department_id: number | null;
}

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';
const EXPIRES_IN = '12h';

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

export function signToken(doctor: TokenSubject): string {
  const payload: TokenPayload = {
    sub: doctor.id,
    email: doctor.email,
    role: doctor.role,
    department_id: doctor.department_id,
  };
  return jwt.sign(payload, SECRET, { expiresIn: EXPIRES_IN });
}

/** Returns the decoded claims, or null for a missing/expired/forged token. */
export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, SECRET);
    // We only ever sign object payloads; a bare-string token isn't ours.
    return typeof decoded === 'string' ? null : (decoded as unknown as TokenPayload);
  } catch {
    return null;
  }
}
