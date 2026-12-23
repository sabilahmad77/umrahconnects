import { BadRequestException } from '@nestjs/common';

/** A return date before the departure date is refused (400) instead of stored. */
export function assertDateOrder(departure?: string | Date | null, ret?: string | Date | null) {
  if (departure && ret && new Date(ret).getTime() < new Date(departure).getTime()) {
    throw new BadRequestException('The return date cannot be before the departure date');
  }
}
