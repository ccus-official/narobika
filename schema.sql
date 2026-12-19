create table if not exists auctions(
  id text primary key, item_name text not null, item_image text default '',
  service_fee numeric not null, auction_code text not null, end_time bigint not null,
  views int default 0, bid_count int default 0, is_closed boolean default false,
  is_winner_published boolean default false, winner jsonb, created_at bigint not null);
create table if not exists orders(
  id text primary key, auction_id text references auctions(id) on delete cascade,
  uid text, total numeric, status text default 'unpaid', payment_order_id text, created_at bigint);
create table if not exists bids(
  id bigserial primary key, auction_id text references auctions(id) on delete cascade,
  uid text, name text, phone text, amount int, order_id text, status text default 'unpaid', created_at bigint);
create index if not exists bids_a on bids(auction_id, uid);
alter table auctions enable row level security;
alter table orders enable row level security;
alter table bids enable row level security;
