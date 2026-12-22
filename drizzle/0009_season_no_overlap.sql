-- Seasons never overlap (docs/03 §season). Both days are inclusive: '[]'.
ALTER TABLE "season" ADD CONSTRAINT "season_no_overlap"
  EXCLUDE USING gist (daterange("starts_on", "ends_on", '[]') WITH &&);
