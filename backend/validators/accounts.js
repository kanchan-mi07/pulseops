import { z } from 'zod';

export const email = z.string().trim().toLowerCase().max(254).email();
const name = z.string().trim().min(2).max(80);
export const password = z.string().min(12).max(72)
  .refine((value) => Buffer.byteLength(value, 'utf8') <= 72, 'Password exceeds 72 UTF-8 bytes.');
export const register = z.strictObject({ name, email, password });
export const login = z.strictObject({ email, password });
export const profile = z.strictObject({ name });
export const organization = z.strictObject({ name });
export const token = z.string().regex(/^[a-f0-9]{64}$/);
export const id = z.string().regex(/^[a-fA-F0-9]{24}$/);
export const editableRole = z.enum(['Admin', 'Developer', 'Viewer']);
