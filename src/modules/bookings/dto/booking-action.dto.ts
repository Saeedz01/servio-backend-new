import { z } from 'zod';

// Body for POST /bookings/:id/accept and POST /bookings/:id/decline:
// the provider who owns the booking's service.
export const bookingActionSchema = z.object({
  providerId: z.string().uuid('providerId must be a UUID.'),
});

export type BookingActionDto = z.infer<typeof bookingActionSchema>;
