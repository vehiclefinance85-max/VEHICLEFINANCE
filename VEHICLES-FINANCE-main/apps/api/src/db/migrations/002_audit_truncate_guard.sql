-- Row-level triggers do not fire on TRUNCATE, so the audit trail needs its own guard.
CREATE TRIGGER audit_logs_no_truncate
  BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_audit_mutation();
