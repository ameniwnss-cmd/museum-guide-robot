CREATE TABLE conversations (
  id uuid PRIMARY KEY,
  robot_id text NOT NULL REFERENCES devices (id),
  started_at timestamptz NOT NULL
);

CREATE TABLE conversation_steps (
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  seq integer NOT NULL,
  turn integer NOT NULL,
  type text NOT NULL,
  at timestamptz NOT NULL,
  data jsonb NOT NULL,
  PRIMARY KEY (conversation_id, seq)
);

CREATE INDEX conversations_started_idx ON conversations (started_at DESC);
