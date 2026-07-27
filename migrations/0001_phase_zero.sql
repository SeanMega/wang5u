CREATE TYPE observation_status AS ENUM ('pending', 'processing', 'awaiting_confirmation', 'accepted', 'rejected', 'failed');
CREATE TYPE task_status AS ENUM ('open', 'resolved', 'dismissed');

CREATE TABLE households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'Asia/Shanghai',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES spaces(id) ON DELETE RESTRICT,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'cabinet',
  path_label text NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX spaces_household_idx ON spaces(household_id);
CREATE INDEX spaces_parent_idx ON spaces(parent_id);

CREATE TABLE resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  current_space_id uuid REFERENCES spaces(id) ON DELETE SET NULL,
  name text NOT NULL,
  category text,
  quantity integer NOT NULL DEFAULT 1 CHECK (quantity >= 0),
  unit text NOT NULL DEFAULT '件',
  state text NOT NULL DEFAULT 'normal',
  confidence integer NOT NULL DEFAULT 100 CHECK (confidence BETWEEN 0 AND 100),
  last_confirmed_at timestamptz,
  expires_at timestamptz,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX resources_household_idx ON resources(household_id);
CREATE INDEX resources_space_idx ON resources(current_space_id);
CREATE INDEX resources_name_idx ON resources(name);

CREATE TABLE observations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  source text NOT NULL,
  raw_text text,
  extracted_data jsonb,
  model_provider text,
  model_name text,
  status observation_status NOT NULL DEFAULT 'pending',
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX observations_household_idx ON observations(household_id);

CREATE TABLE resource_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  resource_id uuid REFERENCES resources(id) ON DELETE SET NULL,
  observation_id uuid REFERENCES observations(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  summary text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  source text NOT NULL DEFAULT 'manual',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX events_household_time_idx ON resource_events(household_id, occurred_at DESC);
CREATE INDEX events_resource_idx ON resource_events(resource_id);

CREATE TABLE confirmation_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
  observation_id uuid REFERENCES observations(id) ON DELETE CASCADE,
  title text NOT NULL,
  summary text NOT NULL,
  risk_level text NOT NULL DEFAULT 'medium',
  status task_status NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX tasks_household_status_idx ON confirmation_tasks(household_id, status);

CREATE TABLE IF NOT EXISTS schema_migrations (
  filename text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
