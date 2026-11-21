-- Join from anywhere (#43, ADR 0007, superseding ADR 0002).
--
-- Customers join without a location check. The Join Radius goes, with the
-- Shop's coordinates and haversine_m, and so does Rejoin: it existed only as
-- the one way back into the Queue that skipped the Join Radius. A No-show who
-- wants to come back now simply joins again, at the back.
--
-- join_queue, add_ticket, create_shop and operator_shops change signature or
-- return type, so they are dropped and created again, and their grants are
-- restated. customer_view_json, get_owner_queue and undo_served keep their
-- signatures and are replaced in place, which keeps their grants; their bodies
-- are the live ones apart from the lines named.

drop function public.rejoin_queue(uuid, uuid);
drop function public.join_queue(text, uuid, text, double precision, double precision, double precision);
drop function public.add_ticket(public.shops, text, uuid, public.ticket_origin, uuid);
drop function public.create_shop(text, text, uuid, double precision, double precision, integer, integer, integer);
drop function public.operator_shops(text);
drop function public.haversine_m(double precision, double precision, double precision, double precision);

alter table public.tickets
  drop column origin,
  drop column parent_ticket_id;

drop type public.ticket_origin;

alter table public.shops
  drop column lat,
  drop column lng,
  drop column join_radius_m;

create function public.add_ticket(p_shop public.shops, p_name text, p_device_id uuid)
returns public.tickets
language plpgsql
set search_path = ''
as $$
declare
  v_active int;
  v_ahead int;
  v_number int;
  v_ticket public.tickets;
begin
  -- The queue size counts chairs as well as the Queue; the new Ticket's position
  -- counts only the Queue, and everyone in it is ahead because the new Ticket
  -- takes the highest number. One scan answers both.
  select
    count(*) filter (where t.status in ('waiting', 'called')),
    count(*) filter (where t.status = 'waiting')
  into v_active, v_ahead
  from public.tickets t
  where t.queue_day_id = p_shop.current_queue_day_id;

  if v_active >= p_shop.max_queue_size then
    raise exception 'queue_full';
  end if;

  update public.queue_days
  set next_number = next_number + 1
  where id = p_shop.current_queue_day_id
  returning next_number - 1 into v_number;

  insert into public.tickets (
    shop_id, queue_day_id, number, customer_name, device_id, heads_up_sent_at
  )
  values (
    p_shop.id, p_shop.current_queue_day_id, v_number,
    -- coalesce, not btrim alone: the column allows a null name because erasure
    -- leaves one behind, so a null here has to become the empty string for
    -- tickets_customer_name_length to refuse it the way it refuses a blank.
    coalesce(btrim(p_name), ''), p_device_id,
    -- Arriving already inside the Heads-up Threshold counts as having been told:
    -- the Customer is looking at the page that says how many are ahead. Marking
    -- it here is what stops the next mutation sending them a pointless alert.
    case
      when v_ahead <= p_shop.heads_up_threshold
        and public.queue_day_started(p_shop.current_queue_day_id)
      then now()
    end
  )
  returning * into v_ticket;

  return v_ticket;
end;
$$;

create function public.join_queue(p_slug text, p_device_id uuid, p_name text)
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

  if v_shop.joining_state <> 'open' then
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

create function public.create_shop(
  p_slug text,
  p_name text,
  p_owner_user_id uuid,
  p_heads_up_threshold integer default null,
  p_max_queue_size integer default null
)
returns public.shops
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_queue_day_id uuid;
begin
  insert into public.shops (slug, name, owner_user_id)
  values (p_slug, p_name, p_owner_user_id)
  returning * into v_shop;

  insert into public.queue_days (shop_id)
  values (v_shop.id)
  returning id into v_queue_day_id;

  update public.shops set
    current_queue_day_id = v_queue_day_id,
    heads_up_threshold = coalesce(p_heads_up_threshold, heads_up_threshold),
    max_queue_size = coalesce(p_max_queue_size, max_queue_size)
  where id = v_shop.id
  returning * into v_shop;

  return v_shop;
end;
$$;

create function public.operator_shops(p_slug text default null)
returns table (
  id uuid,
  slug text,
  name text,
  owner_email text,
  heads_up_threshold integer,
  max_queue_size integer,
  is_active boolean,
  joining_state public.joining_state,
  current_queue_day_id uuid,
  created_at timestamptz,
  served_this_month integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    s.id,
    s.slug,
    s.name,
    u.email::text,
    s.heads_up_threshold,
    s.max_queue_size,
    s.is_active,
    s.joining_state,
    s.current_queue_day_id,
    s.created_at,
    public.served_count(s.id, public.current_billing_month())
  from public.shops s
  join auth.users u on u.id = s.owner_user_id
  where p_slug is null or s.slug = p_slug
  order by s.created_at, s.slug;
$$;

-- Default privileges grant execute on new functions to the Data API roles,
-- service_role included; add_ticket is called only from inside the database.
revoke all on function public.add_ticket(public.shops, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.join_queue(text, uuid, text) from public, anon, authenticated;
revoke all on function public.create_shop(text, text, uuid, integer, integer)
  from public, anon, authenticated;
revoke all on function public.operator_shops(text) from public, anon, authenticated;
grant execute on function public.join_queue(text, uuid, text) to service_role;
grant execute on function public.create_shop(text, text, uuid, integer, integer) to service_role;
grant execute on function public.operator_shops(text) to service_role;

-- `can_rejoin` goes from the Ticket.
create or replace function public.customer_view_json(p_shop public.shops, p_ticket public.tickets)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'shop', jsonb_build_object(
      'id', p_shop.id,
      'name', p_shop.name,
      'is_active', p_shop.is_active,
      'joining_state', p_shop.joining_state,
      'waiting_count', (
        select count(*)
        from public.tickets t
        where t.queue_day_id = p_shop.current_queue_day_id
          and t.status = 'waiting'
      ),
      'heads_up_threshold', p_shop.heads_up_threshold,
      'day_started', public.queue_day_started(p_shop.current_queue_day_id)
    ),
    'ticket', case
      when p_ticket.id is null then null
      else jsonb_build_object(
        'id', p_ticket.id,
        'number', p_ticket.number,
        'status', p_ticket.status,
        'position', case
          when p_ticket.status <> 'waiting' then 0
          else (
            select count(*)
            from public.tickets t
            where t.queue_day_id = p_ticket.queue_day_id
              and t.status = 'waiting'
              and t.number < p_ticket.number
          )
        end,
        'last_call_choice', p_ticket.last_call_choice,
        'carried_over', p_ticket.carried_over_at is not null,
        'removed_reason', p_ticket.removed_reason
      )
    end,
    'estimate', public.estimated_wait(p_shop, p_ticket)
  );
$$;

-- `origin` goes from each Waiting Ticket.
create or replace function public.get_owner_queue()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
begin
  select * into v_shop
  from public.shops
  where owner_user_id = (select auth.uid())
    and is_active;

  if not found then
    raise exception 'shop_inactive';
  end if;

  return jsonb_build_object(
    'shop', jsonb_build_object(
      'id', v_shop.id,
      'name', v_shop.name,
      'joining_state', v_shop.joining_state
    ),
    'waiting', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', t.id,
          'number', t.number,
          'name', t.customer_name,
          'joined_at', t.joined_at,
          'last_call_choice', t.last_call_choice,
          'carried_over', t.carried_over_at is not null
        )
        order by t.number
      )
      from public.tickets t
      where t.queue_day_id = v_shop.current_queue_day_id
        and t.status = 'waiting'
    ), '[]'::jsonb),
    'called', coalesce((
      select jsonb_agg(public.called_ticket_json(t) order by t.called_at)
      from public.tickets t
      where t.queue_day_id = v_shop.current_queue_day_id
        and t.status = 'called'
    ), '[]'::jsonb),
    'just_served', coalesce((
      select jsonb_agg(public.served_ticket_json(t) order by t.served_at desc)
      from public.tickets t
      where t.queue_day_id = v_shop.current_queue_day_id
        and t.status = 'served'
        and now() - t.served_at <= public.undo_window()
    ), '[]'::jsonb)
  );
