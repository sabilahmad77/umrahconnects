import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsString, IsNotEmpty, IsOptional, IsEnum, IsDateString, IsInt, Min, Max, MaxLength } from 'class-validator';
import { IsSafeLink } from '../../../common/validators/safe-link';

export enum DocumentType {
  PASSPORT = 'PASSPORT',
  VISA = 'VISA',
  VACCINATION = 'VACCINATION',
  MEDICAL = 'MEDICAL',
  PHOTO = 'PHOTO',
  MAHRAM_CERT = 'MAHRAM_CERT',
  NISNOMORCARD = 'NISNOMORCARD',
  OTHER = 'OTHER',
}

export class AddDocumentDto {
  @ApiProperty({ enum: DocumentType })
  @IsEnum(DocumentType)
  type: DocumentType;

  @ApiProperty()
  @IsSafeLink()
  @IsNotEmpty()
  fileUrl: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  fileName: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(2_147_483_647)
  fileSize?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  mimeType?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

}
