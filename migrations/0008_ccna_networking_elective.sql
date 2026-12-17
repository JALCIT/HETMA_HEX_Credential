-- CCNA (200-301) also counts as a HEx Networking elective (it was only accepted instead
-- of Networking Technology Online). A member's CCNA fills one or the other, whichever
-- leaves the most elective hours. Skipped if an admin already linked it.
insert or ignore into credential_courses (credential_type_id, course_id, role, sort_order)
select t.id, c.id, 'elective', coalesce((select max(sort_order) + 1 from credential_courses where credential_type_id = t.id), 100)
  from credential_types t join courses c on c.name = 'CCNA (200-301)'
 where t.key = 'networking';
