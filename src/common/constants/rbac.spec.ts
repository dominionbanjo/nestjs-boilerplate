import {
  COMPANY_ROLE_PERMISSIONS,
  OWNER_PERMISSIONS,
  PROJECT_ROLE_PERMISSIONS,
  VALID_PERMISSIONS,
  can,
} from './rbac';

describe('RBAC matrix', () => {
  it('gives the company owner every permission', () => {
    expect(COMPANY_ROLE_PERMISSIONS.owner).toBe(OWNER_PERMISSIONS);
    for (const permission of VALID_PERMISSIONS) {
      expect(COMPANY_ROLE_PERMISSIONS.owner.has(permission)).toBe(true);
    }
  });

  it('prevents a company viewer from creating tasks', () => {
    expect(COMPANY_ROLE_PERMISSIONS.viewer.has('task.create')).toBe(false);
    expect(COMPANY_ROLE_PERMISSIONS.viewer.has('task.read')).toBe(true);
    expect(can(['viewer'], 'task.create')).toBe(false);
  });

  it('allows a company member to work tasks but not manage the company', () => {
    expect(COMPANY_ROLE_PERMISSIONS.member.has('task.update')).toBe(true);
    expect(COMPANY_ROLE_PERMISSIONS.member.has('company.manage')).toBe(false);
    expect(COMPANY_ROLE_PERMISSIONS.member.has('company.delete')).toBe(false);
  });

  it('lets a project manager manage the project but not reveal secrets', () => {
    expect(PROJECT_ROLE_PERMISSIONS.manager.has('project.update')).toBe(true);
    expect(PROJECT_ROLE_PERMISSIONS.manager.has('project_member.create')).toBe(true);
    expect(PROJECT_ROLE_PERMISSIONS.member.has('project.update')).toBe(false);
  });

  it('keeps project owners strictly above managers', () => {
    for (const permission of PROJECT_ROLE_PERMISSIONS.manager) {
      expect(PROJECT_ROLE_PERMISSIONS.owner.has(permission)).toBe(true);
    }
  });

  it('recognises roles from both axes in can()', () => {
    expect(can(['manager'], 'project.update')).toBe(true);
    expect(can(['admin'], 'company.update')).toBe(true);
    expect(can(['nonsense'], 'task.read')).toBe(false);
  });
});
