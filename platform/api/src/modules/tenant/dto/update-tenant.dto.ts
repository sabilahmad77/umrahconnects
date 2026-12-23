import { ArrayMaxSize, ArrayMinSize, IsArray, IsOptional, IsUrl, Matches, MaxLength, ValidateNested } from 'class-validator';
import { IntersectionType, PartialType, PickType } from '@nestjs/mapped-types';
import { Type } from 'class-transformer';
import { CreateTenantDto } from './create-tenant.dto';
import { KycDocumentRefDto } from '../../admin/dto/admin.dto';
import { REVIEWED_DETAILS } from '../organization-details';

/** The details a reviewer verified. Null clears an optional one. */
class ReviewedDetailsDto extends PartialType(PickType(CreateTenantDto, REVIEWED_DETAILS)) {}

class ContactDetailsDto extends PartialType(PickType(CreateTenantDto, ['email'] as const)) {
  @IsOptional() @Matches(/^\+[1-9]\d{6,14}$/, { message: 'Phone must be E.164 format' }) phone?: string;
  @IsOptional() @IsUrl({ require_protocol: true, protocols: ['http', 'https'] }) @MaxLength(255) website?: string;
}

export class UpdateTenantDto extends IntersectionType(ReviewedDetailsDto, ContactDetailsDto) {}

/** A change to verified details, with at least one document that supports it. */
export class OrganizationChangeDto extends ReviewedDetailsDto {
  @IsArray()
  @ArrayMinSize(1, { message: 'Upload at least one document that supports the change' })
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => KycDocumentRefDto)
  documents!: KycDocumentRefDto[];
}
