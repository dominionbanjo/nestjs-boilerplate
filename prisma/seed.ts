import { PrismaClient } from '@prisma/client';
import { hashPassword } from '../src/common/crypto/password.util';

const prisma = new PrismaClient();

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@example.com';
  const adminPassword = process.env.SEED_ADMIN_PASSWORD ?? 'Admin123!';

  const passwordHash = await hashPassword(adminPassword);

  const existing = await prisma.user.findUnique({ where: { email: adminEmail } });
  const user =
    existing ??
    (await prisma.user.create({
      data: {
        name: 'Demo Owner',
        email: adminEmail,
        passwordHash,
        emailVerifiedAt: new Date(),
      },
    }));

  // If the user already existed, make sure the documented password works.
  if (existing) {
    await prisma.user.update({
      where: { id: existing.id },
      data: { passwordHash, emailVerifiedAt: existing.emailVerifiedAt ?? new Date() },
    });
  }

  let company = await prisma.company.findUnique({ where: { slug: 'acme' } });
  if (!company) {
    company = await prisma.company.create({
      data: { name: 'Acme Inc', slug: 'acme', ownerId: user.id },
    });
  }

  await prisma.membership.upsert({
    where: { userId_companyId: { userId: user.id, companyId: company.id } },
    create: { userId: user.id, companyId: company.id, role: 'owner' },
    update: { role: 'owner' },
  });

  let project = await prisma.project.findFirst({
    where: { companyId: company.id, name: 'Demo Project' },
  });
  if (!project) {
    project = await prisma.project.create({
      data: {
        name: 'Demo Project',
        key: 'DEMO',
        description: 'Created by the seed script.',
        companyId: company.id,
        createdBy: user.id,
      },
    });
  }

  await prisma.projectMember.upsert({
    where: { projectId_userId: { projectId: project.id, userId: user.id } },
    create: { projectId: project.id, userId: user.id, role: 'manager' },
    update: { role: 'manager' },
  });

  const taskCount = await prisma.task.count({ where: { projectId: project.id } });
  if (taskCount === 0) {
    await prisma.task.createMany({
      data: [
        {
          projectId: project.id,
          title: 'Try the API',
          description: 'Sign in, create a task and post a comment.',
          priority: 'high',
          createdBy: user.id,
        },
        {
          projectId: project.id,
          title: 'Upload a file',
          description: 'Reserve, upload to Cloudinary and link the asset.',
          priority: 'medium',
          createdBy: user.id,
        },
      ],
    });
  }

  const personalProject = await prisma.project.findFirst({
    where: { companyId: null, createdBy: user.id, name: 'My Personal Space' },
  });
  if (!personalProject) {
    const created = await prisma.project.create({
      data: {
        name: 'My Personal Space',
        description: 'A personal project (no company).',
        createdBy: user.id,
      },
    });
    await prisma.projectMember.create({
      data: { projectId: created.id, userId: user.id, role: 'owner' },
    });
  }

  console.log('\nSeed complete.');
  console.log(`  Email:    ${adminEmail}`);
  console.log(`  Password: ${adminPassword}`);
  console.log(`  Company:  ${company.name} (slug: ${company.slug})`);
  console.log(`  Project:  ${project.name}\n`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
