-- Close Shop is refused while Joining is Closed (#44).
--
-- Two Owner phones can both show Last Call. The first Close Shop opens the next
-- Queue Day with the Carried-over Tickets at its front; a second one from the
-- other phone used to end that day as well, and as each Ticket has only one carry
-- it Removed them all and told their Customers the Shop had closed.
--
-- The signature is unchanged, and so are the grants; the body is the live one
-- apart from the refusal, which comes before any Sign-in is ended.

create or replace function public.close_shop(p_sign_in_max_days int)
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

  if v_shop.joining_state = 'closed' then
    raise exception 'shop_closed';
  end if;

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
