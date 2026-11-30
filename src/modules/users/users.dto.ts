import { z } from 'zod';

export const UpdateUserSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  /** External image URL. Uploaded avatars go through the media module. */
  avatarUrl: z.string().trim().url().max(2048).nullable().optional(),
});
export type UpdateUserDto = z.infer<typeof UpdateUserSchema>;

export const SearchUsersQuerySchema = z.object({
  q: z.string().trim().min(1).max(100),
});
export type SearchUsersQuery = z.infer<typeof SearchUsersQuerySchema>;
