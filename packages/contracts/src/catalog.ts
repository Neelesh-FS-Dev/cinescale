import { z } from 'zod';

import { seatCategorySchema, showSeatStatusSchema } from './booking';

export const movieSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  synopsis: z.string(),
  durationMinutes: z.number().int().positive(),
  language: z.string(),
  genres: z.array(z.string()),
  certificate: z.string(),
  releaseDate: z.string(),
});
export type Movie = z.infer<typeof movieSchema>;

export const showtimeSchema = z.object({
  id: z.uuid(),
  startsAt: z.iso.datetime(),
  screenName: z.string(),
  availableSeats: z.number().int().nonnegative(),
  totalSeats: z.number().int().nonnegative(),
});
export type Showtime = z.infer<typeof showtimeSchema>;

export const theatreShowtimesSchema = z.object({
  theatre: z.object({
    id: z.uuid(),
    name: z.string(),
    city: z.string(),
    address: z.string(),
  }),
  shows: z.array(showtimeSchema),
});
export type TheatreShowtimes = z.infer<typeof theatreShowtimesSchema>;

export const seatMapSeatSchema = z.object({
  /** Seat (layout) id. Use this when reserving. */
  seatId: z.uuid(),
  row: z.string(),
  number: z.number().int().positive(),
  category: seatCategorySchema,
  priceMinor: z.number().int().positive(),
  status: showSeatStatusSchema,
});
export type SeatMapSeat = z.infer<typeof seatMapSeatSchema>;

export const seatMapSchema = z.object({
  showId: z.uuid(),
  movieTitle: z.string(),
  screenName: z.string(),
  theatreName: z.string(),
  startsAt: z.iso.datetime(),
  rows: z.array(z.string()),
  seats: z.array(seatMapSeatSchema),
  /** Server time at which the snapshot was taken; clients use it to age holds. */
  serverTime: z.iso.datetime(),
});
export type SeatMap = z.infer<typeof seatMapSchema>;
