import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUrl,
  IsDateString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class CreateCompanyDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  companyName!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  adminName!: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(320)
  adminEmail!: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @Matches(/^\+?[0-9 ()-]{7,22}$/)
  @Matches(/(?:[0-9][ ()-]*){7}/)
  adminMobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  companyType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  industryType?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  registrationNumber?: string;

  @IsOptional()
  @IsDateString()
  incorporationDate?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(300)
  website?: string;

  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  companyEmail?: string;

  @IsOptional()
  @Matches(/^\+?[0-9 ()-]{7,22}$/)
  @Matches(/(?:[0-9][ ()-]*){7}/)
  companyMobile?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  addressLine1?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  addressLine2?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  addressLine3?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  country?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  pincode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  gstin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  pan?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  msme?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  pin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  tan?: string;

  @IsOptional()
  @IsIn(['email', 'mobile'])
  verificationChannel?: 'email' | 'mobile';

  @IsOptional()
  @IsIn(['123456'])
  otp?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password?: string;

  @IsOptional()
  @IsIn(['FREE'])
  plan?: 'FREE';
}

export class InviteTenantAdminDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  adminName!: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsEmail()
  @MaxLength(320)
  adminEmail!: string;

  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim() || undefined : value,
  )
  @IsOptional()
  @Matches(/^\+?[0-9 ()-]{7,22}$/)
  @Matches(/(?:[0-9][ ()-]*){7}/)
  adminMobile?: string;
}

export class UpdateCompanyStatusDto {
  @IsIn(['ACTIVE', 'SUSPENDED'])
  status!: 'ACTIVE' | 'SUSPENDED';
}
