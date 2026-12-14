import type { Job, JobStatus } from '@prisma/client';

// The value a seeker's phone takes in every job response. The real
// number is returned only by POST /jobs/:id/reveal, after the
// provider spends 1 token (see jobs.service.ts) — the same sentinel
// the bookings mapper uses while a booking is locked.
export const MASKED_PHONE = 'masked';

// What the API returns for a job: the database row, plus the seeker
// who posted it and the category it belongs to. No password, ever —
// and the seeker's phone is always MASKED_PHONE here, even for the
// seeker who posted the job: the API carries no caller identity, so
// it cannot tell the seeker from a provider.
export interface JobEntity {
  id: string;
  seekerId: string;
  seeker: { id: string; name: string; phone: string };
  categoryId: string;
  category: { id: string; slug: string; name: string };
  title: string;
  description: string;
  address: string;
  latitude: number;
  longitude: number;
  locationName: string;
  status: JobStatus;
  requestedAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

type JobRow = Job & {
  seeker: { id: string; name: string; phone: string };
  category: { id: string; slug: string; name: string };
};

// Converts a database row (with its seeker and category loaded) into
// the shape the API returns. The seeker's real phone is replaced by
// MASKED_PHONE: only the reveal endpoint may return real digits.
export function toJobEntity(job: JobRow): JobEntity {
  return {
    id: job.id,
    seekerId: job.seekerId,
    seeker: { id: job.seeker.id, name: job.seeker.name, phone: MASKED_PHONE },
    categoryId: job.categoryId,
    category: job.category,
    title: job.title,
    description: job.description,
    address: job.address,
    latitude: job.latitude,
    longitude: job.longitude,
    locationName: job.locationName ?? '',
    status: job.status,
    requestedAt: job.requestedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}
