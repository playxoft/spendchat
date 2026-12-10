-- The site admin console's per-person counts (`services/admin-monitor.ts`):
-- files uploaded by each account on a `/admin/users` page and a user's page
-- (`files.user_id`), and the invoices and quotes a person made
-- (`invoices.created_by`). Neither column was indexed, so each page read
-- scanned the whole table.
--
-- A plain `CREATE INDEX` holds SHARE on its table while it builds: reads pass,
-- writes to `files` / `invoices` wait. Both tables are small today, so the
-- wait is a moment.
CREATE INDEX "files_user_idx" ON "files" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "invoices_created_by_idx" ON "invoices" USING btree ("created_by");