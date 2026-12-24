import {
  AppError,
  createCredentialsTooShortError,
  isPasswordLongEnough,
  isUniqueConstraintError,
  isUsernameLongEnough,
} from '@/shared/utils.js';

type MemberRecord = {
  id: number;
  username: string;
  created_at: string;
  last_login: string | null;
  is_active: boolean;
};

type MembersDependencies = {
  users: {
    listMembers(): MemberRecord[];
    getMemberById(userId: number): MemberRecord | undefined;
    createUser(username: string, passwordHash: string, role: 'member'): { id: number | bigint };
    getUserByUsername(username: string): { id: number; password_hash: string } | undefined;
    setMemberActive(userId: number, active: boolean): boolean;
    setMemberPassword(userId: number, passwordHash: string): boolean;
    deleteMember(userId: number): boolean;
    setPasswordHash(userId: number, passwordHash: string): void;
  };
  projects: {
    listProjectIds(userId: number): string[];
    setProjectIds(userId: number, projectIds: string[]): void;
  };
  hashPassword(password: string): Promise<string>;
  comparePassword(password: string, passwordHash: string): Promise<boolean>;
};

function memberNotFound(): AppError {
  return new AppError('Member not found', { code: 'MEMBER_NOT_FOUND', statusCode: 404 });
}

/**
 * Creates the member administration service around explicit persistence and
 * crypto dependencies. Every method that takes a member id only ever touches
 * member accounts: the admin's own id is reported as not found.
 *
 * Consumed by the Members composition root and router.
 */
export function createMembersService(dependencies: MembersDependencies) {
  const { users, projects } = dependencies;

  const describe = (member: MemberRecord) => ({
    id: member.id,
    username: member.username,
    isActive: member.is_active,
    createdAt: member.created_at,
    lastLogin: member.last_login,
    projectIds: projects.listProjectIds(member.id),
  });

  const requireMember = (memberId: number): MemberRecord => {
    const member = users.getMemberById(memberId);
    if (!member) {
      throw memberNotFound();
    }
    return member;
  };

  return {
    listMembers() {
      return users.listMembers().map(describe);
    },

    async createMember(username: string, password: string) {
      if (!isUsernameLongEnough(username) || !isPasswordLongEnough(password)) {
        throw createCredentialsTooShortError();
      }

      const passwordHash = await dependencies.hashPassword(password);
      try {
        const { id } = users.createUser(username, passwordHash, 'member');
        return describe(requireMember(Number(id)));
      } catch (error) {
        if (isUniqueConstraintError(error)) {
          throw new AppError('Username already exists', { code: 'USERNAME_TAKEN', statusCode: 409 });
        }
        throw error;
      }
    },

    async updateMember(memberId: number, changes: { isActive?: boolean; password?: string }) {
      requireMember(memberId);
      const { isActive, password } = changes;
      // Checked before any write, so a rejected request changes nothing.
      if (password !== undefined && !isPasswordLongEnough(password)) {
        throw createCredentialsTooShortError();
      }

      if (password !== undefined) {
        users.setMemberPassword(memberId, await dependencies.hashPassword(password));
      }
      if (isActive !== undefined) {
        users.setMemberActive(memberId, isActive);
      }
      return describe(requireMember(memberId));
    },

    deleteMember(memberId: number): void {
      if (!users.deleteMember(memberId)) {
        throw memberNotFound();
      }
    },

    setMemberProjects(memberId: number, projectIds: string[]) {
      const member = requireMember(memberId);
      projects.setProjectIds(memberId, projectIds);
      return describe(member);
    },

    /** For any signed-in account; a wrong password is a 400 so the client stays signed in. */
    async changeOwnPassword(
      user: { id: number; username: string },
      currentPassword: string,
      newPassword: string,
    ): Promise<void> {
      if (!isPasswordLongEnough(newPassword)) {
        throw createCredentialsTooShortError();
      }

      const account = users.getUserByUsername(user.username);
      const isCurrent = account?.id === user.id
        && await dependencies.comparePassword(currentPassword, account.password_hash);
      if (!isCurrent) {
        throw new AppError('Current password is incorrect', {
          code: 'CURRENT_PASSWORD_INCORRECT',
          statusCode: 400,
        });
      }

      users.setPasswordHash(user.id, await dependencies.hashPassword(newPassword));
    },
  };
}
