import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PlatformAuthenticatedContext } from '../../auth/auth-context.js';
import {
  createInvitationToken,
  findOrCreateUser,
} from '../../auth/auth.helpers.js';
import { AuthDatabaseService } from '../../database/auth-database.service.js';
import { MailService } from '../../auth/mail.service.js';
import type {
  CreateCompanyDto,
  InviteTenantAdminDto,
  UpdateCompanyStatusDto,
} from './platform-admin.dto.js';

interface CompanyRow {
  id: string;
  slug: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED' | 'PROVISIONING' | 'CLOSED';
  created_at: Date;
  admin_email: string | null;
  admin_name: string | null;
  admin_membership_status:
    'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED' | null;
  pending_invitation_id: string | null;
  pending_invitation_expires_at: Date | null;
}

export interface CompanyStatusRow {
  id: string;
  slug: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED';
}

interface InvitationRow {
  invitation_id: string;
  tenant_slug: string;
  expires_at: Date;
}

interface ResentInvitationRow extends InvitationRow {
  email: string;
}

@Injectable()
export class PlatformAdminService {
  constructor(
    private readonly database: AuthDatabaseService,
    private readonly mail: MailService,
  ) {}

  async listCompanies() {
    const companies = await this.database.$queryRaw<CompanyRow[]>`
      SELECT * FROM humora_app.platform_list_companies()
    `;
    return companies.map((company) => ({
      id: company.id,
      slug: company.slug,
      name: company.name,
      status: company.status,
      createdAt: company.created_at,
      adminEmail: company.admin_email,
      adminName: company.admin_name,
      adminMembershipStatus: company.admin_membership_status,
      pendingInvitationId: company.pending_invitation_id,
      pendingInvitationExpiresAt: company.pending_invitation_expires_at,
    }));
  }

  async createCompany(
    principal: PlatformAuthenticatedContext,
    input: CreateCompanyDto,
  ) {
    const companyName = input.companyName.trim();
    const adminEmail = input.adminEmail.trim().toLowerCase();
    const admin = await findOrCreateUser(
      this.database,
      adminEmail,
      input.adminName,
    );
    const tenantId = randomUUID();
    const slug = `${this.slugBase(companyName)}-${tenantId.slice(0, 8)}`;
    const membershipId = `membership_${randomUUID()}`;
    const invitationId = `invitation_${randomUUID()}`;
    const branchId = randomUUID();
    const auditId = randomUUID();
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();

    let rows: CompanyStatusRow[];
    try {
      rows = await this.database.$queryRaw<CompanyStatusRow[]>`
        SELECT * FROM humora_app.platform_create_company(
          ${principal.userId},
          ${tenantId}::uuid,
          ${slug}::citext,
          ${companyName},
          ${branchId}::uuid,
          ${membershipId},
          ${admin.id},
          ${adminEmail}::citext,
          ${invitationId},
          ${tokenHash},
          ${expiresAt}::timestamptz,
          ${auditId}::uuid
        )
      `;
    } catch (error) {
      this.translateDatabaseError(error);
    }
    const company = rows[0];
    if (!company) {
      throw new Error('Company provisioning returned no result.');
    }

    let invitationSent = true;
    try {
      await this.mail.sendInvitation(adminEmail, slug, rawToken);
    } catch {
      // Provisioning has committed. The pending invitation can be resent.
      invitationSent = false;
    }
    return {
      ...company,
      adminEmail,
      invitationExpiresAt: expiresAt,
      invitationSent,
    };
  }

  async updateCompanyStatus(
    principal: PlatformAuthenticatedContext,
    tenantId: string,
    input: UpdateCompanyStatusDto,
  ) {
    let rows: CompanyStatusRow[];
    try {
      rows = await this.database.$queryRaw<CompanyStatusRow[]>`
        SELECT * FROM humora_app.platform_update_company_status(
          ${principal.userId},
          ${tenantId}::uuid,
          ${input.status}::tenant_status,
          ${randomUUID()}::uuid
        )
      `;
    } catch (error) {
      this.translateDatabaseError(error);
    }
    if (!rows[0]) {
      throw new NotFoundException('Company not found.');
    }
    return rows[0];
  }

  async inviteTenantAdmin(
    principal: PlatformAuthenticatedContext,
    tenantId: string,
    input: InviteTenantAdminDto,
  ) {
    const adminEmail = input.adminEmail.trim().toLowerCase();
    const admin = await findOrCreateUser(
      this.database,
      adminEmail,
      input.adminName,
    );
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();
    let rows: InvitationRow[];
    try {
      rows = await this.database.$queryRaw<InvitationRow[]>`
        SELECT * FROM humora_app.platform_invite_tenant_admin(
          ${principal.userId},
          ${tenantId}::uuid,
          ${randomUUID()}::uuid,
          ${`membership_${randomUUID()}`},
          ${admin.id},
          ${adminEmail}::citext,
          ${`invitation_${randomUUID()}`},
          ${tokenHash},
          ${expiresAt}::timestamptz,
          ${randomUUID()}::uuid
        )
      `;
    } catch (error) {
      this.translateDatabaseError(error);
    }

    const invitation = rows[0];
    if (!invitation) {
      throw new NotFoundException('Company not found.');
    }
    await this.mail.sendInvitation(
      adminEmail,
      invitation.tenant_slug,
      rawToken,
    );
    return {
      id: invitation.invitation_id,
      expiresAt: invitation.expires_at,
      email: adminEmail,
    };
  }

  async resendTenantAdminInvitation(
    principal: PlatformAuthenticatedContext,
    tenantId: string,
  ) {
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();
    let rows: ResentInvitationRow[];
    try {
      rows = await this.database.$queryRaw<ResentInvitationRow[]>`
        SELECT * FROM humora_app.platform_resend_tenant_admin_invitation(
          ${principal.userId},
          ${tenantId}::uuid,
          ${tokenHash},
          ${expiresAt}::timestamptz,
          ${randomUUID()}::uuid
        )
      `;
    } catch (error) {
      this.translateDatabaseError(error);
    }
    const invitation = rows[0];
    if (!invitation) {
      throw new NotFoundException(
        'No pending Tenant Admin invitation exists for this company.',
      );
    }

    await this.mail.sendInvitation(
      invitation.email,
      invitation.tenant_slug,
      rawToken,
    );
    return {
      id: invitation.invitation_id,
      expiresAt: invitation.expires_at,
    };
  }

  private slugBase(companyName: string): string {
    const normalized = companyName
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/g, '');
    return normalized || 'company';
  }

  private translateDatabaseError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2010' &&
      typeof error.meta?.code === 'string'
    ) {
      if (error.meta.code === 'P0002') {
        throw new NotFoundException('Company or pending invitation not found.');
      }
      if (error.meta.code === '23505') {
        throw new ConflictException(
          'A company or Tenant Admin membership already exists.',
        );
      }
      if (error.meta.code === '22023') {
        throw new BadRequestException(
          'The company or Tenant Admin details are not eligible.',
        );
      }
    }
    throw error;
  }
}
