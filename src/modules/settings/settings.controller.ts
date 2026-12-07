import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { getSettingsSchema, type GetSettingsQuery } from './dto/get-settings.dto.js';
import { updateSettingsSchema, type UpdateSettingsDto } from './dto/update-settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('platform-settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  find(@Query({ schema: getSettingsSchema }) query: GetSettingsQuery) {
    return this.settingsService.getForAdmin(query);
  }

  @Patch()
  update(@Body({ schema: updateSettingsSchema }) dto: UpdateSettingsDto) {
    return this.settingsService.updateSettings(dto);
  }
}
