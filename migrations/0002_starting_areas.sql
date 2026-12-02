-- Starting list of competency areas and providers (PLACEHOLDERS until HETMA finalizes
-- the list). Super admins can change all of it in Admin → Areas & providers.
-- Runs once, on a new database. Codes here are internal only (used to link providers).

insert or ignore into competency_areas (id, code, name, description, sort_order, created_at, updated_at)
with v(code, name, description, sort_order) as (values
  ('NET', 'Networking for AV', 'IP networking fundamentals for AV systems: VLANs, multicast, QoS, AV-over-IP.', 10),
  ('AUD', 'Audio systems & microphones', 'Wireless and wired microphones, DSP, loudspeakers and room audio.', 20),
  ('VID', 'Video & display systems', 'Displays, projection, signal distribution and switching.', 30),
  ('CTL', 'Control systems & programming', 'Room control platforms, touch panels and programming basics.', 40),
  ('CAP', 'Lecture capture & streaming', 'Recording, streaming and video platforms used in teaching.', 50),
  ('UC', 'Conferencing & unified communications', 'Zoom Rooms, Microsoft Teams Rooms and hybrid meeting spaces.', 60),
  ('SIG', 'Digital signage', 'Content management and signage players.', 70),
  ('SUP', 'Customer support & service management', 'Support center practice, ticketing and service management.', 80),
  ('DES', 'AV design & standards', 'Industry standards and AV system design.', 90),
  ('ADA', 'Accessibility & ADA compliance', 'Assistive listening, captioning and accessible room design.', 100))
select lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       code, name, description, sort_order, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from v;

insert or ignore into providers (id, name, created_at)
with v(name) as (values
  ('Netgear AV Academy'), ('Cisco Networking Academy'), ('Shure Audio Institute'), ('Biamp'), ('QSC Training'),
  ('Crestron'), ('Extron'), ('Panopto'), ('YuJa'), ('Kaltura'), ('Zoom'), ('Microsoft Teams Rooms'), ('Poly'),
  ('Four Winds Interactive'), ('Appspace'), ('HDI'), ('ITIL (PeopleCert)'), ('AVIXA'))
select lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2) || '-a' || substr(hex(randomblob(2)), 2) || '-' || hex(randomblob(6))),
       name, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  from v;

insert or ignore into provider_areas (provider_id, area_id)
with v(provider, code) as (values
  ('Netgear AV Academy', 'NET'), ('Cisco Networking Academy', 'NET'),
  ('Shure Audio Institute', 'AUD'), ('Biamp', 'AUD'), ('QSC Training', 'AUD'),
  ('Crestron', 'VID'), ('Extron', 'VID'), ('Crestron', 'CTL'), ('Extron', 'CTL'), ('QSC Training', 'CTL'),
  ('Panopto', 'CAP'), ('YuJa', 'CAP'), ('Kaltura', 'CAP'),
  ('Zoom', 'UC'), ('Microsoft Teams Rooms', 'UC'), ('Poly', 'UC'),
  ('Four Winds Interactive', 'SIG'), ('Appspace', 'SIG'),
  ('HDI', 'SUP'), ('ITIL (PeopleCert)', 'SUP'),
  ('AVIXA', 'DES'), ('AVIXA', 'ADA'))
select p.id, a.id from v join providers p on p.name = v.provider join competency_areas a on a.code = v.code;
