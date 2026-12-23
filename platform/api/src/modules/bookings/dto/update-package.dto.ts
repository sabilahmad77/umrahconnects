import { PartialType } from '@nestjs/swagger';
import { EditVersion } from '../../../common/edit-version';
import { CreatePackageDto } from './create-package.dto';

export class UpdatePackageDto extends PartialType(CreatePackageDto) {
  @EditVersion() rowVersion?: number;
}
