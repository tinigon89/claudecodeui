import { projectMembersDb, userDb } from '@/modules/database/index.js';
import { createMembersRouter } from '@/modules/members/members.routes.js';
import { createMembersService } from '@/modules/members/members.service.js';
import { comparePassword, hashPassword } from '@/shared/utils.js';

const membersService = createMembersService({
  users: userDb,
  projects: projectMembersDb,
  hashPassword,
  comparePassword,
});

/** Members router assembled for the server entrypoint. */
export const membersRoutes = createMembersRouter(membersService);
