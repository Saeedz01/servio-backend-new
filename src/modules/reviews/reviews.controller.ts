import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Identity, RequireRole } from '../../common/auth/identity.decorator.js';
import { Public } from '@nestjs/authentication';
import { createReviewSchema, type CreateReviewDto } from './dto/create-review.dto.js';
import { helpfulVoteSchema, type HelpfulVoteDto } from './dto/helpful-vote.dto.js';
import { ReviewsService } from './reviews.service.js';

@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Post()
  @RequireRole('seeker')
  @Identity({ body: { seekerId: 'userId' } })
  create(@Body({ schema: createReviewSchema }) dto: CreateReviewDto) {
    return this.reviewsService.create(dto);
  }

  @Public()
  @Get('provider/:providerId')
  findForProvider(@Param('providerId') providerId: string) {
    return this.reviewsService.findForProvider(providerId);
  }

  @Post(':id/helpful')
  @RequireRole('seeker')
  @Identity({ body: { seekerId: 'userId' } })
  helpful(@Param('id') id: string, @Body({ schema: helpfulVoteSchema }) dto: HelpfulVoteDto) {
    return this.reviewsService.helpful(id, dto);
  }
}
