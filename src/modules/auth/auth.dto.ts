import { z } from 'zod';

export const RegisterSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z.string().min(8, 'Use at least 8 characters').max(128),
  /** Create a company workspace now, or an individual account. */
  workspaceType: z.enum(['business', 'individual']).default('individual'),
  /** Required for a business workspace; defaults to the user's name. */
  companyName: z.string().trim().max(100).optional(),
});
export type RegisterDto = z.infer<typeof RegisterSchema>;

export const LoginSchema = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
  password: z.string().min(1).max(128),
});
export type LoginDto = z.infer<typeof LoginSchema>;

export const RefreshSchema = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshDto = z.infer<typeof RefreshSchema>;

/** Everything optional: identity comes from the bearer, the refresh token is only sent if held. */
export const LogoutSchema = z.object({
  refreshToken: z.string().min(1).optional(),
});
export type LogoutDto = z.infer<typeof LogoutSchema>;

export const RevokeRefreshSchema = z.object({
  refreshToken: z.string().min(1),
});
export type RevokeRefreshDto = z.infer<typeof RevokeRefreshSchema>;

export const ForgotPasswordSchema = z.object({
  email: z.string().trim().email().max(254).toLowerCase(),
});
export type ForgotPasswordDto = z.infer<typeof ForgotPasswordSchema>;

export const ResetPasswordSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(8).max(128),
});
export type ResetPasswordDto = z.infer<typeof ResetPasswordSchema>;

export const ChangePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8).max(128),
});
export type ChangePasswordDto = z.infer<typeof ChangePasswordSchema>;

export const VerifyEmailSchema = z.object({
  token: z.string().min(1),
});
export type VerifyEmailDto = z.infer<typeof VerifyEmailSchema>;

export const TwoFactorCodeSchema = z.object({
  code: z.string().trim().min(6).max(6, 'Enter the 6-digit code'),
});
export type TwoFactorCodeDto = z.infer<typeof TwoFactorCodeSchema>;

export const Login2FASchema = z.object({
  temporaryToken: z.string().min(1),
  code: z.string().trim().min(6).max(6, 'Enter the 6-digit code'),
});
export type Login2FADto = z.infer<typeof Login2FASchema>;
