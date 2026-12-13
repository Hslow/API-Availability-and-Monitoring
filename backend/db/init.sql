-- database setup

CREATE DATABASE IF NOT EXISTS monitoring
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE monitoring;

-- endpoints table
CREATE TABLE IF NOT EXISTS endpoints (
  endpoint_id      BIGINT AUTO_INCREMENT PRIMARY KEY,
  url              VARCHAR(2048) NOT NULL,
  http_method      VARCHAR(10) NOT NULL,
  check_interval   INT NOT NULL,
  custom_headers   TEXT NULL,
  enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  alert_threshold  INT NOT NULL DEFAULT 3,
  alert_email      VARCHAR(1024) NULL,  -- encrypted
  created_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY idx_endpoints_url (url(768)),
  KEY idx_endpoints_enabled_created (enabled, created_at),
  CONSTRAINT chk_http_method CHECK (http_method IN ('GET','POST','PUT','DELETE','PATCH')),
  CONSTRAINT chk_check_interval CHECK (check_interval BETWEEN 30 AND 86400),
  CONSTRAINT chk_alert_threshold CHECK (alert_threshold > 0)
) ENGINE=InnoDB;

-- checks table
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

-- settings table
CREATE TABLE IF NOT EXISTS settings (
  setting_key   VARCHAR(100) PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
);

-- email log table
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

-- alerts table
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

-- sample endpoint
INSERT INTO endpoints (url, http_method, check_interval, alert_threshold, alert_email, enabled)
VALUES ('https://api.example.com/status', 'GET', 300, 3, 'admin@example.com', TRUE);
