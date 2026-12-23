import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength } from 'class-validator';

/** An http(s) link or a path on this server (`/uploads/…`); blank clears it. Never a script or data link. */
const SAFE_LINK = /^(https?:\/\/[^\s]+|\/(?!\/)[^\s]*)?$/i;

export const IsSafeLink = (options: { each?: boolean } = {}) =>
  applyDecorators(
    IsString(options),
    MaxLength(2048, options),
    Matches(SAFE_LINK, { ...options, message: '$property must be an http(s) link or a server path' }),
  );
