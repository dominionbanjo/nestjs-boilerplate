import { z } from 'zod';
import { InvitationStatusEnum } from '../../common/constants/enums';
import { ListQuerySchema, csvArray } from '../../common/dto/pagination.dto';

export const CreateInvitationSchema = z
  .object({
    email: z.string().trim().email().max(254).toLowerCase(),
    companyId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    role: z.string().trim().min(1).max(20),
  })
  .refine((value) => Boolean(value.companyId) !== Boolean(value.projectId), {
    message: 'Provide exactly one of companyId or projectId',
    path: ['companyId'],
  });
export type CreateInvitationDto = z.infer<typeof CreateInvitationSchema>;

export const ListInvitationsQuerySchema = ListQuerySchema.extend({
  companyId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  status: csvArray(InvitationStatusEnum),
}).refine((value) => Boolean(value.companyId) !== Boolean(value.projectId), {
  message: 'Provide exactly one of companyId or projectId',
  path: ['companyId'],
});
export type ListInvitationsQuery = z.infer<typeof ListInvitationsQuerySchema>;
