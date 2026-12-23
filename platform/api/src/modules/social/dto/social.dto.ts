import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEnum, IsIn, IsInt, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength, ValidateIf,
} from 'class-validator';
import { IsSafeLink } from '../../../common/validators/safe-link';
import { Transform, Type } from 'class-transformer';
import { PostType, PostVisibility } from '@prisma/client';
import { ROLE_CODES } from '../../rbac/catalog';
import { REPORT_REASONS, REPORT_STATUSES, REPORT_TARGET_TYPES, ReportTargetType } from '../social.service';

export const REACTION_TYPES = ['LIKE', 'SAVE', 'SHARE'];
export const AUDIENCE_LEVELS = ['PUBLIC', 'CONNECTIONS', 'PRIVATE'];

const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toUpperCase() : value);

// ── Feed ────────────────────────────────────────────────────────────────────
export class QueryFeedDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number = 20;
  @IsOptional() @IsEnum(PostType) type?: PostType;
  // Read the raw value: implicit conversion would turn the string 'false' into true.
  @IsOptional()
  @Transform(({ obj, key }) => obj[key] === true || obj[key] === 'true' || obj[key] === '1')
  @IsBoolean()
  followingOnly?: boolean;
  /** Only posts carrying this tag (with or without the leading #). */
  @IsOptional() @IsString() @MaxLength(50) tag?: string;
  /** Free-text search over post text and tags (case-insensitive, trimmed). */
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  search?: string;
}

// ── Posts ───────────────────────────────────────────────────────────────────
export class CreatePostDto {
  @IsOptional() @IsEnum(PostType) type?: PostType;
  /** `content` is what the clients send; `body` is the legacy alias. */
  @IsOptional() @IsString() @MaxLength(2000) content?: string;
  @IsOptional() @IsString() @MaxLength(2000) body?: string;
  @IsOptional() @IsEnum(PostVisibility) visibility?: PostVisibility;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @MaxLength(2048, { each: true }) mediaUrls?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(50, { each: true }) tags?: string[];
  @IsOptional() @IsString() @MaxLength(10) language?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsIn(ROLE_CODES, { each: true }) targetRoles?: string[];
}

export class UpdatePostDto {
  @IsOptional() @IsString() @MaxLength(2000) content?: string;
  @IsOptional() @IsString() @MaxLength(2000) body?: string;
  @IsOptional() @IsEnum(PostVisibility) visibility?: PostVisibility;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(50, { each: true }) tags?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsIn(ROLE_CODES, { each: true }) targetRoles?: string[];
}

export class CreateCommentDto {
  @IsOptional() @IsString() @MaxLength(1000) content?: string;
  @IsOptional() @IsString() @MaxLength(1000) body?: string;
  /** Reply to this comment (a reply to a reply is attached to its top-level comment). */
  @IsOptional() @IsUUID() parentId?: string;
}

export class UpdateCommentDto {
  @IsOptional() @IsString() @MaxLength(1000) content?: string;
  /** Alias of `content`. */
  @IsOptional() @IsString() @MaxLength(1000) body?: string;
}

export class QueryCommentsDto {
  /** List the replies to this top-level comment instead of the top-level comments. */
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number = 10;
}

export class QueryMessagesDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number = 50;
}

export class ReactDto {
  @IsOptional() @IsIn(REACTION_TYPES) type?: string;
  /** Alias of `type`. */
  @IsOptional() @IsIn(REACTION_TYPES) reaction?: string;
  /**
   * The state the client wants (true = reacted). Repeating the same request is
   * then harmless (a double click cannot undo itself). Omitted = toggle.
   */
  @IsOptional() @IsBoolean() active?: boolean;
}

export class SavePostDto {
  /** Desired state; omitted = toggle. */
  @IsOptional() @IsBoolean() saved?: boolean;
}

export class FollowDto {
  /** Desired state; omitted = toggle. */
  @IsOptional() @IsBoolean() following?: boolean;
}

// ── Account ─────────────────────────────────────────────────────────────────
export class UpdateSocialAccountDto {
  @IsOptional() @IsString() @MaxLength(100) displayName?: string;
  /** One line shown under the name, for example "Umrah operator, Makkah". Blank clears it. */
  @IsOptional() @IsString() @MaxLength(200) headline?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) bio?: string;
  @IsOptional() @IsSafeLink() avatarUrl?: string;
  @IsOptional() @IsSafeLink() coverUrl?: string;
  @IsOptional() @IsEnum(PostVisibility) privacyDefault?: PostVisibility;
  @IsOptional() @IsString() @MaxLength(40) phone?: string;
  @IsOptional() @IsString() @Matches(/^([A-Za-z]{2})?$/, { message: 'nationality must be an ISO-3166 alpha-2 code' }) nationality?: string;
  @IsOptional() @IsString() @MaxLength(100) city?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @MaxLength(50, { each: true }) travelInterests?: string[];
  @IsOptional() @ValidateIf((_, v) => v !== '') @IsDateString() preferredDateFrom?: string | null;
  @IsOptional() @ValidateIf((_, v) => v !== '') @IsDateString() preferredDateTo?: string | null;
  @IsOptional() @Transform(upper) @IsIn(AUDIENCE_LEVELS) profileVisibility?: string;
  @IsOptional() @Transform(upper) @IsIn(AUDIENCE_LEVELS) contactVisibility?: string;
}

// ── Messaging ───────────────────────────────────────────────────────────────
export class OpenConversationDto {
  @IsUUID() recipientUserId: string;
}

export class SendMessageDto {
  @IsOptional() @IsString() @MaxLength(4000) body?: string;
  /** Alias of `body`. */
  @IsOptional() @IsString() @MaxLength(4000) content?: string;
}

// ── Safety: reports and blocks (Google Play User Generated Content policy) ──
export class CreateReportDto {
  @IsIn([...REPORT_TARGET_TYPES]) targetType: ReportTargetType;
  @IsUUID() targetId: string;
  @IsIn([...REPORT_REASONS]) reason: string;
  @IsOptional() @IsString() @MaxLength(1000) note?: string;
}

export class QueryReportsDto {
  @IsOptional() @IsIn([...REPORT_STATUSES]) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page?: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number = 20;
}

export class ResolveReportDto {
  @IsIn(['actioned', 'dismissed']) status: 'actioned' | 'dismissed';
  /** Actioned only: hide the post or comment, delete the message, or suspend the user's social account. */
  @IsOptional() @IsBoolean() hideTarget?: boolean;
}

/** Undo of a removal or suspension; the reason goes to the audit log. */
export class RestoreReportDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString() @MinLength(3) @MaxLength(500) reason: string;
}

export class BlockUserDto {
  @IsUUID() userId: string;
}
