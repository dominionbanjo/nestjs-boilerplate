import { z } from 'zod';
import { ListQuerySchema } from '../../common/dto/pagination.dto';

export const AuditTrailQuerySchema = ListQuerySchema.extend({
  companyId: z.string().uuid(),
  entityType: z.string().trim().max(40).optional(),
  entityId: z.string().trim().max(100).optional(),
  action: z.string().trim().max(40).optional(),
});
export type AuditTrailQuery = z.infer<typeof AuditTrailQuerySchema>;

export const AuditEntityQuerySchema = z.object({
  companyId: z.string().uuid(),
});
export type AuditEntityQuery = z.infer<typeof AuditEntityQuerySchema>;
