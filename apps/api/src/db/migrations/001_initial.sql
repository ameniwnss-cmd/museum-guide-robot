CREATE TABLE devices (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('robot', 'artwork', 'room')),
  runtime text NOT NULL CHECK (runtime IN ('wokwi', 'twin')),
  room_id text,
  registered_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE robot_telemetry (
  time timestamptz NOT NULL,
  device_id text NOT NULL REFERENCES devices (id),
  seq integer NOT NULL,
  state text NOT NULL,
  battery_pct real NOT NULL,
  obstacle_cm real,
  room_id text,
  left_steps integer NOT NULL,
  right_steps integer NOT NULL,
  PRIMARY KEY (device_id, time)
);

CREATE TABLE artwork_telemetry (
  time timestamptz NOT NULL,
  device_id text NOT NULL REFERENCES devices (id),
  seq integer NOT NULL,
  temperature_c real NOT NULL,
  humidity_pct real NOT NULL,
  lux real NOT NULL,
  vibration_g real NOT NULL,
  PRIMARY KEY (device_id, time)
);

CREATE TABLE room_telemetry (
  time timestamptz NOT NULL,
  device_id text NOT NULL REFERENCES devices (id),
  seq integer NOT NULL,
  visitors integer NOT NULL,
  entries integer NOT NULL,
  exits integer NOT NULL,
  motion boolean NOT NULL,
  door_open boolean,
  PRIMARY KEY (device_id, time)
);

CREATE TABLE device_events (
  id bigserial PRIMARY KEY,
  time timestamptz NOT NULL,
  device_id text NOT NULL REFERENCES devices (id),
  type text NOT NULL,
  payload jsonb NOT NULL
);

CREATE INDEX device_events_device_time_idx ON device_events (device_id, time DESC);

CREATE TABLE alerts (
  id serial PRIMARY KEY,
  key text NOT NULL,
  kind text NOT NULL,
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'critical')),
  device_id text NOT NULL REFERENCES devices (id),
  room_id text,
  message text NOT NULL,
  raised_at timestamptz NOT NULL,
  resolved_at timestamptz,
  acknowledged_at timestamptz
);

CREATE INDEX alerts_raised_idx ON alerts (raised_at DESC);
CREATE INDEX alerts_open_idx ON alerts (key) WHERE resolved_at IS NULL;

CREATE TABLE commands (
  command_id uuid PRIMARY KEY,
  device_id text NOT NULL REFERENCES devices (id),
  action text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL,
  detail text,
  issued_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX commands_issued_idx ON commands (issued_at DESC);
