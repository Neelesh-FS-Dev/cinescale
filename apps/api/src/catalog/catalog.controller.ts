import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { z } from 'zod';

import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CatalogService } from './catalog.service';

const cityQuery = z.string().trim().min(1).max(80).optional();

const listQuerySchema = z.object({ city: cityQuery });
const showtimesQuerySchema = z.object({
  city: cityQuery,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
});

@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  @Get('movies')
  list(@Query(new ZodValidationPipe(listQuerySchema)) query: z.infer<typeof listQuerySchema>) {
    return this.catalog.listMovies(query.city);
  }

  @Get('movies/:movieId')
  get(@Param('movieId', ParseUUIDPipe) movieId: string) {
    return this.catalog.getMovie(movieId);
  }

  @Get('movies/:movieId/showtimes')
  showtimes(
    @Param('movieId', ParseUUIDPipe) movieId: string,
    @Query(new ZodValidationPipe(showtimesQuerySchema)) query: z.infer<typeof showtimesQuerySchema>,
  ) {
    return this.catalog.showtimes(movieId, query.date, query.city);
  }

  @Get('shows/:showId/seat-map')
  seatMap(@Param('showId', ParseUUIDPipe) showId: string) {
    return this.catalog.seatMap(showId);
  }
}
