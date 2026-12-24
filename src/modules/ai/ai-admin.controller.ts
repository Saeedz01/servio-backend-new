import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequireRole } from '../../common/auth/identity.decorator.js';
import { AiAdminService } from './ai-admin.service.js';

const status = z.enum(['SUGGESTED', 'APPROVED', 'REJECTED']);
const listSchema = z.object({ status: status.default('SUGGESTED') });
const reviewSchema = z.object({ status });
const addWordSchema = z.object({
  term: z.string().trim().min(1).max(60),
  meaning: z.string().trim().min(1).max(200),
  categorySlug: z.string().trim().max(60).nullable().optional(),
});
const reviewWordSchema = z.object({
  status,
  meaning: z.string().trim().min(1).max(200).optional(),
  categorySlug: z.string().trim().max(60).nullable().optional(),
});

@Controller('ai/admin')
@RequireRole('admin')
export class AiAdminController {
  constructor(private readonly admin: AiAdminService) {}

  @Get('overview')
  overview() {
    return this.admin.overview();
  }

  @Get('examples')
  examples(@Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.admin.listExamples(query.status);
  }

  @Patch('examples/:id')
  reviewExample(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: reviewSchema }) body: z.infer<typeof reviewSchema>) {
    return this.admin.reviewExample(id, body.status);
  }

  @Get('words')
  words(@Query({ schema: listSchema }) query: z.infer<typeof listSchema>) {
    return this.admin.listWords(query.status);
  }

  @Post('words')
  addWord(@Body({ schema: addWordSchema }) body: z.infer<typeof addWordSchema>) {
    return this.admin.addWord(body);
  }

  @Patch('words/:id')
  reviewWord(@Param('id', ParseUUIDPipe) id: string, @Body({ schema: reviewWordSchema }) body: z.infer<typeof reviewWordSchema>) {
    return this.admin.reviewWord(id, body);
  }
}
