-- Household setup, same model as Casa Rio but without roles (both phones are equal).
-- security definer: members/invites have no insert policies, so devices go through these functions.

create or replace function public.create_household()
returns uuid language plpgsql security definer set search_path = public as $$
declare hid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select household_id into hid from members where user_id = auth.uid();
  if found then return hid; end if; -- already set up on this device: harmless to call again
  insert into households default values returning id into hid;
  insert into members (user_id, household_id) values (auth.uid(), hid);
  return hid;
end $$;

-- A short code for the other phone (6 letters/digits, no look-alikes like O/0, I/1).
create or replace function public.create_invite()
returns text language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if public.my_household() is null then raise exception 'not in a household'; end if;
  c := upper(substr(translate(encode(extensions.gen_random_bytes(8), 'base64'), '+/=OI0l1', ''), 1, 6));
  insert into invites (code, household_id, created_by) values (c, public.my_household(), auth.uid());
  return c;
end $$;

create or replace function public.join_household(p_code text)
returns uuid language plpgsql security definer set search_path = public as $$
declare inv invites;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into inv from invites where code = upper(trim(p_code)) and used_at is null and expires_at > now() for update;
  if not found then raise exception 'invalid or used code'; end if;
  insert into members (user_id, household_id) values (auth.uid(), inv.household_id)
    on conflict (user_id) do update set household_id = excluded.household_id;
  update invites set used_at = now(), used_by = auth.uid() where code = inv.code;
  return inv.household_id;
end $$;

revoke all on function public.create_household(), public.create_invite(), public.join_household(text) from public, anon;
grant execute on function public.create_household(), public.create_invite(), public.join_household(text), public.my_household() to authenticated;
