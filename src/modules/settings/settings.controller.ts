import { Body, Controller, Get, Patch, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { getSettingsSchema, type GetSettingsQuery } from './dto/get-settings.dto.js';
import { updateSettingsSchema, type UpdateSettingsDto } from './dto/update-settings.dto.js';
import { SettingsService } from './settings.service.js';

@Controller('platform-settings')
export class SettingsController {
  constructor(private readonly settingsService: SettingsService) {}

  @Get()
  @RequireRole('admin')
  @Identity({ query: { adminId: 'userId' } })
  find(@Query({ schema: getSettingsSchema }) query: GetSettingsQuery) {
    return this.settingsService.getForAdmin(query);
  }

  // Coin packs, bid prices and bid rules: shown on the pricing page
  // before sign-up, so public.
  @Public()
  @Get('economy')
  economy() {
    return this.settingsService.getEconomy();
  }

  @Patch()
  @RequireRole('admin')
  @Identity({ body: { adminId: 'userId' } })
  update(@Body({ schema: updateSettingsSchema }) dto: UpdateSettingsDto) {
    return this.settingsService.updateSettings(dto);
  }
}
