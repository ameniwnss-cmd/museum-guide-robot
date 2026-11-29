CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE knowledge_chunks (
  id text PRIMARY KEY,
  artwork_id integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('facts', 'description')),
  position integer NOT NULL,
  content text NOT NULL,
  content_hash text NOT NULL,
  embedding vector(384) NOT NULL,
  search tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);

CREATE INDEX knowledge_chunks_artwork_idx ON knowledge_chunks (artwork_id);
CREATE INDEX knowledge_chunks_search_idx ON knowledge_chunks USING gin (search);
CREATE INDEX knowledge_chunks_embedding_idx ON knowledge_chunks USING hnsw (embedding vector_cosine_ops);
