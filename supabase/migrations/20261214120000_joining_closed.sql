-- Joining gets a third state, Closed (#44, ADR 0007): after Close Shop and after
-- the midnight close, a Shop takes no joins until its Owner presses Open Shop.
--
-- Alone in its migration because Postgres will not use a new enum value in the
-- transaction that adds it, and each migration is one transaction. The functions
-- that use it are in the next one.

alter type public.joining_state add value 'closed';
