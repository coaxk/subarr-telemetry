-- 0007_subgen_worker_count.sql
--
-- subarr #674: an install can run several subgen workers.
--
--   subgen_worker_count  the number of subgen workers the install has
--                        configured, the primary included, whatever their
--                        state (1 = a single subgen, today's setup). NULL
--                        when the client is too old to send it or its worker
--                        list could not be read. Carries no URL, name or id.
ALTER TABLE pings ADD COLUMN subgen_worker_count INTEGER;
