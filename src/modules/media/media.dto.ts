import { z } from 'zod';

export const ReserveAssetSchema = z
  .object({
    /** Logical kind: attachment | document | avatar | chat | other. */
    kind: z.string().trim().min(1).max(40).default('attachment'),
    mime: z.string().trim().min(3).max(150),
    /** Declared size; the Admin API corrects it on link. */
    sizeBytes: z.coerce.number().int().positive().max(5_000_000_000),
    originalName: z.string().trim().min(1).max(255).optional(),
    companyId: z.string().uuid().optional(),
    projectId: z.string().uuid().optional(),
    /** Optional owner binding, e.g. refType="project", refId=<projectId>. */
    refType: z.string().trim().max(40).optional(),
    refId: z.string().trim().max(100).optional(),
    /** `authenticated` (private, signed reads) by default. */
    delivery: z.enum(['authenticated', 'upload']).default('authenticated'),
  })
  .refine((value) => Boolean(value.companyId) !== Boolean(value.projectId), {
    message: 'Provide at most one of companyId or projectId',
    path: ['companyId'],
  })
  .refine((value) => Boolean(value.refType) === Boolean(value.refId), {
    message: 'refType and refId must be provided together',
    path: ['refType'],
  });
export type ReserveAssetDto = z.infer<typeof ReserveAssetSchema>;

export const LinkAssetSchema = z.object({
  mime: z.string().trim().min(3).max(150).optional(),
  sizeBytes: z.coerce.number().int().positive().max(5_000_000_000).optional(),
});
export type LinkAssetDto = z.infer<typeof LinkAssetSchema>;

export const ListRefAssetsQuerySchema = z.object({
  refType: z.string().trim().min(1).max(40),
  refId: z.string().trim().min(1).max(100),
});
export type ListRefAssetsQuery = z.infer<typeof ListRefAssetsQuerySchema>;

export const MediaUsageQuerySchema = z.object({
  companyId: z.string().uuid().optional(),
});
export type MediaUsageQuery = z.infer<typeof MediaUsageQuerySchema>;
