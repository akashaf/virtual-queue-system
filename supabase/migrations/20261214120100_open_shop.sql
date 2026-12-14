-- Open Shop (#44, ADR 0007).
--
-- Joining used to reopen the moment the Owner closed the Shop, so a photo of the
-- poster or a shared link worked all night. Close Shop now leaves it Closed, and
-- only the Owner's Open Shop opens it.
--
-- Shops open when this runs stay open: no row is touched. The replaced functions
-- keep their signatures, and so their grants; their bodies are the live ones
-- apart from the lines that name Closed.

/*
 * Opens Joining for the day. Pressing it on an open Shop does nothing, since two
 * Owner phones may both press it. Refused during Last Call: that Shop is closing,
 * and taking it back is cancel_last_call's job.
 *
 * Errors: last_call.
 */
create function public.open_shop()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
begin
  v_shop := public.lock_owner_shop();

  if v_shop.joining_state = 'last_call' then
    raise exception 'last_call';
  end if;

  if v_shop.joining_state = 'closed' then
    update public.shops set joining_state = 'open' where id = v_shop.id;
  end if;

  return jsonb_build_object(
    'result', jsonb_build_object('joining_state', 'open'),
    'alerts', public.stamp_heads_ups(v_shop)
  );
end;
$$;

revoke all on function public.open_shop() from public, anon, authenticated, service_role;
grant execute on function public.open_shop() to authenticated;

-- Closed is refused before Last Call, with its own token.
create or replace function public.join_queue(p_slug text, p_device_id uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_ticket public.tickets;
begin
  select * into v_shop from public.shops where slug = p_slug for update;

  if not found or not v_shop.is_active then
    raise exception 'shop_inactive';
  end if;

  if v_shop.joining_state = 'closed' then
    raise exception 'shop_closed';
  end if;

  if v_shop.joining_state = 'last_call' then
    raise exception 'last_call';
  end if;

  if exists (
    select 1 from public.tickets t
    where t.shop_id = v_shop.id
      and t.device_id = p_device_id
      and t.status in ('waiting', 'called')
  ) then
    raise exception 'already_in_queue';
  end if;

  v_ticket := public.add_ticket(v_shop, p_name, p_device_id);

  return jsonb_build_object(
    'result', public.customer_view_json(v_shop, v_ticket),
    'alerts', public.stamp_heads_ups(v_shop)
  );
end;
$$;

-- Last Call needs an open Shop: while Closed there is no joining to stop.
create or replace function public.start_last_call()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_alerts jsonb;
begin
  v_shop := public.lock_owner_shop();

  if v_shop.joining_state = 'last_call' then
    return jsonb_build_object(
      'result', jsonb_build_object('joining_state', 'last_call'),
      'alerts', '[]'::jsonb
    );
  end if;

  if v_shop.joining_state = 'closed' then
    raise exception 'shop_closed';
  end if;

  update public.shops set joining_state = 'last_call' where id = v_shop.id;
  update public.queue_days
  set last_call_at = now()
  where id = v_shop.current_queue_day_id;

  select coalesce(
    jsonb_agg(jsonb_build_object('ticket_id', t.id, 'kind', 'last_call') order by t.number),
    '[]'::jsonb
  ) into v_alerts
  from public.tickets t
  where t.queue_day_id = v_shop.current_queue_day_id
    and t.status = 'waiting';

  return jsonb_build_object(
    'result', jsonb_build_object('joining_state', 'last_call'),
    'alerts', v_alerts || public.stamp_heads_ups(v_shop)
  );
end;
$$;

-- Refused while Closed, or a second phone still showing Reopen joining after
-- Close Shop would open the next day without Open Shop.
create or replace function public.cancel_last_call()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
begin
  v_shop := public.lock_owner_shop();

  if v_shop.joining_state = 'closed' then
    raise exception 'shop_closed';
  end if;

  if v_shop.joining_state = 'last_call' then
    update public.shops set joining_state = 'open' where id = v_shop.id;
  end if;

  return jsonb_build_object(
    'result', jsonb_build_object('joining_state', 'open'),
    'alerts', public.stamp_heads_ups(v_shop)
  );
end;
$$;

-- The next Queue Day begins Closed.
create or replace function public.close_shop(p_sign_in_max_days integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_new_day_id uuid;
  v_carried int;
  v_alerts jsonb;
  v_signed_out boolean;
begin
  if p_sign_in_max_days is null or p_sign_in_max_days < 1 then
    raise exception using
      errcode = '22023',
      message = format('sign-in limit must be a positive number of days, not %s', p_sign_in_max_days);
  end if;

  v_shop := public.lock_owner_shop();

  if exists (
    select 1 from public.tickets t
    where t.queue_day_id = v_shop.current_queue_day_id
      and t.status = 'called'
  ) then
    raise exception 'tickets_still_called';
  end if;

  update public.queue_days
  set closed_at = now()
  where id = v_shop.current_queue_day_id;

  insert into public.queue_days (shop_id, started_at)
  values (v_shop.id, now())
  returning id into v_new_day_id;

  with movers as (
    select t.id, row_number() over (order by t.number) as new_number
    from public.tickets t
    where t.queue_day_id = v_shop.current_queue_day_id
      and t.status = 'waiting'
      and t.last_call_choice = 'carry'
      and t.carried_over_at is null
  )
  update public.tickets t
  set queue_day_id = v_new_day_id,
      number = m.new_number,
      carried_over_at = now(),
      last_call_choice = null
  from movers m
  where t.id = m.id;
  get diagnostics v_carried = row_count;

  update public.queue_days
  set next_number = v_carried + 1
  where id = v_new_day_id;

  with removed as (
    update public.tickets t
    set status = 'removed', removed_reason = 'close_shop', finished_at = now()
    where t.queue_day_id = v_shop.current_queue_day_id
      and t.status = 'waiting'
    returning t.id, t.number
  )
  select coalesce(
    jsonb_agg(jsonb_build_object('ticket_id', r.id, 'kind', 'shop_closed') order by r.number),
    '[]'::jsonb
  ) into v_alerts
  from removed r;

  update public.shops
  set current_queue_day_id = v_new_day_id, joining_state = 'closed'
  where id = v_shop.id;

  -- Every device's, not only this one's: a lost tablet never closes a Shop.
  with ended as (
    delete from auth.sessions s
    where s.user_id = v_shop.owner_user_id
      and s.created_at <= now() - make_interval(days => p_sign_in_max_days)
    returning s.id
  )
  select coalesce(bool_or(e.id = (auth.jwt() ->> 'session_id')::uuid), false)
  into v_signed_out
  from ended e;

  return jsonb_build_object(
    'result', jsonb_build_object(
      'carried_over', v_carried,
      'removed', jsonb_array_length(v_alerts),
      'signed_out', v_signed_out
    ),
    'alerts', v_alerts
  );
end;
$$;

/*
 * The midnight close (CONTEXT.md), first in the daily job at 00:00 Malaysia time:
 * closes Joining at every Shop still open, for the Owner who forgot Close Shop,
 * and says how many. The Queue Day runs on and no Ticket is touched, so it has no
 * alerts to return. A Shop in Last Call takes no joins already, and is left alone
 * so that its Owner can still take Last Call back.
 */
create function public.midnight_close()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_closed int;
begin
  -- Locked in id order, as expire_carried_over does, so two runs cannot deadlock.
  with open_shops as (
    select s.id
    from public.shops s
    where s.joining_state = 'open'
    order by s.id
    for update of s
  )
  update public.shops s
  set joining_state = 'closed'
  from open_shops o
  where s.id = o.id;
  get diagnostics v_closed = row_count;
  return v_closed;
end;
$$;

revoke all on function public.midnight_close() from public, anon, authenticated;
grant execute on function public.midnight_close() to service_role;
