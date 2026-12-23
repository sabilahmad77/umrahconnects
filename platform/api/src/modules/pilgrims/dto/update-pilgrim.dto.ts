import { PartialType } from '@nestjs/swagger';
import { EditVersion } from '../../../common/edit-version';
import { CreatePilgrimDto } from './create-pilgrim.dto';

export class UpdatePilgrimDto extends PartialType(CreatePilgrimDto) {
  @EditVersion() rowVersion?: number;
}
