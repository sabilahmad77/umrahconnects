import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';
import { CurrentUser } from '../../common/decorators/tenant.decorator';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { Principal } from '../auth/principal';
import { ContentFilterService } from './content-filter.service';

class AddBlockedTermDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(2, 100)
  term: string;
}

/** The list of refused words and phrases, maintained by platform moderators. */
@ApiTags('social')
@Controller({ path: 'social/blocked-terms', version: '1' })
@ApiBearerAuth()
export class ContentFilterController {
  constructor(private readonly service: ContentFilterService) {}

  @Get()
  @RequirePermissions('platform:user:manage')
  async list() {
    return { success: true, data: await this.service.list() };
  }

  @Post()
  @RequirePermissions('platform:user:manage')
  async add(@CurrentUser() user: Principal, @Body() dto: AddBlockedTermDto) {
    return { success: true, data: await this.service.add(user, dto.term) };
  }

  @Delete(':id')
  @RequirePermissions('platform:user:manage')
  async remove(@CurrentUser() user: Principal, @Param('id', ParseUUIDPipe) id: string) {
    return { success: true, data: await this.service.remove(user, id) };
  }
}
