-- The Databases lab (DOC-33, TSK-315): `lab seed db` runs it as postgres in database `lab`, with
-- the passwords of the two logins as psql variables ro_pw and rw_pw, set on psql's stdin.
-- Idempotent: seeding again changes nothing but the passwords. Tests never write into these
-- tables (README): a test that writes creates its own table and drops it.
\set ON_ERROR_STOP on
SET client_min_messages = warning;

CREATE EXTENSION IF NOT EXISTS postgis;
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;

-- A read-only login and a read-write one.
SELECT 'CREATE ROLE lab_ro LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'lab_ro') \gexec
SELECT 'CREATE ROLE lab_rw LOGIN' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'lab_rw') \gexec
ALTER ROLE lab_ro PASSWORD :'ro_pw';
ALTER ROLE lab_rw PASSWORD :'rw_pw';

-- shop: tables with keys and foreign keys, and a view.
CREATE SCHEMA IF NOT EXISTS shop;
CREATE TABLE IF NOT EXISTS shop.customers (
  id int PRIMARY KEY,
  name text NOT NULL,
  email text NOT NULL UNIQUE,
  country char(2) NOT NULL
);
CREATE TABLE IF NOT EXISTS shop.products (
  id int PRIMARY KEY,
  sku text NOT NULL UNIQUE,
  name text NOT NULL,
  price numeric(10, 2) NOT NULL CHECK (price >= 0)
);
CREATE TABLE IF NOT EXISTS shop.orders (
  id int PRIMARY KEY,
  customer_id int NOT NULL REFERENCES shop.customers (id),
  created_at timestamptz NOT NULL,
  status text NOT NULL
);
CREATE TABLE IF NOT EXISTS shop.order_items (
  order_id int NOT NULL REFERENCES shop.orders (id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES shop.products (id),
  qty int NOT NULL CHECK (qty > 0),
  PRIMARY KEY (order_id, product_id)
);
INSERT INTO shop.customers
SELECT i, 'Customer ' || i, 'customer' || i || '@lab.test', (ARRAY['VN', 'DE', 'US', 'JP'])[1 + i % 4]
FROM generate_series(1, 200) i
ON CONFLICT DO NOTHING;
INSERT INTO shop.products
SELECT i, 'SKU-' || lpad(i::text, 4, '0'), 'Product ' || i, (i * 3.5)::numeric(10, 2)
FROM generate_series(1, 50) i
ON CONFLICT DO NOTHING;
INSERT INTO shop.orders
SELECT i, 1 + i % 200, timestamptz '2026-01-01' + i * interval '1 hour', (ARRAY['new', 'paid', 'shipped', 'cancelled'])[1 + i % 4]
FROM generate_series(1, 2000) i
ON CONFLICT DO NOTHING;
INSERT INTO shop.order_items
SELECT o, 1 + (o * k) % 50, 1 + k
FROM generate_series(1, 2000) o, generate_series(1, 3) k
ON CONFLICT DO NOTHING;
CREATE OR REPLACE VIEW shop.order_totals AS
SELECT o.id AS order_id, o.customer_id, o.status, sum(i.qty * p.price) AS total
FROM shop.orders o
JOIN shop.order_items i ON i.order_id = o.id
JOIN shop.products p ON p.id = i.product_id
GROUP BY o.id;

-- analytics, a second schema: a table of 1,000,000 rows.
CREATE SCHEMA IF NOT EXISTS analytics;
CREATE TABLE IF NOT EXISTS analytics.events (
  id bigint PRIMARY KEY,
  at timestamptz NOT NULL,
  kind text NOT NULL,
  customer_id int REFERENCES shop.customers (id),
  value double precision
);
INSERT INTO analytics.events
SELECT i, timestamptz '2026-01-01' + i * interval '1 second', (ARRAY['view', 'click', 'cart', 'buy'])[1 + i % 4], 1 + i % 200, (i % 1000) / 10.0
FROM generate_series(1, 1000000) i
WHERE NOT EXISTS (SELECT FROM analytics.events);

-- geo: a geometry table in 4326 and one in 3857.
CREATE SCHEMA IF NOT EXISTS geo;
CREATE TABLE IF NOT EXISTS geo.places (
  id int PRIMARY KEY,
  name text NOT NULL,
  geom geometry(Point, 4326) NOT NULL
);
CREATE TABLE IF NOT EXISTS geo.parcels (
  id int PRIMARY KEY,
  name text NOT NULL,
  geom geometry(Polygon, 3857) NOT NULL
);
INSERT INTO geo.places VALUES
  (1, 'Hà Nội', ST_SetSRID(ST_MakePoint(105.8342, 21.0278), 4326)),
  (2, 'Hồ Chí Minh', ST_SetSRID(ST_MakePoint(106.6297, 10.8231), 4326)),
  (3, 'Berlin', ST_SetSRID(ST_MakePoint(13.4050, 52.5200), 4326)),
  (4, 'Tokyo', ST_SetSRID(ST_MakePoint(139.6917, 35.6895), 4326))
ON CONFLICT DO NOTHING;
INSERT INTO geo.parcels
SELECT i, 'Parcel ' || i, ST_Transform(ST_SetSRID(ST_MakeEnvelope(105.8 + i * 0.01, 21.0, 105.81 + i * 0.01, 21.01), 4326), 3857)
FROM generate_series(1, 20) i
ON CONFLICT DO NOTHING;

-- What each login may do.
GRANT CONNECT ON DATABASE lab TO lab_ro, lab_rw;
GRANT USAGE ON SCHEMA shop, analytics, geo TO lab_ro, lab_rw;
GRANT SELECT ON ALL TABLES IN SCHEMA shop, analytics, geo TO lab_ro;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA shop, analytics, geo TO lab_rw;
GRANT CREATE ON SCHEMA public TO lab_rw;
ANALYZE;
