import { z } from 'zod';
import { GRANTABLE_PROJECT_ROLES } from '../../common/constants/enums';
import { ListQuerySchema, triStateBool } from '../../common/dto/pagination.dto';

export const CreateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120),
  key: z.string().trim().min(1).max(12).toUpperCase().optional(),
  description: z.string().trim().max(4000).optional(),
  /** Omit for a personal project. */
  companyId: z.string().uuid().optional(),
});
export type CreateProjectDto = z.infer<typeof CreateProjectSchema>;

export const UpdateProjectSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  key: z.string().trim().min(1).max(12).toUpperCase().optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  archived: z.boolean().optional(),
});
export type UpdateProjectDto = z.infer<typeof UpdateProjectSchema>;

export const ListProjectsQuerySchema = ListQuerySchema.extend({
  companyId: z.string().uuid().optional(),
  includeArchived: triStateBool,
});
export type ListProjectsQuery = z.infer<typeof ListProjectsQuerySchema>;

export const AddProjectMemberSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(GRANTABLE_PROJECT_ROLES),
});
export type AddProjectMemberDto = z.infer<typeof AddProjectMemberSchema>;

export const UpdateProjectMemberSchema = z.object({
  role: z.enum(GRANTABLE_PROJECT_ROLES),
});
export type UpdateProjectMemberDto = z.infer<typeof UpdateProjectMemberSchema>;
