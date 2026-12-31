import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { hashPassword } from 'better-auth/crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../../config/environment.validation.js';
import type { PlatformAuthenticatedContext } from '../../auth/auth-context.js';
import {
  createInvitationToken,
  findOrCreateUser,
} from '../../auth/auth.helpers.js';
import { AuthDatabaseService } from '../../database/auth-database.service.js';
import { RedisService } from '../../redis/redis.service.js';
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
    private readonly config: ConfigService<EnvironmentVariables, true>,
    private readonly redis: RedisService,
  ) {}

  private async invalidatePlatformCache(): Promise<void> {
    await this.redis.delete(
      'platform-admin:companies:v1',
      'platform-admin:dashboard:v1',
    );
  }

  private get approveImmediately(): boolean {
    return (
      this.config.get('NODE_ENV', { infer: true }) === 'development' ||
      this.config.get('ENABLE_FIXED_OTP', { infer: true })
    );
  }

  private async approveInvitation(
    transaction: Prisma.TransactionClient,
    tokenHash: string,
    email: string,
  ): Promise<void> {
    const accepted = await transaction.$queryRaw<{ membership_id: string }[]>`
      SELECT membership_id
      FROM humora_app.accept_tenant_invitation(
        ${tokenHash}, ${email}::citext
      )
    `;
    if (!accepted.length) {
      throw new BadRequestException(
        'Tenant Admin invitation could not be approved.',
      );
    }
  }

  async listCompanies() {
    const cached = await this.redis.getJson<Awaited<ReturnType<PlatformAdminService['listCompaniesFromDatabase']>>>(
      'platform-admin:companies:v1',
    );
    if (cached) return cached;
    const result = await this.listCompaniesFromDatabase();
    await this.redis.setJson('platform-admin:companies:v1', result, 30);
    return result;
  }

  private async listCompaniesFromDatabase() {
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

  async dashboard() {
    const cached = await this.redis.getJson<Awaited<ReturnType<PlatformAdminService['dashboardFromDatabase']>>>(
      'platform-admin:dashboard:v1',
    );
    if (cached) return cached;
    const result = await this.dashboardFromDatabase();
    await this.redis.setJson('platform-admin:dashboard:v1', result, 30);
    return result;
  }

  private async dashboardFromDatabase() {
    const [employees, users, activity] = await Promise.all([
      this.database.$queryRaw<{ tenant_id: string; employee_count: number }[]>`
        SELECT * FROM humora_app.platform_employee_counts()
      `,
      this.database.$queryRaw<{ count: number }[]>`
        SELECT humora_app.platform_active_users() AS count
      `,
      this.database.$queryRaw<
        {
          id: string;
          action: string;
          target_tenant_id: string | null;
          created_at: Date;
          metadata: { status?: string } | null;
        }[]
      >`
        SELECT id, action, target_tenant_id, created_at, metadata
        FROM public.system_audit_events
        WHERE action IN ('system.tenants.created', 'system.tenants.admin_invited',
          'system.tenants.invitation_resent', 'system.tenants.status_updated')
        ORDER BY created_at DESC, id DESC LIMIT 8
      `,
    ]);
    return {
      employeeCounts: employees.map((row) => ({
        companyId: row.tenant_id,
        count: row.employee_count,
      })),
      activeUsers: users[0].count,
      activity: activity.map((row) => ({
        id: row.id,
        action: row.action,
        companyId: row.target_tenant_id,
        createdAt: row.created_at,
        status: row.metadata?.status,
      })),
    };
  }

  private paymentDetails(input: CreateCompanyDto) {
    if (
      !input.plan ||
      input.plan === 'FREE' ||
      !input.billingCycle ||
      !input.employeeCount
    ) {
      throw new BadRequestException(
        'Select a paid plan, billing cycle and employee count.',
      );
    }
    const prices = {
      STANDARD: { MONTHLY: 2000, ANNUAL: 22000 },
      PREMIUM: { MONTHLY: 3000, ANNUAL: 30000 },
    };
    return {
      amount:
        Math.ceil(input.employeeCount / 10) *
        prices[input.plan][input.billingCycle] *
        100,
      fingerprint: createHash('sha256')
        .update(
          JSON.stringify([
            input.companyName.trim(),
            input.adminEmail.trim().toLowerCase(),
            input.plan,
            input.billingCycle,
            input.employeeCount,
          ]),
        )
        .digest('hex'),
    };
  }

  private razorpayCredentials() {
    const key = process.env.RAZORPAY_KEY_ID;
    const secret = process.env.RAZORPAY_KEY_SECRET;
    if (!key || !secret)
      throw new ServiceUnavailableException('Razorpay is not configured.');
    return { key, secret };
  }

  private async razorpay<T>(path: string, body?: object): Promise<T> {
    const { key, secret } = this.razorpayCredentials();
    try {
      const response = await fetch('https://api.razorpay.com/v1/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization:
            'Basic ' + Buffer.from(key + ':' + secret).toString('base64'),
          'Content-Type': 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error('Razorpay request failed');
      return (await response.json()) as T;
    } catch {
      throw new ServiceUnavailableException(
        'Unable to contact Razorpay. Please retry.',
      );
    }
  }

  private validateRegistration(input: CreateCompanyDto) {
    const onboarding =
      input.password !== undefined ||
      input.plan !== undefined ||
      input.verificationChannel !== undefined ||
      input.otp !== undefined;
    if (
      onboarding &&
      (!input.password ||
        input.otp !== '123456' ||
        !input.verificationChannel ||
        !input.plan ||
        !input.adminMobile ||
        !input.companyType ||
        !input.industryType ||
        !input.incorporationDate ||
        !input.website ||
        !input.companyEmail ||
        !input.companyMobile ||
        !input.addressLine1 ||
        !input.country ||
        !input.state ||
        !input.city ||
        !input.pincode ||
        !input.gstin ||
        !input.pan ||
        !input.pin ||
        !input.tan)
    ) {
      throw new BadRequestException(
        'Complete all required registration details and verify the username.',
      );
    }
    if (
      [input.addressLine1, input.addressLine2, input.addressLine3]
        .filter(Boolean)
        .join(', ').length > 500
    ) {
      throw new BadRequestException('Company address is too long.');
    }
    return onboarding;
  }

  async createPaymentOrder(
    principal: PlatformAuthenticatedContext,
    input: CreateCompanyDto,
  ) {
    this.validateRegistration(input);
    const existing = await this.database.user.findUnique({
      where: { email: input.adminEmail.trim().toLowerCase() },
      select: { id: true },
    });
    if (existing)
      throw new ConflictException('An account with this email already exists.');
    const { amount, fingerprint } = this.paymentDetails(input);
    const order = await this.razorpay<{ id: string }>('orders', {
      amount,
      currency: 'INR',
      receipt: randomUUID(),
      notes: { actor: principal.userId, fingerprint },
    });
    return {
      orderId: order.id,
      amount,
      currency: 'INR',
      key: this.razorpayCredentials().key,
    };
  }

  private async verifyPayment(
    principal: PlatformAuthenticatedContext,
    input: CreateCompanyDto,
  ) {
    const { amount, fingerprint } = this.paymentDetails(input);
    const { razorpayOrderId, razorpayPaymentId, razorpaySignature } = input;
    if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
      throw new BadRequestException('Payment verification is required.');
    }
    const order = await this.razorpay<{
      id: string;
      amount: number;
      currency: string;
      notes: { actor: string; fingerprint: string };
    }>('orders/' + razorpayOrderId);
    const expected = createHmac('sha256', this.razorpayCredentials().secret)
      .update(order.id + '|' + razorpayPaymentId)
      .digest();
    const signature = Buffer.from(razorpaySignature, 'hex');
    if (
      signature.length !== expected.length ||
      !timingSafeEqual(signature, expected) ||
      order.notes?.actor !== principal.userId ||
      order.notes?.fingerprint !== fingerprint ||
      order.amount !== amount ||
      order.currency !== 'INR'
    ) {
      throw new BadRequestException('Payment verification failed.');
    }
    const payment = await this.razorpay<{
      id: string;
      order_id: string;
      amount: number;
      currency: string;
      status: string;
      amount_refunded: number;
    }>('payments/' + razorpayPaymentId);
    if (
      payment.order_id !== order.id ||
      payment.amount !== amount ||
      payment.currency !== 'INR' ||
      payment.status !== 'captured' ||
      payment.amount_refunded !== 0
    ) {
      throw new BadRequestException(
        'Payment has not been captured. Please retry verification.',
      );
    }
    return { orderId: order.id, paymentId: payment.id, amount };
  }

  async createCompany(
    principal: PlatformAuthenticatedContext,
    input: CreateCompanyDto,
  ) {
    const companyName = input.companyName.trim();
    const adminEmail = input.adminEmail.trim().toLowerCase();
    const onboarding = this.validateRegistration(input);
    const payment =
      input.plan && input.plan !== 'FREE'
        ? await this.verifyPayment(principal, input)
        : null;
    const passwordHash = input.password
      ? await hashPassword(input.password)
      : null;
    const approveImmediately = this.approveImmediately || onboarding;
    const existingAdmin = onboarding
      ? null
      : await findOrCreateUser(this.database, adminEmail, input.adminName);
    const tenantId = randomUUID();
    const slug = `${this.slugBase(companyName)}-${tenantId.slice(0, 8)}`;
    const membershipId = `membership_${randomUUID()}`;
    const invitationId = `invitation_${randomUUID()}`;
    const branchId = randomUUID();
    const auditId = randomUUID();
    const { rawToken, tokenHash, expiresAt } = createInvitationToken();

    let rows: CompanyStatusRow[];
    try {
      rows = await this.database.$transaction(async (transaction) => {
        const admin =
          existingAdmin ??
          (await transaction.user.create({
            data: {
              email: adminEmail,
              name: input.adminName,
              emailVerified: input.verificationChannel === 'email',
            },
            select: { id: true },
          }));

        const created = await transaction.$queryRaw<CompanyStatusRow[]>`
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
        if (payment && created.length) {
          await transaction.$executeRaw`
            INSERT INTO public.company_payments (order_id, payment_id, tenant_id, amount, plan, billing_cycle, employee_count)
            VALUES (${payment.orderId}, ${payment.paymentId}, ${tenantId}::uuid, ${payment.amount}, ${input.plan}, ${input.billingCycle}, ${input.employeeCount})
          `;
        }
        if (created.length && input.adminMobile) {
          await this.registerAdminMobile(
            transaction,
            admin.id,
            input.adminMobile,
          );
        }
        if (onboarding && created.length && passwordHash) {
          const registration = {
            companyType: input.companyType,
            industryType: input.industryType,
            registrationNumber: input.registrationNumber,
            incorporationDate: input.incorporationDate,
            addressLine1: input.addressLine1,
            addressLine2: input.addressLine2,
            addressLine3: input.addressLine3,
            country: input.country,
            state: input.state,
            city: input.city,
            pincode: input.pincode,
            gstin: input.gstin,
            pan: input.pan,
            msme: input.msme,
            pin: input.pin,
            tan: input.tan,
            verificationChannel: input.verificationChannel,
            plan: input.plan,
            billingCycle: input.billingCycle,
            employeeCount: input.employeeCount,
            ownerEmail: adminEmail,
            ownerName: input.adminName,
            ownerMobile: input.adminMobile,
          };
          const address = [
            input.addressLine1,
            input.addressLine2,
            input.addressLine3,
          ]
            .filter(Boolean)
            .join(', ');
          if (address.length > 500)
            throw new BadRequestException('Company address is too long.');
          await transaction.$executeRaw`
            SELECT humora_app.platform_save_company_registration(
              ${tenantId}::uuid, ${JSON.stringify(registration)}::jsonb,
              ${input.companyEmail}, ${input.companyMobile}, ${input.website}, ${address}
            )
          `;
          await transaction.account.create({
            data: {
              id: randomUUID(),
              accountId: admin.id,
              providerId: 'credential',
              userId: admin.id,
              password: passwordHash,
            },
          });
        }
        if (approveImmediately && created.length) {
          await this.approveInvitation(transaction, tokenHash, adminEmail);
        }
        return created;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
    const company = rows[0];
    if (!company) {
      throw new Error('Company provisioning returned no result.');
    }
    await this.invalidatePlatformCache();

    let invitationSent = false;
    if (!approveImmediately) {
      try {
        await this.mail.sendInvitation(adminEmail, slug, rawToken);
        invitationSent = true;
      } catch {
        // Provisioning has committed. The pending invitation can be resent.
      }
    }
    return {
      ...company,
      adminEmail,
      invitationExpiresAt: approveImmediately ? null : expiresAt,
      adminApproved: approveImmediately,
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
    await this.invalidatePlatformCache();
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
      rows = await this.database.$transaction(async (transaction) => {
        const created = await transaction.$queryRaw<InvitationRow[]>`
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
        if (created.length && input.adminMobile) {
          await this.registerAdminMobile(
            transaction,
            admin.id,
            input.adminMobile,
          );
        }
        if (this.approveImmediately && created.length) {
          await this.approveInvitation(transaction, tokenHash, adminEmail);
        }
        return created;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }

    const invitation = rows[0];
    if (!invitation) {
      throw new NotFoundException('Company not found.');
    }
    await this.invalidatePlatformCache();
    if (!this.approveImmediately) {
      await this.mail.sendInvitation(
        adminEmail,
        invitation.tenant_slug,
        rawToken,
      );
    }
    return {
      id: invitation.invitation_id,
      expiresAt: this.approveImmediately ? null : invitation.expires_at,
      adminApproved: this.approveImmediately,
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
      rows = await this.database.$transaction(async (transaction) => {
        const created = await transaction.$queryRaw<ResentInvitationRow[]>`
        SELECT * FROM humora_app.platform_resend_tenant_admin_invitation(
          ${principal.userId},
          ${tenantId}::uuid,
          ${tokenHash},
          ${expiresAt}::timestamptz,
          ${randomUUID()}::uuid
        )
        `;
        if (this.approveImmediately && created.length) {
          await this.approveInvitation(
            transaction,
            tokenHash,
            created[0].email,
          );
        }
        return created;
      });
    } catch (error) {
      this.translateDatabaseError(error);
    }
    const invitation = rows[0];
    if (!invitation) {
      throw new NotFoundException(
        'No pending Tenant Admin invitation exists for this company.',
      );
    }
    await this.invalidatePlatformCache();

    if (!this.approveImmediately) {
      await this.mail.sendInvitation(
        invitation.email,
        invitation.tenant_slug,
        rawToken,
      );
    }
    return {
      id: invitation.invitation_id,
      expiresAt: this.approveImmediately ? null : invitation.expires_at,
      adminApproved: this.approveImmediately,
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

  private async registerAdminMobile(
    transaction: Prisma.TransactionClient,
    userId: string,
    mobile: string,
  ) {
    const loginMobile = mobile.replace(/[^0-9]/g, '');
    const result = await transaction.user.updateMany({
      where: { id: userId, OR: [{ loginMobile: null }, { loginMobile }] },
      data: { loginMobile },
    });
    if (!result.count)
      throw new ConflictException(
        'This administrator already has a different registered mobile number.',
      );
  }

  private translateDatabaseError(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(
        'The email or mobile number is already registered.',
      );
    }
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
