-- Join Ban (#45, ADR 0007).
--
-- Joining needs no location, so nothing stops a Customer joining from home and
-- not coming. A device's third No-show at a Shop within 30 days now keeps it out
-- of that Shop's Queue for 30 days. The device is the vq_device cookie and
-- nothing more; clearing site data gets round a ban, and that is accepted.
--
-- Additive, so it goes to production before the code that reads it. The replaced
-- functions keep their signatures, and so their grants; their bodies are the
-- live ones apart from the lines that name a ban.

-- Set by mark_no_show from now on. No-shows from before this migration keep the
-- default, which is what stops anyone being banned for them on day one.
alter table public.tickets
  add column counts_toward_join_ban boolean not null default false;

-- Asked on every refetch of the Customer page.
create index tickets_counting_no_shows
  on public.tickets (shop_id, device_id, finished_at)
  where counts_toward_join_ban;

create table public.join_bans (
  shop_id uuid not null references public.shops (id) on delete cascade,
  device_id uuid not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  -- starts_at too: a ban that has ended stays until the nightly job, and the
  -- device could earn its next one before then.
  primary key (shop_id, device_id, starts_at),
  constraint join_bans_ends_after_start check (ends_at > starts_at)
);

-- Read and written only inside the functions below.
alter table public.join_bans enable row level security;
revoke all on public.join_bans from anon, authenticated, service_role;

/*
 * Both how far back No-shows are counted and how long a ban lasts. One value on
 * purpose: by the time a ban ends, every No-show up to the one that started it
 * has left the window, which is what makes counting start afresh.
 */
create function public.join_ban_window()
returns interval
language sql
immutable
set search_path = ''
as $$
  select interval '30 days';
$$;

/* How many No-shows start a Join Ban, for the ban and the warning before it alike. */
create function public.join_ban_threshold()
returns integer
language sql
immutable
set search_path = ''
as $$
  select 3;
$$;

/* The device's No-shows at the Shop that count toward a Join Ban now. */
create function public.counting_no_shows(p_shop_id uuid, p_device_id uuid)
returns integer
language sql
stable
set search_path = ''
as $$
  select count(*)::int
  from public.tickets t
  where t.shop_id = p_shop_id
    and t.device_id = p_device_id
    and t.counts_toward_join_ban
    and t.finished_at > now() - public.join_ban_window();
$$;

/* When the device's Join Ban at the Shop ends, or null when it has none. */
create function public.join_ban_ends_at(p_shop_id uuid, p_device_id uuid)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select max(b.ends_at)
  from public.join_bans b
  where b.shop_id = p_shop_id
    and b.device_id = p_device_id
    and b.ends_at > now();
$$;

-- Called only from inside the security definer functions.
revoke all on function public.join_ban_window()
  from public, anon, authenticated, service_role;
revoke all on function public.join_ban_threshold()
  from public, anon, authenticated, service_role;
revoke all on function public.counting_no_shows(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.join_ban_ends_at(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Counts the No-show, and starts the ban on the third. A No-show is final, so
-- nothing ever has to take a ban back.
create or replace function public.mark_no_show(p_ticket_id uuid)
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
  v_ticket := public.owner_ticket(v_shop, p_ticket_id, array['called']::public.ticket_status[]);

  if now() - v_ticket.called_at < public.no_show_window() then
    raise exception 'too_early';
  end if;

  update public.tickets
  set status = 'no_show', finished_at = now(), counts_toward_join_ban = true
  where id = v_ticket.id
  returning * into v_ticket;

  if public.counting_no_shows(v_shop.id, v_ticket.device_id)
    >= public.join_ban_threshold() then
    insert into public.join_bans (shop_id, device_id, starts_at, ends_at)
    values (v_shop.id, v_ticket.device_id, now(), now() + public.join_ban_window());
  end if;

  return jsonb_build_object(
    'result', public.ticket_ref_json(v_ticket),
    'alerts', public.stamp_heads_ups(v_shop)
  );
end;
$$;

-- Refuses a banned device, with the end of its ban as the error's detail.
create or replace function public.join_queue(p_slug text, p_device_id uuid, p_name text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_ticket public.tickets;
  v_ban_ends_at timestamptz;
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

  v_ban_ends_at := public.join_ban_ends_at(v_shop.id, p_device_id);
  if v_ban_ends_at is not null then
    raise exception 'join_banned' using detail = to_jsonb(v_ban_ends_at) #>> '{}';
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

-- Tells the page about a running ban, and whether the next No-show starts one.
-- Both belong to the device, not the Ticket: the ban outlives the Queue Day its
-- last No-show was in.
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
    'estimate', public.estimated_wait(p_shop, p_ticket),
    'join_ban', (
      select jsonb_build_object('ends_at', ban.ends_at)
      from (select public.join_ban_ends_at(p_shop.id, p_ticket.device_id) as ends_at) ban
      where ban.ends_at is not null
    ),
    -- Not while a ban runs: its oldest No-show may leave the window before it ends.
    'next_no_show_bans',
      public.join_ban_ends_at(p_shop.id, p_ticket.device_id) is null
      and public.counting_no_shows(p_shop.id, p_ticket.device_id)
        = public.join_ban_threshold() - 1
  );
$$;

create or replace function public.get_customer_view(p_slug text, p_device_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_shop public.shops;
  v_ticket public.tickets;
begin
  select * into v_shop from public.shops where slug = p_slug;
  if not found then
    return null;
  end if;

  if p_device_id is not null then
    select * into v_ticket
    from public.tickets t
    where t.queue_day_id = v_shop.current_queue_day_id
      and t.device_id = p_device_id
    order by t.joined_at desc, t.number desc
    limit 1;

    if v_ticket.id is null then
      select t.* into v_ticket
      from public.tickets t
      join public.queue_days d on d.id = t.queue_day_id
      where d.shop_id = v_shop.id
        and d.closed_at > now() - interval '6 hours'
        and t.device_id = p_device_id
        and t.status = 'removed'
        and t.removed_reason = 'close_shop'
      order by t.joined_at desc, t.number desc
      limit 1;
    end if;

    -- With no Ticket found, the view still needs the device to look up its ban;
    -- the null id is what says there is no Ticket.
    v_ticket.device_id := p_device_id;
  end if;

  return public.customer_view_json(v_shop, v_ticket);
end;
$$;

-- Deletes the bans that have ended, too: a ban holds a device ID, and has no use
-- once it is over.
create or replace function public.erase_expired_personal_data()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_erased uuid[];
  v_deleted int;
  v_deleted_bans int;
begin
  with erased as (
    update public.tickets t
    set customer_name = null, device_id = null
    where t.finished_at < now() - public.personal_data_retention()
      and (t.customer_name is not null or t.device_id is not null)
    returning t.id
  )
  select coalesce(array_agg(id), '{}') into v_erased from erased;

  delete from public.push_sends s
  where s.created_at < now() - public.personal_data_retention();
  get diagnostics v_deleted = row_count;

  delete from public.join_bans b
  where b.ends_at <= now();
  get diagnostics v_deleted_bans = row_count;

  return jsonb_build_object(
    'erased_tickets', cardinality(v_erased),
    'erased_ticket_ids', to_jsonb(v_erased),
    'deleted_push_sends', v_deleted,
    'deleted_join_bans', v_deleted_bans
  );
end;
$$;
