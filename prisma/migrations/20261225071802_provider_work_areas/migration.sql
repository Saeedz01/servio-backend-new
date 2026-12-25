-- CreateTable
CREATE TABLE "provider_areas" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "radius_km" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_areas_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "provider_areas_provider_id_idx" ON "provider_areas"("provider_id");

-- CreateIndex
CREATE INDEX "provider_areas_lat_lng_idx" ON "provider_areas"("lat", "lng");

-- AddForeignKey
ALTER TABLE "provider_areas" ADD CONSTRAINT "provider_areas_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
