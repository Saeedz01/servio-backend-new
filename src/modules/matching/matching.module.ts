import { Global, Module } from '@nestjs/common';
import { JobAlertsService } from './job-alerts.service.js';
import { MatchingService } from './matching.service.js';

@Global()
@Module({ providers: [MatchingService, JobAlertsService], exports: [MatchingService, JobAlertsService] })
export class MatchingModule {}
