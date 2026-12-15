-- v8: fix breeding_events security rules.
-- The old rules compared animals.id = animals.dam_id inside the sub-query (the animal's own dam),
-- instead of the breeding event's dam_id, so nothing could ever be read or written.
drop policy if exists "members view breeding_events" on breeding_events;
drop policy if exists "admin insert breeding_events" on breeding_events;
drop policy if exists "admin update breeding_events" on breeding_events;
drop policy if exists "admin delete breeding_events" on breeding_events;
create policy "members view breeding_events" on breeding_events for select
  using (is_establishment_member((select a.establishment_id from animals a where a.id = breeding_events.dam_id)));
create policy "admin insert breeding_events" on breeding_events for insert
  with check (is_establishment_admin((select a.establishment_id from animals a where a.id = breeding_events.dam_id)));
create policy "admin update breeding_events" on breeding_events for update
  using (is_establishment_admin((select a.establishment_id from animals a where a.id = breeding_events.dam_id)))
  with check (is_establishment_admin((select a.establishment_id from animals a where a.id = breeding_events.dam_id)));
create policy "admin delete breeding_events" on breeding_events for delete
  using (is_establishment_admin((select a.establishment_id from animals a where a.id = breeding_events.dam_id)));
