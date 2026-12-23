import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, IsUUID, MaxLength } from 'class-validator';

export class InviteMemberDto {
  @ApiProperty() @IsEmail() @MaxLength(255) email!: string;
  @ApiProperty() @IsUUID() roleId!: string;
}

export class MemberRoleDto {
  @ApiProperty() @IsUUID() roleId!: string;
}

/** In the body, never in a path or query, so it stays out of access logs and Referers. */
export class MemberInvitationTokenDto {
  @ApiProperty() @IsString() @MaxLength(200) token!: string;
}
