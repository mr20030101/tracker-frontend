-- ============================================================================================
-- Contributors were uploading the same attendance photo every day. api/attendance-photo now keeps
-- each photo's fingerprint (a 32x24 grey thumbnail, base64; see src/lib/photoFingerprint.ts) and
-- refuses a photo that matches one the same contributor uploaded on an earlier day. Photos from
-- before this have no fingerprint, so the check starts with the first photo taken after it.
-- Run before deploying the app version that writes this column.
-- ============================================================================================

alter table public.attendance_photo_uploads
  add column if not exists fingerprint text check (char_length(fingerprint) <= 2048);