end;
$$;

-- The error `rejoined` is renamed `back_in_queue`: there is no Rejoin any more,
-- only a Customer who has joined again since Done.
create or replace function public.undo_served(p_ticket_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_ticket public.tickets;
begin
  v_shop := public.lock_owner_shop();
  v_ticket := public.owner_ticket(v_shop, p_ticket_id, array['served']::public.ticket_status[]);

  if now() - v_ticket.served_at > public.undo_window() then
    raise exception 'undo_expired';
  end if;

  -- Done freed the device, so the Customer may already have taken a new place
  -- in the Queue. Putting the old Ticket back would give them two active ones,
  -- which tickets_one_active_per_device refuses — and a raw 23505 is no way to
  -- tell an Owner that the person in front of them is queueing again. A null
  -- device_id, which is what erasure leaves behind, matches nobody.
  if v_ticket.device_id is not null and exists (
    select 1 from public.tickets t
    where t.shop_id = v_shop.id
      and t.device_id = v_ticket.device_id
      and t.status in ('waiting', 'called')
  ) then
    raise exception 'back_in_queue';
  end if;

  -- called_at is left alone: the Customer really was called then, and the
  -- Owner's "called N min ago" would otherwise restart from zero. Nor is a
  -- second `called` alert sent: they were told once, and are in the chair.
  update public.tickets
  set status = 'called', served_at = null, finished_at = null
  where id = v_ticket.id
  returning * into v_ticket;

  return jsonb_build_object(
    'result', public.called_ticket_json(v_ticket),
    'alerts', public.stamp_heads_ups(v_shop)
  );
end;
$$;
