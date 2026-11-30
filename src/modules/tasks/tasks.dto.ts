import { z } from 'zod';
import { TaskPriorityEnum, TaskStatusEnum } from '../../common/constants/enums';
import { ListQuerySchema, csvArray } from '../../common/dto/pagination.dto';

export const CreateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(20000).optional(),
  priority: TaskPriorityEnum.default('medium'),
  assigneeId: z.string().uuid().optional(),
  dueDate: z.coerce.date().optional(),
});
export type CreateTaskDto = z.infer<typeof CreateTaskSchema>;

export const UpdateTaskSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(20000).nullable().optional(),
  priority: TaskPriorityEnum.optional(),
  status: TaskStatusEnum.optional(),
  assigneeId: z.string().uuid().nullable().optional(),
  dueDate: z.coerce.date().nullable().optional(),
});
export type UpdateTaskDto = z.infer<typeof UpdateTaskSchema>;

export const ListTasksQuerySchema = ListQuerySchema.extend({
  status: csvArray(TaskStatusEnum),
  priority: csvArray(TaskPriorityEnum),
  assigneeId: z.string().uuid().optional(),
});
export type ListTasksQuery = z.infer<typeof ListTasksQuerySchema>;
