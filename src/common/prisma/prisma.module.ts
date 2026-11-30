import { Global, Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';
import { PermissionService } from '../permissions/permission.service';
import { WorkspaceService } from '../workspace/workspace.service';

/**
 * Global infrastructure module. Anything a feature service legitimately needs
 * everywhere (the database, permissions, workspace resolution) is exported
 * here so feature modules never import each other for it.
 */
@Global()
@Module({
  providers: [PrismaService, PermissionService, WorkspaceService],
  exports: [PrismaService, PermissionService, WorkspaceService],
})
export class PrismaModule {}
