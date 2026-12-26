-- Better Auth's rate-limit counters (rateLimit.storage = "database").
-- Generated with npx auth generate; the only table it adds over 0001.
create table "rateLimit" ("id" text not null primary key, "key" text not null unique, "count" integer not null, "lastRequest" bigint not null);
