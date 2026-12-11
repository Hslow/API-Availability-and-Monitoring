-- Database Initialisation Script
-- Backend Monitoring and Data Collection Engine (Section 4.6.8 of the thesis, corrected)
--
-- Corrections applied relative to the thesis's Table 4.6.8 DDL and column-spec tables:
--   1. check_id / alert_id are BIGINT, not INT, matching the "supports 9.2 quintillion rows"
--      claim in Sections 4.6.3.2 / 4.6.3.3 (an INT column cannot actually hold that many rows).
--   2. classification is a real ENUM('success','4xx','5xx','timeout'), matching Table 4.6.3.2's
--      declared type, instead of the plain VARCHAR(10) the original DDL used.
--   3. alerts.resolved_at is nullable, matching its own "NULL if unresolved" description and
--      the original DDL, instead of the NOT NULL constraint the column-spec table listed.
--   4. endpoints.url keeps VARCHAR(2048) (a 255-char cap is unrealistic for real API URLs with
--      query strings), but its UNIQUE index is declared on a 768-character prefix. This is a
--      genuine fix, not a style choice: on MySQL 8 with the default utf8mb4 charset, a UNIQUE
--      index over the full 2048 characters would exceed InnoDB's 3072-byte index key limit
--      (2048 chars x 4 bytes/char = 8192 bytes) and this script would fail to run at all.
--      A 768-character prefix (768 x 4 = 3072 bytes) is the maximum that fits, and is far
--      longer than any realistic monitored endpoint URL.
--   5. alert_email is nullable, not NOT NULL. Table 4.6.3.1 specifies it as NOT NULL, but
--      NFR14 (Configuration Simplicity) is explicit that registration "must require only
--      essential parameters: URL, HTTP method, and check interval" - those two statements
--      of the thesis directly contradict each other for this column. Resolved in favour of
--      NFR14: a monitoring system that can't register an endpoint at all until you've also
--      decided who gets emailed about it is a real usability gap, and the code now falls
--      back to an operator-configured DEFAULT_ALERT_EMAIL, or simply records the alert
--      without sending one, when no recipient is set for an endpoint (see
--      alerting.service.js). If you'd rather resolve this the other way, keep this column
--      NOT NULL and update NFR14's wording instead.

CREATE DATABASE IF NOT EXISTS monitoring
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE monitoring;

-- ---------------------------------------------------------------------------
-- endpoints: configuration for every monitored API endpoint (Section 4.6.3.1)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS endpoints (
  endpoint_id      BIGINT AUTO_INCREMENT PRIMARY KEY,
  url              VARCHAR(2048) NOT NULL,
  http_method      VARCHAR(10) NOT NULL,
  check_interval   INT NOT NULL,
  custom_headers   TEXT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  alert_threshold  INT NOT NULL DEFAULT 3,
  alert_email      VARCHAR(1024) NULL,  -- stored AES-256-GCM encrypted by the backend, never plain text
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY idx_endpoints_url (url(768)),
  KEY idx_endpoints_enabled_created (enabled, created_at),
  CONSTRAINT chk_http_method CHECK (http_method IN ('GET','POST','PUT','DELETE','PATCH')),
  CONSTRAINT chk_check_interval CHECK (check_interval BETWEEN 30 AND 86400),
  CONSTRAINT chk_alert_threshold CHECK (alert_threshold > 0)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- checks: individual health check results and metrics (Section 4.6.3.2)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS checks (
  check_id        BIGINT AUTO_INCREMENT PRIMARY KEY,
  endpoint_id     BIGINT NOT NULL,
  timestamp       DATETIME NOT NULL,
  status_code     INT NULL,
  response_time   INT NOT NULL,
  payload_size    INT NOT NULL,
  classification  ENUM('success','4xx','5xx','timeout') NOT NULL,
  FOREIGN KEY (endpoint_id) REFERENCES endpoints(endpoint_id) ON DELETE CASCADE,
  KEY idx_checks_endpoint_timestamp (endpoint_id, timestamp),
  KEY idx_checks_timestamp (timestamp),
  KEY idx_checks_classification (classification),
  CONSTRAINT chk_status_code CHECK (status_code IS NULL OR status_code BETWEEN 100 AND 599),
  CONSTRAINT chk_response_time CHECK (response_time >= 0),
  CONSTRAINT chk_payload_size CHECK (payload_size >= 0)
) ENGINE=InnoDB;

-- ---------------------------------------------------------------------------
-- alerts: alert notifications and incident history (Section 4.6.3.3)
-- ---------------------------------------------------------------------------
-- settings: values changed from the dashboard (e.g. the Gmail account that sends alerts;
-- the address and App password are stored together, AES-256-GCM encrypted, never in plain text).
CREATE TABLE IF NOT EXISTS settings (
  setting_key   VARCHAR(100) PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- email_log: every email the system tried to send. recipient, sender, subject and error are
-- stored AES-256-GCM encrypted by the backend; the message body is not stored at all.
CREATE TABLE IF NOT EXISTS email_log (
  email_id     BIGINT AUTO_INCREMENT PRIMARY KEY,
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  kind         VARCHAR(10) NOT NULL,
  endpoint_id  INT NULL,
  status       VARCHAR(10) NOT NULL,
  recipient    TEXT NOT NULL,
  sender       TEXT NULL,
  subject      TEXT NULL,
  error        TEXT NULL,
  KEY idx_email_log_created (created_at),
  KEY idx_email_log_endpoint (endpoint_id, created_at)
);

CREATE TABLE IF NOT EXISTS alerts (
  alert_id              BIGINT AUTO_INCREMENT PRIMARY KEY,
  endpoint_id           BIGINT NOT NULL,
  timestamp             DATETIME NOT NULL,
  failure_reason        VARCHAR(255) NULL,
  consecutive_failures  INT NOT NULL,
  resolved              BOOLEAN NOT NULL DEFAULT FALSE,
  resolved_at           DATETIME NULL,
  FOREIGN KEY (endpoint_id) REFERENCES endpoints(endpoint_id) ON DELETE CASCADE,
  KEY idx_alerts_endpoint_timestamp (endpoint_id, timestamp),
  KEY idx_alerts_resolved (resolved),
  KEY idx_alerts_timestamp (timestamp),
  CONSTRAINT chk_consecutive_failures CHECK (consecutive_failures > 0)
) ENGINE=InnoDB;

-- Sample endpoint for manual smoke-testing after first start (safe to delete via the API)
INSERT INTO endpoints (url, http_method, check_interval, alert_threshold, alert_email, enabled)
VALUES ('https://api.example.com/status', 'GET', 300, 3, 'admin@example.com', TRUE);
