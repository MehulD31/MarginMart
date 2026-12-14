-- Known stops for the trucks (owner, 14 Dec 2026: "fix" the Vehicle 3 alerts). On 13 Dec Vehicle 3 sent 7 "30-54 minute se ek
-- jagah khadi hai" alerts, all from one spot 1.5 km from the godown (21.2237, 81.3920). Over 30 days Vehicle 3 was there on 4
-- days at all hours (00:52-22:52) and the other two trucks stop there too: a regular parking / charging place, not a problem.
-- The fleet poller reads this list and sends no long-stop alert within radius_m (default 200 m) of a place.
-- To add one: append {"name": ..., "lat": ..., "lng": ..., "radius_m": 200} to settings.fleet_places.
alter table public.settings add column if not exists fleet_places jsonb not null default '[]'::jsonb;
update public.settings set fleet_places = '[{"name": "Regular stop (Vehicle 3 parks here)", "lat": 21.2237, "lng": 81.3920, "radius_m": 200}]'::jsonb
 where fleet_places = '[]'::jsonb;
