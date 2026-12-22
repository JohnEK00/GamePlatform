-- The admin reports list orders by created_at DESC, rowid DESC. An index's implicit rowid is
-- ascending, so idx_reports_status_created (status, created_at DESC) could only serve that order
-- up to the rowid tiebreak, and the list sorted every matching report in a temp B-tree. Ascending
-- indexes scanned backwards give created_at DESC, rowid DESC exactly: one per statement form
-- (`reports::admin_reports_page_sql`). The new (status, created_at) index serves everything the
-- old one did, so the old one is dropped.
CREATE INDEX idx_reports_status_created_at ON reports(status, created_at);
CREATE INDEX idx_reports_created_at ON reports(created_at);
DROP INDEX idx_reports_status_created;
