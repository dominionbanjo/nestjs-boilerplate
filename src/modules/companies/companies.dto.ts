import { z } from 'zod';
import { GRANTABLE_COMPANY_ROLES } from '../../common/constants/enums';

export const CreateCompanySchema = z.object({
  name: z.string().trim().min(2).max(100),
});
export type CreateCompanyDto = z.infer<typeof CreateCompanySchema>;

export const UpdateCompanySchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
});
export type UpdateCompanyDto = z.infer<typeof UpdateCompanySchema>;

/** `owner` is never grantable: ownership moves only through an explicit transfer. */
export const UpdateMemberRoleSchema = z.object({
  role: z.enum(GRANTABLE_COMPANY_ROLES),
});
export type UpdateMemberRoleDto = z.infer<typeof UpdateMemberRoleSchema>;
