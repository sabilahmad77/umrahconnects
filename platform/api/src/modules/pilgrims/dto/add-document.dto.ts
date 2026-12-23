import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsOptional, IsUUID } from 'class-validator';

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

/** The fields sent beside the file. */
export class AddDocumentDto {
  @ApiProperty({ enum: DocumentType })
  @IsEnum(DocumentType)
  type: DocumentType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  expiresAt?: string;

  @ApiPropertyOptional({ description: 'The document of this traveler that the new file takes the place of' })
  @IsOptional()
  @IsUUID()
  replacesId?: string;
}
