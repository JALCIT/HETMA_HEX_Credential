-- Sign-in from inside the HETMA community (the site embedded in a Mighty page). Mighty's
-- sign-in page can't open in a frame, so the embedded site opens it in a popup; `channel`
-- (random, chosen by the embedded page) ties the popup's result back to that page.
alter table oauth_transactions add column channel text check (channel is null or length(channel) between 22 and 64);
