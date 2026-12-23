-- Additive, indexes only: foreign keys and sort orders that large lists and deletes rely on.
-- Each statement blocks writes to its table while it builds (seconds at most at the sizes measured).

-- CreateIndex
CREATE INDEX "audit_logs_occurred_at_idx" ON "audit"."audit_logs"("occurred_at");

-- CreateIndex
CREATE INDEX "bookings_tenant_id_created_at_idx" ON "plugin_booking"."bookings"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "bookings_package_id_idx" ON "plugin_booking"."bookings"("package_id");

-- CreateIndex
CREATE INDEX "pilgrims_tenant_id_created_at_idx" ON "plugin_crm"."pilgrims"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "pilgrims_family_group_id_idx" ON "plugin_crm"."pilgrims"("family_group_id");

-- CreateIndex
CREATE INDEX "payments_invoice_id_idx" ON "plugin_finance"."payments"("invoice_id");

-- CreateIndex
CREATE INDEX "hotel_bookings_tenant_id_created_at_idx" ON "plugin_hotel"."hotel_bookings"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "rooms_room_type_id_idx" ON "plugin_hotel"."rooms"("room_type_id");

-- CreateIndex
CREATE INDEX "visa_applications_tenant_id_created_at_idx" ON "plugin_visa"."visa_applications"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "conversations_participants_idx" ON "social"."conversations" USING GIN ("participants" jsonb_path_ops);

-- CreateIndex
CREATE INDEX "follows_followed_id_idx" ON "social"."follows"("followed_id");

-- CreateIndex
CREATE INDEX "messages_sender_id_idx" ON "social"."messages"("sender_id");

-- CreateIndex
CREATE INDEX "post_reports_post_id_idx" ON "social"."post_reports"("post_id");

-- CreateIndex
CREATE INDEX "post_reports_reporter_id_idx" ON "social"."post_reports"("reporter_id");

-- CreateIndex
CREATE INDEX "reactions_post_id_type_idx" ON "social"."reactions"("post_id", "type");

-- CreateIndex
CREATE INDEX "reactions_comment_id_idx" ON "social"."reactions"("comment_id");

-- CreateIndex
CREATE INDEX "saved_posts_post_id_idx" ON "social"."saved_posts"("post_id");

