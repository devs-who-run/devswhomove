-- Optional step count for walking activities.
ALTER TABLE activities ADD COLUMN steps INTEGER CHECK (steps BETWEEN 0 AND 1000000);
