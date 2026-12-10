-- TradeLedger D1 表结构。部署前执行一次：
--   npx wrangler d1 execute trade-ledger --file=schema.sql
-- 快照相关的两张表 Worker 也会在运行时自动创建（CREATE TABLE IF NOT EXISTS），
-- 这里一并建好即可。
CREATE TABLE IF NOT EXISTS ledger (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, book TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS receipt_chunks (id TEXT, part INTEGER, mime TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(id, part));
CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, rev INTEGER NOT NULL, created_at TEXT NOT NULL, book TEXT NOT NULL, projects INTEGER NOT NULL, entries INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS snapshot_chunks (snapshot_id INTEGER NOT NULL, receipt_id TEXT NOT NULL, part INTEGER NOT NULL, mime TEXT NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(snapshot_id, receipt_id, part));
