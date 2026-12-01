-- Widen synthetic_objects to hold inbound writes for every OCPI module, not just sessions/cdrs.
-- The previous constraint is dropped and replaced; existing rows remain valid.
alter table lab_private.synthetic_objects
  drop constraint synthetic_objects_module_check;

alter table lab_private.synthetic_objects
  add constraint synthetic_objects_module_check
  check (module in ('locations', 'tariffs', 'tokens', 'sessions', 'cdrs', 'commands'));
