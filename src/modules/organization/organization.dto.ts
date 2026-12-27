import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsString,
  Matches,
  MaxLength,
  IsOptional,
  IsEmail,
  IsUrl,
  IsTimeZone,
  IsDateString,
  IsArray,
  ArrayUnique,
  IsUUID,
  ArrayMinSize,
  ArrayMaxSize,
  IsInt,
  Min,
  Max,
  IsLocale,
  ValidateIf,
} from 'class-validator';

const code = /^[A-Z0-9][A-Z0-9_-]{0,63}$/;
const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
function clean({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : value;
}
function upper({ value }: { value: unknown }) {
  return typeof value === 'string' ? value.trim().toUpperCase() : value;
}
class NamedDto {
  @Transform(clean)
  @IsString()
  @Matches(/\S/, { message: 'Name is required.' })
  @MaxLength(160)
  name!: string;
}
export class ProfileDto extends NamedDto {
  @IsOptional() @IsString() @MaxLength(200) legalName?: string;
  @IsOptional() @IsEmail() @MaxLength(320) contactEmail?: string;
  @IsOptional()
  @Matches(/^(?=(?:\D*\d){5})[+0-9 ().-]{5,32}$/, {
    message: 'Enter a valid contact number.',
  })
  contactNumber?: string;
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  website?: string;
  @IsOptional() @IsString() @MaxLength(500) address?: string;
  @IsLocale() @MaxLength(16) locale!: string;
  @IsTimeZone() @MaxLength(64) timeZone!: string;
}
class ReferenceDto extends NamedDto {
  @ValidateIf((_, value) => value !== undefined) @IsBoolean() active?: boolean;
}
export class BankDto extends ReferenceDto {
  @Transform(upper)
  @IsOptional()
  @Matches(code, { message: 'Enter a valid bank code.' })
  code?: string;
}
export class EmploymentTypeDto extends BankDto {
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
export class MasterDto extends ReferenceDto {
  @Transform(upper)
  @Matches(code, {
    message:
      'Code must start with a letter or digit and contain only letters, numbers, underscores or hyphens.',
  })
  code!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
}
export class EmployeeLookupDto extends MasterDto {
  @IsOptional() @IsUUID('4') bankId?: string;
  @IsOptional() @IsUUID('4') parentId?: string;
}
export class ShiftDto extends MasterDto {
  @Matches(clock, { message: 'Start time must use HH:mm.' }) startTime!: string;
  @Matches(clock, { message: 'End time must use HH:mm.' }) endTime!: string;
}
export class HolidayDto extends NamedDto {
  @IsDateString({ strict: true }) @Matches(/^\d{4}-\d{2}-\d{2}$/) date!: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsBoolean() allBranches!: boolean;
  @IsArray() @ArrayUnique() @IsUUID('4', { each: true }) branchIds!: string[];
}
export class WeeklyOffDto {
  @IsOptional() @IsUUID('4') branchId?: string | null;
  @IsArray()
  @ArrayUnique()
  @ArrayMinSize(1)
  @ArrayMaxSize(6)
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(7, { each: true })
  days!: number[];
}
