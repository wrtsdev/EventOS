-- WISDOM challenges (Reading Is a Flex: The 2027 Literacy Challenge and later
-- 4Ws challenges). Additive only: no existing table or row changes.
--
-- * challenges and challenge_rule_versions: rules are data, versioned. Each
--   participant keeps the rules version they registered under.
-- * households: the adult (parent, guardian or adult reader) who registers.
--   Separate from EventOS staff accounts. Signs in with an emailed link.
-- * challenge_participants: readers in a household. First name or nickname and
--   an age band only. No email, birth date, school or public profile.
-- * orders, packages and codes: free, individual, family and organization
--   packages, promotional codes and organization or sponsor seat codes.
-- * activities (voidable, never deleted), achievements, medal inventory and
--   fulfillment.
-- * hubspot_outbox: server-side HubSpot sync queue (adults with marketing
--   consent only).

CREATE TABLE challenges (
  id VARCHAR(40) PRIMARY KEY,
  organization_id VARCHAR(40) NOT NULL,
  slug VARCHAR(120) NOT NULL UNIQUE,
  name VARCHAR(200) NOT NULL,
  pillar VARCHAR(20) NOT NULL DEFAULT 'wisdom',
  tagline VARCHAR(300) NULL,
  description TEXT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  timezone VARCHAR(60) NOT NULL DEFAULT 'America/New_York',
  registration_opens_at DATETIME NULL,
  registration_closes_at DATETIME NULL,
  starts_on DATE NULL,
  ends_on DATE NULL,
  rules_version INT NOT NULL DEFAULT 1,
  settings LONGTEXT NULL,
  contact_email VARCHAR(254) NULL,
  version INT NOT NULL DEFAULT 1,
  created_by VARCHAR(40) NULL,
  updated_by VARCHAR(40) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_ch_status (status),
  CONSTRAINT fk_ch_org FOREIGN KEY (organization_id) REFERENCES organizations(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_rule_versions (
  challenge_id VARCHAR(40) NOT NULL,
  version INT NOT NULL,
  rules LONGTEXT NOT NULL,
  note VARCHAR(300) NULL,
  created_by VARCHAR(40) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (challenge_id, version),
  CONSTRAINT fk_crv_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_packages (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) NULL,
  price_cents INT NOT NULL DEFAULT 0,
  seats INT NOT NULL DEFAULT 1,
  includes_medal TINYINT(1) NOT NULL DEFAULT 0,
  active TINYINT(1) NOT NULL DEFAULT 1,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_pkg_ch (challenge_id),
  CONSTRAINT fk_pkg_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_codes (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  code VARCHAR(40) NOT NULL,
  kind VARCHAR(20) NOT NULL,
  percent_off INT NULL,
  amount_off_cents INT NULL,
  package_id VARCHAR(40) NULL,
  max_uses INT NULL,
  uses INT NOT NULL DEFAULT 0,
  funding VARCHAR(20) NOT NULL DEFAULT 'none',
  funder_name VARCHAR(200) NULL,
  funded_amount_cents INT NULL,
  includes_medal TINYINT(1) NULL,
  source_order_id VARCHAR(40) NULL,
  starts_at DATETIME NULL,
  expires_at DATETIME NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by VARCHAR(40) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_code (challenge_id, code),
  CONSTRAINT fk_code_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE households (
  id VARCHAR(40) PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  first_name VARCHAR(100) NOT NULL,
  last_name VARCHAR(100) NOT NULL,
  zip VARCHAR(12) NULL,
  ship_line1 VARCHAR(200) NULL,
  ship_line2 VARCHAR(200) NULL,
  ship_city VARCHAR(100) NULL,
  ship_state VARCHAR(40) NULL,
  ship_postal VARCHAR(12) NULL,
  marketing_consent TINYINT(1) NOT NULL DEFAULT 0,
  marketing_consent_at DATETIME NULL,
  marketing_consent_source VARCHAR(80) NULL,
  marketing_withdrawn_at DATETIME NULL,
  email_verified_at DATETIME NULL,
  terms_version VARCHAR(40) NULL,
  terms_accepted_at DATETIME NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'active',
  hubspot_synced_at DATETIME NULL,
  last_login_at DATETIME NULL,
  created_ip VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE household_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  household_id VARCHAR(40) NOT NULL,
  expires_at DATETIME NOT NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hs_household (household_id),
  CONSTRAINT fk_hs_household FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_orders (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  household_id VARCHAR(40) NOT NULL,
  package_id VARCHAR(40) NOT NULL,
  code_id VARCHAR(40) NULL,
  kind VARCHAR(20) NOT NULL DEFAULT 'registration',
  participant_count INT NOT NULL DEFAULT 1,
  seats_reserved INT NOT NULL DEFAULT 0,
  subtotal_cents INT NOT NULL DEFAULT 0,
  discount_cents INT NOT NULL DEFAULT 0,
  total_cents INT NOT NULL DEFAULT 0,
  funding VARCHAR(20) NOT NULL DEFAULT 'self',
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  organization_name VARCHAR(200) NULL,
  stripe_session_id VARCHAR(255) NULL,
  paid_at DATETIME NULL,
  created_ip VARCHAR(64) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_order_ch (challenge_id, status),
  KEY idx_order_household (household_id),
  CONSTRAINT fk_order_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id),
  CONSTRAINT fk_order_household FOREIGN KEY (household_id) REFERENCES households(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_participants (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  household_id VARCHAR(40) NOT NULL,
  order_id VARCHAR(40) NOT NULL,
  display_name VARCHAR(60) NOT NULL,
  age_band VARCHAR(10) NOT NULL,
  guardian_consent_at DATETIME NULL,
  guardian_consent_version VARCHAR(40) NULL,
  rules_version INT NOT NULL,
  medal_included TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  completed_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_part_ch (challenge_id, status),
  KEY idx_part_household (household_id),
  KEY idx_part_order (order_id),
  CONSTRAINT fk_part_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id),
  CONSTRAINT fk_part_household FOREIGN KEY (household_id) REFERENCES households(id),
  CONSTRAINT fk_part_order FOREIGN KEY (order_id) REFERENCES challenge_orders(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_activities (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  participant_id VARCHAR(40) NOT NULL,
  household_id VARCHAR(40) NOT NULL,
  metric VARCHAR(40) NOT NULL,
  quantity DECIMAL(12,2) NOT NULL DEFAULT 1,
  task_key VARCHAR(40) NULL,
  activity_date DATE NOT NULL,
  note VARCHAR(200) NULL,
  source VARCHAR(20) NOT NULL DEFAULT 'participant',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  voided_at DATETIME NULL,
  voided_by VARCHAR(40) NULL,
  void_reason VARCHAR(300) NULL,
  KEY idx_act_part (participant_id, voided_at),
  KEY idx_act_ch_date (challenge_id, activity_date),
  CONSTRAINT fk_act_part FOREIGN KEY (participant_id) REFERENCES challenge_participants(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_achievements (
  participant_id VARCHAR(40) NOT NULL,
  achievement_key VARCHAR(40) NOT NULL,
  earned_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (participant_id, achievement_key),
  CONSTRAINT fk_ach_part FOREIGN KEY (participant_id) REFERENCES challenge_participants(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_inventory (
  challenge_id VARCHAR(40) NOT NULL,
  item_key VARCHAR(40) NOT NULL,
  label VARCHAR(120) NOT NULL,
  quantity_total INT NOT NULL DEFAULT 0,
  quantity_allocated INT NOT NULL DEFAULT 0,
  low_stock_threshold INT NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (challenge_id, item_key),
  CONSTRAINT fk_inv_ch FOREIGN KEY (challenge_id) REFERENCES challenges(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_inventory_log (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  item_key VARCHAR(40) NOT NULL,
  delta INT NOT NULL,
  quantity_total INT NOT NULL,
  reason VARCHAR(300) NULL,
  user_id VARCHAR(40) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_invlog_ch (challenge_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE challenge_fulfillment (
  id VARCHAR(40) PRIMARY KEY,
  challenge_id VARCHAR(40) NOT NULL,
  participant_id VARCHAR(40) NOT NULL UNIQUE,
  household_id VARCHAR(40) NOT NULL,
  item_key VARCHAR(40) NOT NULL DEFAULT 'medal',
  status VARCHAR(20) NOT NULL DEFAULT 'waiting_stock',
  method VARCHAR(20) NOT NULL DEFAULT 'ship',
  carrier VARCHAR(60) NULL,
  tracking VARCHAR(120) NULL,
  allocated_at DATETIME NULL,
  shipped_at DATETIME NULL,
  delivered_at DATETIME NULL,
  updated_by VARCHAR(40) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_ful_ch (challenge_id, status),
  CONSTRAINT fk_ful_part FOREIGN KEY (participant_id) REFERENCES challenge_participants(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE hubspot_outbox (
  id VARCHAR(40) PRIMARY KEY,
  organization_id VARCHAR(40) NOT NULL,
  household_id VARCHAR(40) NOT NULL,
  dedupe_key VARCHAR(190) NOT NULL UNIQUE,
  kind VARCHAR(40) NOT NULL,
  email VARCHAR(254) NOT NULL,
  properties LONGTEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'queued',
  attempts INT NOT NULL DEFAULT 0,
  last_error VARCHAR(500) NULL,
  next_attempt_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_hso_due (status, next_attempt_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
