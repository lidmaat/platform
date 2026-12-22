-- audit_log is append-only (docs/03 §audit_log). Allowed changes only:
--   - clearing `ip` (after 90 days, src/audit/cleanup.ts),
--   - `actor_user_id` set to NULL when the account is deleted (ON DELETE SET NULL);
--     `actor_name` keeps who it was.
-- Everything else, and every DELETE, is refused. This guards against bugs; it does not
-- stop someone with superuser rights on the database.
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (to_jsonb(NEW) - 'ip' - 'actor_user_id') = (to_jsonb(OLD) - 'ip' - 'actor_user_id')
     AND (NEW.ip IS NULL OR NEW.ip = OLD.ip)
     AND (NEW.actor_user_id IS NULL OR NEW.actor_user_id = OLD.actor_user_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'audit_log is append-only' USING ERRCODE = 'insufficient_privilege';
END
$$;
--> statement-breakpoint
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
